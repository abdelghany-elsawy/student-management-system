import { Hono } from 'hono';
import { logAudit, AUDIT_ACTIONS } from '../audit';
import { badRequest, notFound } from '../errors';
import { newId, nowMs } from '../ids';
import { authGuard, requireSuper } from '../middleware';
import { getSubscriptionState } from '../subscription';
import type { Env, Variables } from '../types';

export const adminRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
adminRoutes.use('*', authGuard);

adminRoutes.get('/tenants', async (c) => {
  requireSuper(c.get('auth'));
  const rows = await c.env.DB.prepare(
    `SELECT t.id, t.name, t.status, t.created_at,
            (SELECT email FROM users u WHERE u.tenant_id = t.id ORDER BY u.created_at LIMIT 1) AS owner_email,
            (SELECT COUNT(*) FROM students s WHERE s.tenant_id = t.id AND s.archived_at IS NULL) AS students
     FROM tenants t ORDER BY t.created_at DESC LIMIT 100`,
  ).all<any>();
  const items = [];
  for (const row of rows.results ?? []) {
    const state = await getSubscriptionState(c.env, row.id);
    items.push({
      id: row.id,
      name: row.name,
      status: state.status,
      ownerEmail: row.owner_email,
      students: row.students,
      periodStart: state.periodStart,
      daysUntilDue: state.daysUntilDue,
      amountDue: state.billingRecord?.amountDue ?? null,
    });
  }
  return c.json({ items, total: items.length });
});

adminRoutes.post('/tenants/:id/status', async (c) => {
  requireSuper(c.get('auth'));
  const body = await c.req.json<{ status?: string }>();
  const allowed = ['TRIAL', 'ACTIVE', 'GRACE', 'RESTRICTED', 'ARCHIVED'];
  if (!body.status || !allowed.includes(body.status)) throw badRequest('حالة غير صالحة', 'STATUS_INVALID');
  const tenant = await c.env.DB.prepare('SELECT id FROM tenants WHERE id = ?').bind(c.req.param('id')).first<{ id: string }>();
  if (!tenant) throw notFound('الحساب غير موجود');
  await c.env.DB.prepare('UPDATE tenants SET status = ?, restricted_at = ?, archived_at = ? WHERE id = ?')
    .bind(body.status, body.status === 'RESTRICTED' ? nowMs() : null, body.status === 'ARCHIVED' ? nowMs() : null, tenant.id)
    .run();
  await logAudit(c.env, { tenantId: tenant.id, entityType: 'TENANT', entityId: tenant.id, action: AUDIT_ACTIONS.UPDATED, newValue: { status: body.status } });
  return c.json({ ok: true, status: body.status });
});

adminRoutes.post('/billing/run', async (c) => {
  requireSuper(c.get('auth'));
  const price = Number(c.env.PRICE_PER_ACTIVE_STUDENT ?? 1);
  const tenants = await c.env.DB.prepare('SELECT id FROM tenants').all<{ id: string }>();
  let created = 0;
  for (const tenant of tenants.results ?? []) {
    const state = await getSubscriptionState(c.env, tenant.id);
    const count = await c.env.DB.prepare('SELECT COUNT(*) AS total FROM students WHERE tenant_id = ? AND archived_at IS NULL').bind(tenant.id).first<{ total: number }>();
    const result = await c.env.DB.prepare(
      `INSERT OR IGNORE INTO billing_records (id, tenant_id, period_start, period_end, active_student_count, price_per_student, amount_due, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)`,
    )
      .bind(newId(), tenant.id, state.periodStart, state.periodEnd, count?.total ?? 0, price, (count?.total ?? 0) * price, nowMs())
      .run();
    if (result.meta.changes > 0) created += 1;
  }
  return c.json({ created });
});

adminRoutes.post('/billing/:id/confirm', async (c) => {
  const admin = requireSuper(c.get('auth'));
  const record = await c.env.DB.prepare('SELECT id, tenant_id FROM billing_records WHERE id = ?').bind(c.req.param('id')).first<{ id: string; tenant_id: string }>();
  if (!record) throw notFound('سجل الفاتورة غير موجود');
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE billing_records SET status = 'CONFIRMED', confirmed_at = ?, confirmed_by = ? WHERE id = ?").bind(nowMs(), admin.id, record.id),
    c.env.DB.prepare("UPDATE tenants SET status = 'ACTIVE', restricted_at = NULL, archived_at = NULL WHERE id = ?").bind(record.tenant_id),
  ]);
  return c.json({ ok: true });
});

adminRoutes.get('/billing', async (c) => {
  requireSuper(c.get('auth'));
  const rows = await c.env.DB.prepare(
    `SELECT b.id, b.period_start, b.period_end, b.active_student_count, b.amount_due, b.status, t.name
     FROM billing_records b JOIN tenants t ON t.id = b.tenant_id ORDER BY b.period_start DESC LIMIT 100`,
  ).all<any>();
  return c.json({ items: rows.results ?? [] });
});
