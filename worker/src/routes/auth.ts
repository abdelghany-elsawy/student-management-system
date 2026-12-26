import { Hono } from 'hono';
import { logAudit, AUDIT_ACTIONS } from '../audit';
import { hashPassword, verifyPassword } from '../passwords';
import { signJwt } from '../jwt';
import { newId, nowMs } from '../ids';
import { badRequest, unauthorized, ApiError } from '../errors';
import { hitRateLimit } from '../rate-limit';
import { authGuard, requireUser } from '../middleware';
import { getSubscriptionState } from '../subscription';
import type { AuthUser, Env, Variables } from '../types';

const DEFAULT_SMS_MODES: Record<string, string> = {
  ABSENCE: 'AUTOMATIC',
  LATE: 'MANUAL',
  PAYMENT_REMINDER: 'MANUAL',
  GENERAL_ANNOUNCEMENT: 'MANUAL',
};

export const authRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

function clientIp(c: any): string {
  return c.req.header('CF-Connecting-IP') ?? c.req.header('X-Forwarded-For') ?? 'unknown';
}

async function issueToken(env: Env, input: { id: string; tenantId?: string; email: string; kind: 'user' | 'super' }): Promise<string> {
  const secret = input.kind === 'super' ? env.JWT_SUPER_SECRET : env.JWT_SECRET;
  const ttl = input.kind === 'super' ? 24 * 3600 : 7 * 24 * 3600;
  return signJwt(
    { sub: input.id, tenant: input.tenantId, email: input.email, kind: input.kind, exp: Math.floor(Date.now() / 1000) + ttl },
    secret,
  );
}

authRoutes.post('/register', async (c) => {
  const limit = await hitRateLimit(c.env, `register:${clientIp(c)}`, 5, 3_600_000);
  if (!limit.allowed) throw new ApiError(429, 'محاولات كثيرة في وقت قصير. جرّب تاني بعد شوية', 'RATE_LIMITED', { retryAfterSeconds: limit.retryAfterSeconds });

  const body = await c.req.json<{ tenantName?: string; email?: string; password?: string; fullName?: string }>();
  const tenantName = (body.tenantName ?? '').trim();
  const email = (body.email ?? '').trim().toLowerCase();
  const password = body.password ?? '';
  if (!tenantName) throw badRequest('اسم السنتر مطلوب', 'TENANT_NAME_REQUIRED');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw badRequest('بريد إلكتروني غير صالح', 'EMAIL_INVALID');
  if (password.length < 8) throw badRequest('كلمة المرور 8 حروف على الأقل', 'PASSWORD_TOO_SHORT');

  const existing = await c.env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<{ id: string }>();
  if (existing) throw new ApiError(409, 'هذا البريد مسجّل بالفعل', 'EMAIL_TAKEN');

  const tenantId = newId();
  const userId = newId();
  const createdAt = nowMs();
  const passwordHash = await hashPassword(password);

  const statements = [
    c.env.DB.prepare('INSERT INTO tenants (id, name, status, created_at) VALUES (?, ?, ?, ?)').bind(tenantId, tenantName, 'TRIAL', createdAt),
    c.env.DB.prepare('INSERT INTO tenant_settings (tenant_id) VALUES (?)').bind(tenantId),
    c.env.DB.prepare('INSERT INTO users (id, tenant_id, email, password_hash, full_name, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(
      userId, tenantId, email, passwordHash, body.fullName ?? null, createdAt,
    ),
    ...Object.entries(DEFAULT_SMS_MODES).map(([type, mode]) =>
      c.env.DB.prepare('INSERT INTO sms_type_settings (tenant_id, message_type, mode) VALUES (?, ?, ?)').bind(tenantId, type, mode),
    ),
  ];
  await c.env.DB.batch(statements);
  await logAudit(c.env, { tenantId, userId, entityType: 'TENANT', entityId: tenantId, action: AUDIT_ACTIONS.CREATED, newValue: { name: tenantName } });

  const token = await issueToken(c.env, { id: userId, tenantId, email, kind: 'user' });
  return c.json({ accessToken: token, tenant: { id: tenantId, name: tenantName, status: 'TRIAL' }, user: { id: userId, email, fullName: body.fullName ?? null } }, 201);
});

