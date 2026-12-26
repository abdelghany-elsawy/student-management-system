import { Hono } from 'hono';
import { notFound } from '../errors';
import { authGuard, requireUser } from '../middleware';
import { getSubscriptionState, todayIso } from '../subscription';
import type { AuthUser, Env, Variables } from '../types';

export const reportRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
reportRoutes.use('*', authGuard);

reportRoutes.get('/dashboard', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const today = todayIso(c.env);
  const state = await getSubscriptionState(c.env, auth.tenantId);

  const [students, groups, guardians, sessions, payments, sms, audit] = await Promise.all([
    c.env.DB.prepare('SELECT COUNT(*) AS total FROM students WHERE tenant_id = ? AND archived_at IS NULL').bind(auth.tenantId).first<{ total: number }>(),
    c.env.DB.prepare('SELECT COUNT(*) AS total FROM class_groups WHERE tenant_id = ? AND archived_at IS NULL').bind(auth.tenantId).first<{ total: number }>(),
    c.env.DB.prepare('SELECT COUNT(*) AS total FROM guardians WHERE tenant_id = ? AND archived_at IS NULL').bind(auth.tenantId).first<{ total: number }>(),
    c.env.DB.prepare(
      `SELECT a.id, a.status, g.name AS group_name,
              (SELECT COUNT(*) FROM attendance_records r WHERE r.session_id = a.id AND r.status = 'PRESENT') AS present,
              (SELECT COUNT(*) FROM attendance_records r WHERE r.session_id = a.id AND r.status = 'ABSENT') AS absent,
              (SELECT COUNT(*) FROM attendance_records r WHERE r.session_id = a.id AND r.status = 'LATE') AS late
       FROM attendance_sessions a JOIN class_groups g ON g.id = a.class_group_id
       WHERE a.tenant_id = ? AND a.session_date = ?`,
    ).bind(auth.tenantId, today).all<any>(),
    c.env.DB.prepare('SELECT COUNT(DISTINCT student_id) AS paid, COALESCE(SUM(amount), 0) AS collected FROM payment_records WHERE tenant_id = ? AND period_start = ?')
      .bind(auth.tenantId, state.periodStart)
      .first<{ paid: number; collected: number }>(),
    c.env.DB.prepare("SELECT status, COUNT(*) AS total FROM sms_requests WHERE tenant_id = ? GROUP BY status").bind(auth.tenantId).all<{ status: string; total: number }>(),
    c.env.DB.prepare('SELECT action, entity_type, created_at FROM audit_logs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 10').bind(auth.tenantId).all<any>(),
  ]);

  const expected = await c.env.DB.prepare(
    `SELECT COALESCE(SUM(g.default_monthly_price), 0) AS expected
     FROM students s JOIN class_groups g ON g.id = s.class_group_id
     WHERE s.tenant_id = ? AND s.archived_at IS NULL AND g.archived_at IS NULL`,
  ).bind(auth.tenantId).first<{ expected: number }>();

  const sessionRows = sessions.results ?? [];
  const smsStats: Record<string, number> = {};
  for (const row of sms.results ?? []) smsStats[row.status] = row.total;

  return c.json({
    date: today,
    students: students?.total ?? 0,
    groups: groups?.total ?? 0,
    guardians: guardians?.total ?? 0,
    payments: {
      periodStart: state.periodStart,
      periodEnd: state.periodEnd,
      paidStudents: payments?.paid ?? 0,
      paid: payments?.paid ?? 0,
      students: students?.total ?? 0,
      expected: expected?.expected ?? 0,
      collected: payments?.collected ?? 0,
    },
    sms: smsStats,
    subscription: { status: state.status, daysUntilDue: state.daysUntilDue, canWrite: state.canWrite },
    today: {
      sessions: sessionRows.length,
      finalized: sessionRows.filter((row) => row.status === 'FINALIZED').length,
      present: sessionRows.reduce((sum, row) => sum + row.present, 0),
      absent: sessionRows.reduce((sum, row) => sum + row.absent, 0),
      late: sessionRows.reduce((sum, row) => sum + row.late, 0),
      groups: sessionRows.map((row) => ({ sessionId: row.id, group: row.group_name, status: row.status })),
    },
    recentActivity: (audit.results ?? []).map((row: any) => ({ action: row.action, entityType: row.entity_type, createdAt: row.created_at })),
  });
});

reportRoutes.get('/students/:id/timeline', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const id = c.req.param('id');
  const student = await c.env.DB.prepare(
    `SELECT s.id, s.full_name, g.name AS group_name, gu.full_name AS guardian_name,
            (SELECT GROUP_CONCAT(phone_number, ' / ') FROM guardian_phones p WHERE p.guardian_id = s.guardian_id AND p.archived_at IS NULL) AS phones
     FROM students s JOIN class_groups g ON g.id = s.class_group_id JOIN guardians gu ON gu.id = s.guardian_id
     WHERE s.id = ? AND s.tenant_id = ?`,
  ).bind(id, auth.tenantId).first<{ id: string; full_name: string; group_name: string; guardian_name: string; phones: string | null }>();
  if (!student) throw notFound('الطالب غير موجود');

  const [payments, attendance, notes] = await Promise.all([
    c.env.DB.prepare('SELECT amount, paid_at, period_start FROM payment_records WHERE student_id = ? ORDER BY paid_at DESC LIMIT 30').bind(id).all<any>(),
    c.env.DB.prepare(
      `SELECT r.status, a.session_date FROM attendance_records r JOIN attendance_sessions a ON a.id = r.session_id
       WHERE r.student_id = ? ORDER BY a.session_date DESC LIMIT 30`,
    ).bind(id).all<any>(),
    c.env.DB.prepare('SELECT body, created_at FROM student_notes WHERE student_id = ? ORDER BY created_at DESC LIMIT 30').bind(id).all<any>(),
  ]);

  const items = [
    ...(payments.results ?? []).map((row: any) => ({ type: 'PAYMENT', at: row.paid_at, title: 'دفعة ' + row.amount, detail: 'دورة ' + row.period_start })),
    ...(attendance.results ?? []).map((row: any) => ({ type: 'ATTENDANCE', at: Date.parse(row.session_date + 'T12:00:00Z'), title: 'حضور: ' + row.status, detail: row.session_date })),
    ...(notes.results ?? []).map((row: any) => ({ type: 'NOTE', at: row.created_at, title: 'ملاحظة', detail: row.body })),
  ].sort((a, b) => (b.at ?? 0) - (a.at ?? 0));

  const assessmentsCount = await c.env.DB.prepare('SELECT COUNT(*) AS total FROM assessment_results WHERE tenant_id = ? AND student_id = ?')
    .bind(auth.tenantId, id)
    .first<{ total: number }>();

  return c.json({
    student: {
      id: student.id,
      fullName: student.full_name,
      classGroup: student.group_name,
      guardian: student.guardian_name,
      phones: student.phones ? student.phones.split(' / ') : [],
    },
    counts: {
      attendance: attendance.results?.length ?? 0,
      assessments: assessmentsCount?.total ?? 0,
      notes: notes.results?.length ?? 0,
      payments: payments.results?.length ?? 0,
    },
    items,
  });
});
