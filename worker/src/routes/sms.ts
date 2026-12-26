import { Hono } from 'hono';
import { badRequest, notFound } from '../errors';
import { newId, nowMs } from '../ids';
import { authGuard, requireUser } from '../middleware';
import { enqueueSms, processQueue } from '../sms';
import { assertWritable, getSettings } from '../subscription';
import type { AuthUser, Env, Variables } from '../types';

export const smsRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
smsRoutes.use('*', authGuard);

const TYPES = ['ABSENCE', 'LATE', 'PAYMENT_REMINDER', 'GENERAL_ANNOUNCEMENT'];

smsRoutes.get('/settings', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const settings = await getSettings(c.env, auth.tenantId);
  const rows = await c.env.DB.prepare('SELECT message_type, mode FROM sms_type_settings WHERE tenant_id = ?')
    .bind(auth.tenantId)
    .all<{ message_type: string; mode: string }>();
  const byType = new Map((rows.results ?? []).map((row) => [row.message_type, row.mode]));
  return c.json({
    smsMode: settings.sms_mode,
    types: TYPES.map((type) => ({ type, mode: byType.get(type) ?? 'MANUAL' })),
  });
});

smsRoutes.patch('/settings', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const body = await c.req.json<{ smsMode?: string; types?: Array<{ type: string; mode: string }> }>();
  const statements = [];
  if (body.smsMode) statements.push(c.env.DB.prepare('UPDATE tenant_settings SET sms_mode = ? WHERE tenant_id = ?').bind(body.smsMode, auth.tenantId));
  for (const entry of body.types ?? []) {
    if (!TYPES.includes(entry.type)) throw badRequest('نوع رسالة غير معروف', 'SMS_TYPE_INVALID');
    statements.push(
      c.env.DB.prepare('INSERT INTO sms_type_settings (tenant_id, message_type, mode) VALUES (?, ?, ?) ON CONFLICT(tenant_id, message_type) DO UPDATE SET mode = excluded.mode').bind(
        auth.tenantId, entry.type, entry.mode,
      ),
    );
  }
  if (statements.length) await c.env.DB.batch(statements);
  return c.json({ ok: true });
});

smsRoutes.get('/stats', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const rows = await c.env.DB.prepare('SELECT status, COUNT(*) AS total FROM sms_requests WHERE tenant_id = ? GROUP BY status')
    .bind(auth.tenantId)
    .all<{ status: string; total: number }>();
  const stats: Record<string, number> = {};
  for (const row of rows.results ?? []) stats[row.status] = row.total;
  return c.json(stats);
});

smsRoutes.get('/requests', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const status = c.req.query('status');
  const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? 50) || 50));
  const rows = status
    ? await c.env.DB.prepare('SELECT r.id, r.phone, r.body, r.status, r.attempts, r.error, r.created_at, r.message_type, s.full_name FROM sms_requests r LEFT JOIN students s ON s.id = r.student_id WHERE r.tenant_id = ? AND r.status = ? ORDER BY r.created_at DESC LIMIT ?').bind(auth.tenantId, status, limit).all<any>()
    : await c.env.DB.prepare('SELECT r.id, r.phone, r.body, r.status, r.attempts, r.error, r.created_at, r.message_type, s.full_name FROM sms_requests r LEFT JOIN students s ON s.id = r.student_id WHERE r.tenant_id = ? ORDER BY r.created_at DESC LIMIT ?').bind(auth.tenantId, limit).all<any>();
  return c.json({
    items: (rows.results ?? []).map((row: any) => ({
      id: row.id,
      phone: row.phone,
      targetPhone: row.phone,
      student: row.full_name ? { fullName: row.full_name } : null,
      body: row.body,
      status: row.status,
      messageType: row.message_type,
      attempts: row.attempts,
      error: row.error,
      createdAt: row.created_at,
    })),
  });
});