authRoutes.post('/login', async (c) => {
  const body = await c.req.json<{ email?: string; password?: string }>();
  const email = (body.email ?? '').trim().toLowerCase();
  const limit = await hitRateLimit(c.env, `login:${clientIp(c)}:${email}`, 10, 900_000);
  if (!limit.allowed) throw new ApiError(429, 'محاولات كثيرة في وقت قصير. جرّب تاني بعد شوية', 'RATE_LIMITED', { retryAfterSeconds: limit.retryAfterSeconds });

  const user = await c.env.DB.prepare('SELECT id, tenant_id, email, password_hash, full_name FROM users WHERE email = ?')
    .bind(email)
    .first<{ id: string; tenant_id: string; email: string; password_hash: string; full_name: string | null }>();
  if (!user || !(await verifyPassword(body.password ?? '', user.password_hash))) throw unauthorized();

  const tenant = await c.env.DB.prepare('SELECT id, name, status FROM tenants WHERE id = ?').bind(user.tenant_id).first<{ id: string; name: string; status: string }>();
  if (!tenant) throw unauthorized();
  if (tenant.status === 'ARCHIVED') throw new ApiError(403, 'الحساب مؤرشف: جدّد الاشتراك لإعادة التفعيل', 'TENANT_ARCHIVED');

  const token = await issueToken(c.env, { id: user.id, tenantId: user.tenant_id, email: user.email, kind: 'user' });
  return c.json({
    accessToken: token,
    tenant: { id: tenant.id, name: tenant.name, status: tenant.status },
    user: { id: user.id, email: user.email, fullName: user.full_name },
  });
});

authRoutes.post('/super/login', async (c) => {
  const body = await c.req.json<{ email?: string; password?: string }>();
  const email = (body.email ?? '').trim().toLowerCase();
  const limit = await hitRateLimit(c.env, `super-login:${clientIp(c)}`, 5, 900_000);
  if (!limit.allowed) throw new ApiError(429, 'محاولات كثيرة في وقت قصير. جرّب تاني بعد شوية', 'RATE_LIMITED', { retryAfterSeconds: limit.retryAfterSeconds });

  const admin = await c.env.DB.prepare('SELECT id, email, password_hash FROM super_admins WHERE email = ?').bind(email).first<{ id: string; email: string; password_hash: string }>();
  if (!admin || !(await verifyPassword(body.password ?? '', admin.password_hash))) throw unauthorized();

  const token = await issueToken(c.env, { id: admin.id, email: admin.email, kind: 'super' });
  return c.json({ accessToken: token, admin: { id: admin.id, email: admin.email } });
});

authRoutes.get('/me', authGuard, async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const user = await c.env.DB.prepare('SELECT id, email, full_name FROM users WHERE id = ?').bind(auth.id).first<{ id: string; email: string; full_name: string | null }>();
  if (!user) throw unauthorized();
  const tenant = await c.env.DB.prepare('SELECT id, name, status FROM tenants WHERE id = ?').bind(auth.tenantId).first<{ id: string; name: string; status: string }>();
  const subscription = await getSubscriptionState(c.env, auth.tenantId);
  return c.json({
    user: { id: user.id, email: user.email, fullName: user.full_name },
    tenant: { id: tenant!.id, name: tenant!.name, status: tenant!.status },
    subscription: {
      status: subscription.status,
      periodStart: subscription.periodStart,
      periodEnd: subscription.periodEnd,
      daysUntilDue: subscription.daysUntilDue,
      canWrite: subscription.canWrite,
    },
  });
});

authRoutes.post('/change-password', authGuard, async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const body = await c.req.json<{ currentPassword?: string; newPassword?: string }>();
  if ((body.newPassword ?? '').length < 8) throw badRequest('كلمة المرور الجديدة 8 حروف على الأقل', 'PASSWORD_TOO_SHORT');
  const user = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(auth.id).first<{ password_hash: string }>();
  if (!user) throw unauthorized();
  if (!(await verifyPassword(body.currentPassword ?? '', user.password_hash))) throw badRequest('كلمة المرور الحالية غير صحيحة', 'PASSWORD_MISMATCH');
  await c.env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(body.newPassword!), auth.id).run();
  await logAudit(c.env, { tenantId: auth.tenantId, userId: auth.id, entityType: 'USER', entityId: auth.id, action: AUDIT_ACTIONS.UPDATED });
  return c.json({ ok: true });
});
