import { Hono } from 'hono';
import { AUDIT_ACTIONS, logAudit } from '../audit';
import { badRequest, notFound } from '../errors';
import { newId, nowMs } from '../ids';
import { authGuard, requireUser } from '../middleware';
import { assertWritable, getSettings, getSubscriptionState } from '../subscription';
import type { AuthUser, Env, Variables } from '../types';

export const paymentRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
paymentRoutes.use('*', authGuard);

interface PaidRow {
  student_id: string;
  paid_amount: number;
}

/** One query for the whole roster: which students paid in the current cycle. */
async function paidMap(env: Env, tenantId: string, periodStart: string): Promise<Map<string, number>> {
  const rows = await env.DB.prepare('SELECT student_id, SUM(amount) AS paid_amount FROM payment_records WHERE tenant_id = ? AND period_start = ? GROUP BY student_id')
    .bind(tenantId, periodStart)
    .all<PaidRow>();
  const map = new Map<string, number>();
  for (const row of rows.results ?? []) map.set(row.student_id, row.paid_amount);
  return map;
}

paymentRoutes.get('/students', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const state = await getSubscriptionState(c.env, auth.tenantId);
  const status = c.req.query('status') ?? 'all';
  const page = Math.max(1, Number(c.req.query('page') ?? 1) || 1);
  const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? 50) || 50));
  const offset = (page - 1) * limit;

  const paid = await paidMap(c.env, auth.tenantId, state.periodStart);
  const rows = await c.env.DB.prepare(
    `SELECT s.id, s.full_name, g.name AS group_name, g.default_monthly_price
     FROM students s JOIN class_groups g ON g.id = s.class_group_id
     WHERE s.tenant_id = ? AND s.archived_at IS NULL ORDER BY s.full_name`,
  )
    .bind(auth.tenantId)
    .all<{ id: string; full_name: string; group_name: string; default_monthly_price: number }>();

  let items = (rows.results ?? []).map((row) => {
    const paidAmount = paid.get(row.id) ?? 0;
    return {
      id: row.id,
      fullName: row.full_name,
      classGroup: { name: row.group_name, defaultMonthlyPrice: row.default_monthly_price },
      paidAmount,
      paid: paidAmount > 0,
      dueAmount: paidAmount > 0 ? 0 : row.default_monthly_price,
    };
  });
  if (status === 'paid') items = items.filter((item) => item.paid);
  if (status === 'unpaid') items = items.filter((item) => !item.paid);

  const total = items.length;
  return c.json({
    periodStart: state.periodStart,
    periodEnd: state.periodEnd,
    items: items.slice(offset, offset + limit),
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  });
});

paymentRoutes.get('/summary', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const state = await getSubscriptionState(c.env, auth.tenantId);
  const paid = await paidMap(c.env, auth.tenantId, state.periodStart);
  const totalStudents = await c.env.DB.prepare('SELECT COUNT(*) AS total FROM students WHERE tenant_id = ? AND archived_at IS NULL')
    .bind(auth.tenantId)
    .first<{ total: number }>();
  const collected = [...paid.values()].reduce((sum, value) => sum + value, 0);
  const paidCount = paid.size;
  const total = totalStudents?.total ?? 0;
  const expectedRow = await c.env.DB.prepare(
    `SELECT COALESCE(SUM(g.default_monthly_price), 0) AS expected
     FROM students s JOIN class_groups g ON g.id = s.class_group_id
     WHERE s.tenant_id = ? AND s.archived_at IS NULL AND g.archived_at IS NULL`,
  ).bind(auth.tenantId).first<{ expected: number }>();
  return c.json({
    periodStart: state.periodStart,
    periodEnd: state.periodEnd,
    totalStudents: total,
    paid: paidCount,
    paidStudents: paidCount,
    unpaid: Math.max(0, total - paidCount),
    unpaidStudents: Math.max(0, total - paidCount),
    expected: expectedRow?.expected ?? 0,
    collected,
  });
});

paymentRoutes.get('/students/:id/history', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const rows = await c.env.DB.prepare(
    'SELECT id, amount, period_start, period_end, paid_at, created_at, note FROM payment_records WHERE tenant_id = ? AND student_id = ? ORDER BY paid_at DESC LIMIT 100',
  )
    .bind(auth.tenantId, c.req.param('id'))
    .all<any>();
  return c.json((rows.results ?? []).map((row: any) => ({
    id: row.id,
    amount: row.amount,
    cyclePeriodStart: row.period_start,
    cyclePeriodEnd: row.period_end,
    paidAt: row.paid_at,
    createdAt: row.created_at,
    note: row.note,
  })));
});

