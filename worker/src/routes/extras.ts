import { Hono } from 'hono';
import { AUDIT_ACTIONS, logAudit } from '../audit';
import { badRequest, notFound } from '../errors';
import { newId, nowMs } from '../ids';
import { authGuard, requireUser } from '../middleware';
import { assertWritable, getSettings, getSubscriptionState } from '../subscription';
import type { AuthUser, Env, Variables } from '../types';

type App = Hono<{ Bindings: Env; Variables: Variables }>;

export const settingsRoutes: App = new Hono();
settingsRoutes.use('*', authGuard);

function settingsPayload(settings: Awaited<ReturnType<typeof getSettings>>) {
  return {
    gracePeriodDays: settings.grace_period_days,
    archiveAfterRestrictedDays: settings.archive_after_restricted_days,
    studentBillingCycleType: settings.student_billing_cycle_type,
    blockAttendanceForUnpaidStudents: settings.block_attendance_for_unpaid_students === 1,
    attendanceEditWindowDays: settings.attendance_edit_window_days,
    smsMode: settings.sms_mode,
  };
}

settingsRoutes.get('/', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  return c.json(settingsPayload(await getSettings(c.env, auth.tenantId)));
});

settingsRoutes.patch('/', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const body = await c.req.json<Record<string, unknown>>();
  const current = await getSettings(c.env, auth.tenantId);
  await c.env.DB.prepare(
    `UPDATE tenant_settings SET grace_period_days = ?, archive_after_restricted_days = ?, student_billing_cycle_type = ?,
     block_attendance_for_unpaid_students = ?, attendance_edit_window_days = ?, sms_mode = ? WHERE tenant_id = ?`,
  )
    .bind(
      Number(body.gracePeriodDays ?? current.grace_period_days),
      Number(body.archiveAfterRestrictedDays ?? current.archive_after_restricted_days),
      String(body.studentBillingCycleType ?? current.student_billing_cycle_type),
      (body.blockAttendanceForUnpaidStudents ?? current.block_attendance_for_unpaid_students === 1) ? 1 : 0,
      Number(body.attendanceEditWindowDays ?? current.attendance_edit_window_days),
      String(body.smsMode ?? current.sms_mode),
      auth.tenantId,
    )
    .run();
  await logAudit(c.env, { tenantId: auth.tenantId, userId: auth.id, entityType: 'TENANT_SETTINGS', entityId: auth.tenantId, action: AUDIT_ACTIONS.UPDATED });
  return c.json(settingsPayload(await getSettings(c.env, auth.tenantId)));
});

export const billingRoutes: App = new Hono();
billingRoutes.use('*', authGuard);
billingRoutes.get('/overview', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const state = await getSubscriptionState(c.env, auth.tenantId);
  const active = await c.env.DB.prepare('SELECT COUNT(*) AS total FROM students WHERE tenant_id = ? AND archived_at IS NULL')
    .bind(auth.tenantId)
    .first<{ total: number }>();
  const activeCount = active?.total ?? 0;
  const pricePerStudent = Number(c.env.PRICE_PER_ACTIVE_STUDENT ?? 1);
  return c.json({
    status: state.status,
    periodStart: state.periodStart,
    periodEnd: state.periodEnd,
    currentPeriod: { start: state.periodStart, end: state.periodEnd },
    dueDate: state.dueDate,
    trialEndsAt: state.trialEndsAt,
    graceEndsAt: state.graceEndsAt,
    archiveAt: state.archiveAt,
    daysUntilDue: state.daysUntilDue,
    canWrite: state.canWrite,
    pricePerStudent,
    liveActiveStudentCount: activeCount,
    amountDueNow: Number((activeCount * pricePerStudent).toFixed(2)),
    billingRecord: state.billingRecord,
    currentRecord: state.billingRecord,
  });
});

export const assessmentRoutes: App = new Hono();
assessmentRoutes.use('*', authGuard);

assessmentRoutes.get('/categories', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const classGroupId = c.req.query('classGroupId');
  const rows = classGroupId
    ? await c.env.DB.prepare('SELECT id, name, max_score, class_group_id FROM assessment_categories WHERE tenant_id = ? AND class_group_id = ? ORDER BY name').bind(auth.tenantId, classGroupId).all<any>()
    : await c.env.DB.prepare('SELECT id, name, max_score, class_group_id FROM assessment_categories WHERE tenant_id = ? ORDER BY name').bind(auth.tenantId).all<any>();
  return c.json({ items: (rows.results ?? []).map((r: any) => ({ id: r.id, name: r.name, maxScore: r.max_score, classGroupId: r.class_group_id })) });
});

assessmentRoutes.post('/categories', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const body = await c.req.json<{ classGroupId?: string; name?: string; maxScore?: number }>();
  if (!body.classGroupId || !body.name) throw badRequest('المجموعة واسم الفئة مطلوبين', 'FIELDS_REQUIRED');
  const id = newId();
  await c.env.DB.prepare('INSERT INTO assessment_categories (id, tenant_id, class_group_id, name, max_score, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, auth.tenantId, body.classGroupId, body.name, Number(body.maxScore ?? 10), nowMs())
    .run();
  return c.json({ id, name: body.name, maxScore: Number(body.maxScore ?? 10), classGroupId: body.classGroupId }, 201);
});