smsRoutes.post('/requests/:id/retry', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const row = await c.env.DB.prepare('SELECT id FROM sms_requests WHERE id = ? AND tenant_id = ?').bind(c.req.param('id'), auth.tenantId).first();
  if (!row) throw notFound('الرسالة غير موجودة');
  await c.env.DB.prepare("UPDATE sms_requests SET status = 'PENDING', error = NULL WHERE id = ?").bind(c.req.param('id')).run();
  return c.json({ ok: true });
});

smsRoutes.post('/from-session', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const body = await c.req.json<{ sessionId?: string; messageTypes?: string[] }>();
  if (!body.sessionId) throw badRequest('الجلسة مطلوبة', 'SESSION_REQUIRED');
  const session = await c.env.DB.prepare('SELECT id, session_date, status FROM attendance_sessions WHERE id = ? AND tenant_id = ?')
    .bind(body.sessionId, auth.tenantId)
    .first<{ id: string; session_date: string; status: string }>();
  if (!session) throw notFound('الجلسة غير موجودة');
  const absentees = await c.env.DB.prepare(
    `SELECT r.id AS record_id, s.id AS student_id, s.full_name,
            (SELECT phone_number FROM guardian_phones p WHERE p.guardian_id = s.guardian_id AND p.archived_at IS NULL ORDER BY p.is_primary DESC LIMIT 1) AS phone
     FROM attendance_records r JOIN students s ON s.id = r.student_id
     WHERE r.session_id = ? AND r.status = 'ABSENT'`,
  )
    .bind(session.id)
    .all<{ record_id: string; student_id: string; full_name: string; phone: string | null }>();
  let queued = 0;
  for (const row of absentees.results ?? []) {
    if (!row.phone) continue;
    await enqueueSms(c.env, {
      tenantId: auth.tenantId,
      studentId: row.student_id,
      attendanceRecordId: row.record_id,
      messageType: 'ABSENCE',
      phone: row.phone,
      body: 'غياب ' + row.full_name + ' يوم ' + session.session_date + '. للاستفسار تواصل مع السنتر.',
    });
    queued += 1;
  }
  return c.json({ queued });
});

smsRoutes.post('/worker/run', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const result = await processQueue(c.env, auth.tenantId, 25);
  return c.json(result);
});

smsRoutes.post('/announcement', async (c) => {
  const auth = requireUser(c.get('auth')).kind === 'user' ? (requireUser(c.get('auth')) as AuthUser) : null;
  if (!auth) throw badRequest('مسار المدرسين فقط', 'TENANT_ONLY');
  await assertWritable(c.env, auth.tenantId);
  const body = await c.req.json<{ body?: string }>();
  const text = (body.body ?? '').trim();
  if (!text) throw badRequest('نص الإعلان مطلوب', 'BODY_REQUIRED');

  const rows = await c.env.DB.prepare(
    `SELECT s.id AS student_id,
            (SELECT phone_number FROM guardian_phones p WHERE p.guardian_id = s.guardian_id AND p.archived_at IS NULL ORDER BY p.is_primary DESC LIMIT 1) AS phone
     FROM students s WHERE s.tenant_id = ? AND s.archived_at IS NULL`,
  )
    .bind(auth.tenantId)
    .all<{ student_id: string; phone: string | null }>();

  let queued = 0;
  let noRecipient = 0;
  for (const row of rows.results ?? []) {
    if (!row.phone) {
      noRecipient += 1;
      await c.env.DB.prepare(
        `INSERT INTO sms_requests (id, tenant_id, student_id, message_type, phone, body, status, attempts, created_at)
         VALUES (?, ?, ?, 'GENERAL_ANNOUNCEMENT', '', ?, 'NO_RECIPIENT', 0, ?)`,
      )
        .bind(newId(), auth.tenantId, row.student_id, text, nowMs())
        .run();
      continue;
    }
    await enqueueSms(c.env, { tenantId: auth.tenantId, studentId: row.student_id, messageType: 'GENERAL_ANNOUNCEMENT', phone: row.phone, body: text });
    queued += 1;
  }
  return c.json({ queued, noRecipient }, 201);
});