paymentRoutes.post('/students/:id/pay', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const state = await getSubscriptionState(c.env, auth.tenantId);
  const body = await c.req.json<{ amount?: number; note?: string }>().catch(() => ({}) as { amount?: number; note?: string });

  const student = await c.env.DB.prepare(
    'SELECT s.id, g.default_monthly_price FROM students s JOIN class_groups g ON g.id = s.class_group_id WHERE s.id = ? AND s.tenant_id = ? AND s.archived_at IS NULL',
  )
    .bind(c.req.param('id'), auth.tenantId)
    .first<{ id: string; default_monthly_price: number }>();
  if (!student) throw notFound('الطالب غير موجود');

  const amount = Number(body.amount ?? student.default_monthly_price);
  if (!Number.isFinite(amount) || amount <= 0) throw badRequest('المبلغ لازم يكون أكبر من صفر', 'AMOUNT_INVALID');

  const id = newId();
  await c.env.DB.prepare(
    `INSERT INTO payment_records (id, tenant_id, student_id, amount, paid_at, period_start, period_end, note, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, auth.tenantId, student.id, amount, nowMs(), state.periodStart, state.periodEnd, body.note ?? null, auth.id, nowMs())
    .run();
  await logAudit(c.env, {
    tenantId: auth.tenantId,
    userId: auth.id,
    entityType: 'PAYMENT',
    entityId: id,
    action: AUDIT_ACTIONS.PAID,
    newValue: { studentId: student.id, amount, periodStart: state.periodStart },
  });
  return c.json({ id, studentId: student.id, amount, periodStart: state.periodStart, periodEnd: state.periodEnd }, 201);
});

paymentRoutes.post('/', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const state = await getSubscriptionState(c.env, auth.tenantId);
  const body = await c.req.json<{ studentId?: string; amount?: number; note?: string }>();
  if (!body.studentId) throw badRequest('الطالب مطلوب', 'STUDENT_REQUIRED');
  const student = await c.env.DB.prepare(
    'SELECT s.id, g.default_monthly_price FROM students s JOIN class_groups g ON g.id = s.class_group_id WHERE s.id = ? AND s.tenant_id = ? AND s.archived_at IS NULL',
  )
    .bind(body.studentId, auth.tenantId)
    .first<{ id: string; default_monthly_price: number }>();
  if (!student) throw notFound('الطالب غير موجود');
  const amount = Number(body.amount ?? student.default_monthly_price);
  if (!Number.isFinite(amount) || amount <= 0) throw badRequest('المبلغ لازم يكون أكبر من صفر', 'AMOUNT_INVALID');
  const id = newId();
  await c.env.DB.prepare(
    `INSERT INTO payment_records (id, tenant_id, student_id, amount, paid_at, period_start, period_end, note, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, auth.tenantId, student.id, amount, nowMs(), state.periodStart, state.periodEnd, body.note ?? null, auth.id, nowMs())
    .run();
  await logAudit(c.env, { tenantId: auth.tenantId, userId: auth.id, entityType: 'PAYMENT', entityId: id, action: AUDIT_ACTIONS.PAID, newValue: { studentId: student.id, amount } });
  return c.json({ id, studentId: student.id, amount }, 201);
});

paymentRoutes.get('/records', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const rows = await c.env.DB.prepare(
    `SELECT p.id, p.amount, p.paid_at, p.period_start, p.period_end, p.note, s.full_name
     FROM payment_records p JOIN students s ON s.id = p.student_id
     WHERE p.tenant_id = ? ORDER BY p.paid_at DESC LIMIT 50`,
  )
    .bind(auth.tenantId)
    .all<{ id: string; amount: number; paid_at: number; period_start: string; period_end: string; note: string | null; full_name: string }>();
  return c.json({
    items: (rows.results ?? []).map((row) => ({
      id: row.id,
      studentName: row.full_name,
      amount: row.amount,
      paidAt: row.paid_at,
      periodStart: row.period_start,
      periodEnd: row.period_end,
      note: row.note,
    })),
  });
});

paymentRoutes.get('/settings', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const settings = await getSettings(c.env, auth.tenantId);
  return c.json({
    studentBillingCycleType: settings.student_billing_cycle_type,
    blockAttendanceForUnpaidStudents: settings.block_attendance_for_unpaid_students === 1,
    attendanceEditWindowDays: settings.attendance_edit_window_days,
    gracePeriodDays: settings.grace_period_days,
    archiveAfterRestrictedDays: settings.archive_after_restricted_days,
    smsMode: settings.sms_mode,
  });
});

paymentRoutes.patch('/settings', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const body = await c.req.json<{
    studentBillingCycleType?: string;
    blockAttendanceForUnpaidStudents?: boolean;
    attendanceEditWindowDays?: number;
    gracePeriodDays?: number;
    archiveAfterRestrictedDays?: number;
    smsMode?: string;
  }>();
  const current = await getSettings(c.env, auth.tenantId);
  await c.env.DB.prepare(
    `UPDATE tenant_settings SET student_billing_cycle_type = ?, block_attendance_for_unpaid_students = ?,
     attendance_edit_window_days = ?, grace_period_days = ?, archive_after_restricted_days = ?, sms_mode = ? WHERE tenant_id = ?`,
  )
    .bind(
      body.studentBillingCycleType ?? current.student_billing_cycle_type,
      (body.blockAttendanceForUnpaidStudents ?? current.block_attendance_for_unpaid_students === 1) ? 1 : 0,
      body.attendanceEditWindowDays ?? current.attendance_edit_window_days,
      body.gracePeriodDays ?? current.grace_period_days,
      body.archiveAfterRestrictedDays ?? current.archive_after_restricted_days,
      body.smsMode ?? current.sms_mode,
      auth.tenantId,
    )
    .run();
  await logAudit(c.env, { tenantId: auth.tenantId, userId: auth.id, entityType: 'TENANT_SETTINGS', entityId: auth.tenantId, action: AUDIT_ACTIONS.UPDATED });
  const updated = await getSettings(c.env, auth.tenantId);
  return c.json({ studentBillingCycleType: updated.student_billing_cycle_type, smsMode: updated.sms_mode });
});