assessmentRoutes.get('/', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const classGroupId = c.req.query('classGroupId');
  const rows = classGroupId
    ? await c.env.DB.prepare('SELECT id, name, assessed_on, class_group_id FROM assessments WHERE tenant_id = ? AND class_group_id = ? ORDER BY assessed_on DESC').bind(auth.tenantId, classGroupId).all<any>()
    : await c.env.DB.prepare('SELECT id, name, assessed_on, class_group_id FROM assessments WHERE tenant_id = ? ORDER BY assessed_on DESC').bind(auth.tenantId).all<any>();
  return c.json({ items: (rows.results ?? []).map((r: any) => ({ id: r.id, name: r.name, assessedOn: r.assessed_on, classGroupId: r.class_group_id })) });
});

assessmentRoutes.post('/', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const body = await c.req.json<{ classGroupId?: string; name?: string; date?: string }>();
  if (!body.classGroupId || !body.name) throw badRequest('المجموعة والاسم مطلوبين', 'FIELDS_REQUIRED');
  const id = newId();
  await c.env.DB.prepare('INSERT INTO assessments (id, tenant_id, class_group_id, name, assessed_on, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, auth.tenantId, body.classGroupId, body.name, body.date ?? new Date().toISOString().slice(0, 10), nowMs())
    .run();
  return c.json({ id, name: body.name, classGroupId: body.classGroupId }, 201);
});

assessmentRoutes.get('/:id', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const assessment = await c.env.DB.prepare('SELECT id, name, assessed_on, class_group_id FROM assessments WHERE id = ? AND tenant_id = ?')
    .bind(c.req.param('id'), auth.tenantId)
    .first<any>();
  if (!assessment) throw notFound('التقييم غير موجود');
  const categories = await c.env.DB.prepare('SELECT id, name, max_score FROM assessment_categories WHERE tenant_id = ? AND class_group_id = ? ORDER BY name')
    .bind(auth.tenantId, assessment.class_group_id)
    .all<any>();
  const students = await c.env.DB.prepare('SELECT id, full_name FROM students WHERE tenant_id = ? AND class_group_id = ? AND archived_at IS NULL ORDER BY full_name')
    .bind(auth.tenantId, assessment.class_group_id)
    .all<any>();
  const results = await c.env.DB.prepare('SELECT student_id, category_id, score FROM assessment_results WHERE assessment_id = ?')
    .bind(assessment.id)
    .all<any>();
  return c.json({
    id: assessment.id,
    name: assessment.name,
    assessedOn: assessment.assessed_on,
    categories: (categories.results ?? []).map((r: any) => ({ id: r.id, name: r.name, maxScore: r.max_score })),
    students: (students.results ?? []).map((r: any) => ({ id: r.id, fullName: r.full_name })),
    results: (results.results ?? []).map((r: any) => ({ studentId: r.student_id, categoryId: r.category_id, score: r.score })),
  });
});

assessmentRoutes.post('/:id/results', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const assessment = await c.env.DB.prepare('SELECT id FROM assessments WHERE id = ? AND tenant_id = ?').bind(c.req.param('id'), auth.tenantId).first();
  if (!assessment) throw notFound('التقييم غير موجود');
  const body = await c.req.json<{ results?: Array<{ studentId: string; categoryId: string; score: number }> }>();
  const results = body.results ?? [];
  if (!results.length) throw badRequest('مفيش درجات', 'NO_RESULTS');

  const categories = await c.env.DB.prepare('SELECT id, max_score FROM assessment_categories WHERE tenant_id = ?').bind(auth.tenantId).all<{ id: string; max_score: number }>();
  const maxByCategory = new Map((categories.results ?? []).map((row) => [row.id, row.max_score]));
  for (const row of results) {
    const max = maxByCategory.get(row.categoryId);
    if (max === undefined) throw badRequest('فئة غير معروفة', 'CATEGORY_UNKNOWN');
    if (row.score > max) throw badRequest('الدرجة أكبر من الحد الأقصى (' + max + ')', 'SCORE_TOO_HIGH', { max });
  }

  await c.env.DB.batch(
    results.map((row) =>
      c.env.DB.prepare(
        `INSERT INTO assessment_results (id, tenant_id, assessment_id, category_id, student_id, score, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(assessment_id, category_id, student_id) DO UPDATE SET score = excluded.score`,
      ).bind(newId(), auth.tenantId, c.req.param('id'), row.categoryId, row.studentId, row.score, nowMs()),
    ),
  );
  return c.json({ ok: true, saved: results.length });
});

export const studentExtraRoutes: App = new Hono();
studentExtraRoutes.use('*', authGuard);

studentExtraRoutes.get('/:id/overview', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const id = c.req.param('id');
  const student = await c.env.DB.prepare(
    `SELECT s.id, s.full_name, s.guardian_id, g.name AS group_name, g.default_monthly_price, gu.full_name AS guardian_name
     FROM students s JOIN class_groups g ON g.id = s.class_group_id JOIN guardians gu ON gu.id = s.guardian_id
     WHERE s.id = ? AND s.tenant_id = ?`,
  )
    .bind(id, auth.tenantId)
    .first<any>();
  if (!student) throw notFound('الطالب غير موجود');

  const [phones, payments, attendance, notes] = await Promise.all([
    c.env.DB.prepare('SELECT id, phone_number, is_primary FROM guardian_phones WHERE guardian_id = ? AND archived_at IS NULL').bind(student.guardian_id).all<any>(),
    c.env.DB.prepare('SELECT id, amount, paid_at, period_start FROM payment_records WHERE student_id = ? ORDER BY paid_at DESC LIMIT 12').bind(id).all<any>(),
    c.env.DB.prepare('SELECT status, COUNT(*) AS total FROM attendance_records WHERE student_id = ? GROUP BY status').bind(id).all<any>(),
    c.env.DB.prepare('SELECT id, body, created_at FROM student_notes WHERE student_id = ? ORDER BY created_at DESC LIMIT 20').bind(id).all<any>(),
  ]);

  return c.json({
    id: student.id,
    fullName: student.full_name,
    classGroup: { name: student.group_name, defaultMonthlyPrice: student.default_monthly_price },
    guardian: {
      id: student.guardian_id,
      fullName: student.guardian_name,
      phones: (phones.results ?? []).map((p: any) => ({ id: p.id, phoneNumber: p.phone_number, isPrimary: p.is_primary === 1 })),
    },
    payments: (payments.results ?? []).map((p: any) => ({ id: p.id, amount: p.amount, paidAt: p.paid_at, periodStart: p.period_start })),
    attendance: Object.fromEntries((attendance.results ?? []).map((a: any) => [a.status, a.total])),
    notes: (notes.results ?? []).map((n: any) => ({ id: n.id, body: n.body, createdAt: n.created_at })),
  });
});

studentExtraRoutes.get('/:id/notes', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const rows = await c.env.DB.prepare(
    'SELECT id, body, created_at FROM student_notes WHERE tenant_id = ? AND student_id = ? ORDER BY created_at DESC LIMIT 100',
  )
    .bind(auth.tenantId, c.req.param('id'))
    .all<{ id: string; body: string; created_at: number }>();
  return c.json((rows.results ?? []).map((row) => ({ id: row.id, content: row.body, createdAt: row.created_at })));
});

studentExtraRoutes.get('/:id/assessment-stats', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const studentId = c.req.param('id');
  const categories = await c.env.DB.prepare(
    `SELECT c.id AS category_id, c.name AS category_name, c.max_score,
            COUNT(r.id) AS count, COALESCE(AVG(r.score), 0) AS average
     FROM assessment_categories c
     LEFT JOIN assessment_results r ON r.category_id = c.id AND r.student_id = ?
     WHERE c.tenant_id = ?
     GROUP BY c.id, c.name, c.max_score
     ORDER BY c.name`,
  )
    .bind(studentId, auth.tenantId)
    .all<{ category_id: string; category_name: string; max_score: number; count: number; average: number }>();

  const recent = await c.env.DB.prepare(
    `SELECT r.id, r.score, a.name AS assessment_name, a.assessed_on, c.name AS category_name, c.max_score
     FROM assessment_results r
     JOIN assessments a ON a.id = r.assessment_id
     JOIN assessment_categories c ON c.id = r.category_id
     WHERE r.tenant_id = ? AND r.student_id = ?
     ORDER BY a.assessed_on DESC LIMIT 20`,
  )
    .bind(auth.tenantId, studentId)
    .all<any>();

  return c.json({
    categories: (categories.results ?? [])
      .filter((row) => row.count > 0)
      .map((row) => ({
        categoryId: row.category_id,
        categoryName: row.category_name,
        maxScore: row.max_score,
        count: row.count,
        average: Math.round(Number(row.average) * 10) / 10,
        percentage: row.max_score ? Math.round((Number(row.average) / row.max_score) * 100) : 0,
      })),
    recent: (recent.results ?? []).map((row: any) => ({
      id: row.id,
      assessment: row.assessment_name,
      category: row.category_name,
      score: row.score,
      maxScore: row.max_score,
      date: row.assessed_on,
    })),
  });
});

studentExtraRoutes.post('/:id/notes', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const body = await c.req.json<{ body?: string; content?: string }>();
  const text = (body.body ?? body.content ?? '').trim();
  if (!text) throw badRequest('نص الملاحظة مطلوب', 'BODY_REQUIRED');
  const student = await c.env.DB.prepare('SELECT id FROM students WHERE id = ? AND tenant_id = ?').bind(c.req.param('id'), auth.tenantId).first();
  if (!student) throw notFound('الطالب غير موجود');
  const id = newId();
  await c.env.DB.prepare('INSERT INTO student_notes (id, tenant_id, student_id, body, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, auth.tenantId, c.req.param('id'), text, auth.id, nowMs())
    .run();
  return c.json({ id, body: text, createdAt: nowMs() }, 201);
});
