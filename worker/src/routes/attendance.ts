import { Hono } from 'hono';
import { AUDIT_ACTIONS, logAudit } from '../audit';
import { addDaysIso, civilWeekday, parseIsoDate } from '../dates';
import { badRequest, conflict, notFound } from '../errors';
import { newId, nowMs } from '../ids';
import { authGuard, requireUser } from '../middleware';
import { enqueueSms } from '../sms';
import { assertWritable, getSettings, getSubscriptionState, todayIso } from '../subscription';
import type { AuthUser, Env, Variables } from '../types';

export const attendanceRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
attendanceRoutes.use('*', authGuard);

const VALID_STATUS = ['PRESENT', 'ABSENT', 'LATE'];

attendanceRoutes.post('/scan', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const body = await c.req.json<{ token?: string }>();
  const token = (body.token ?? '').trim();
  if (!token) throw badRequest('الكود مطلوب', 'TOKEN_REQUIRED');

  const student = await c.env.DB.prepare(
    `SELECT s.id, s.full_name, s.class_group_id, g.name AS group_name
     FROM students s JOIN class_groups g ON g.id = s.class_group_id
     WHERE s.qr_token = ? AND s.tenant_id = ? AND s.archived_at IS NULL`,
  )
    .bind(token, auth.tenantId)
    .first<{ id: string; full_name: string; class_group_id: string; group_name: string }>();
  if (!student) throw notFound('الكود غير معروف');

  const date = todayIso(c.env);
  let session = await c.env.DB.prepare(
    'SELECT id, status FROM attendance_sessions WHERE tenant_id = ? AND class_group_id = ? AND session_date = ?',
  )
    .bind(auth.tenantId, student.class_group_id, date)
    .first<{ id: string; status: string }>();

  if (!session) {
    const id = newId();
    await c.env.DB.prepare('INSERT INTO attendance_sessions (id, tenant_id, class_group_id, session_date, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, auth.tenantId, student.class_group_id, date, 'DRAFT', nowMs())
      .run();
    session = { id, status: 'DRAFT' };
    await logAudit(c.env, { tenantId: auth.tenantId, userId: auth.id, entityType: 'ATTENDANCE_SESSION', entityId: id, action: AUDIT_ACTIONS.CREATED, newValue: { date, source: 'QR' } });
  }

  if (session.status === 'FINALIZED') {
    throw conflict('جلسة النهاردة معتمدة بالفعل. افتحها للتعديل الأول.', 'SESSION_FINALIZED');
  }

  const settings = await getSettings(c.env, auth.tenantId);
  const state = await getSubscriptionState(c.env, auth.tenantId);
  if (settings.block_attendance_for_unpaid_students === 1) {
    const paid = await c.env.DB.prepare('SELECT 1 AS ok FROM payment_records WHERE tenant_id = ? AND student_id = ? AND period_start = ? LIMIT 1')
      .bind(auth.tenantId, student.id, state.periodStart)
      .first<{ ok: number }>();
    if (!paid) throw conflict('الطالب غير مسدد: مسموح غياب فقط', 'UNPAID_CANNOT_BE_PRESENT', { studentId: student.id });
  }

  const existing = await c.env.DB.prepare('SELECT status FROM attendance_records WHERE session_id = ? AND student_id = ?')
    .bind(session.id, student.id)
    .first<{ status: string }>();

  await c.env.DB.prepare(
    `INSERT INTO attendance_records (id, tenant_id, session_id, student_id, status, note, updated_at)
     VALUES (?, ?, ?, ?, 'PRESENT', NULL, ?)
     ON CONFLICT(session_id, student_id) DO UPDATE SET status = 'PRESENT', updated_at = excluded.updated_at`,
  )
    .bind(newId(), auth.tenantId, session.id, student.id, nowMs())
    .run();

  await logAudit(c.env, { tenantId: auth.tenantId, userId: auth.id, entityType: 'ATTENDANCE_RECORD', entityId: student.id, action: AUDIT_ACTIONS.UPDATED, newValue: { source: 'QR', status: 'PRESENT' } });

  return c.json({
    student: { id: student.id, fullName: student.full_name },
    group: { id: student.class_group_id, name: student.group_name },
    sessionId: session.id,
    date,
    status: 'PRESENT',
    previousStatus: existing?.status ?? null,
    alreadyMarked: existing?.status === 'PRESENT',
    scannedAt: nowMs(),
  });
});

attendanceRoutes.get('/today', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const date = c.req.query('date') ?? todayIso(c.env);
  const weekday = civilWeekday(date);
  const groups = await c.env.DB.prepare(
    `SELECT g.id, g.name,
            (SELECT COUNT(*) FROM students s WHERE s.class_group_id = g.id AND s.archived_at IS NULL) AS students,
            (SELECT id FROM attendance_sessions a WHERE a.class_group_id = g.id AND a.session_date = ?) AS session_id,
            (SELECT status FROM attendance_sessions a WHERE a.class_group_id = g.id AND a.session_date = ?) AS session_status
     FROM class_groups g
     WHERE g.tenant_id = ? AND g.archived_at IS NULL
       AND EXISTS (SELECT 1 FROM class_group_days d WHERE d.class_group_id = g.id AND d.day_of_week = ?)
     ORDER BY g.name`,
  )
    .bind(date, date, auth.tenantId, weekday)
    .all<{ id: string; name: string; students: number; session_id: string | null; session_status: string | null }>();

  return c.json({
    date,
    groups: (groups.results ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      students: row.students,
      session: row.session_id ? { id: row.session_id, status: row.session_status } : null,
    })),
  });
});

attendanceRoutes.post('/sessions', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const body = await c.req.json<{ classGroupId?: string; date?: string }>();
  const date = body.date ?? todayIso(c.env);
  if (!body.classGroupId) throw badRequest('المجموعة مطلوبة', 'GROUP_REQUIRED');

  const group = await c.env.DB.prepare('SELECT id, archived_at FROM class_groups WHERE id = ? AND tenant_id = ?')
    .bind(body.classGroupId, auth.tenantId)
    .first<{ id: string; archived_at: number | null }>();
  if (!group) throw notFound('المجموعة غير موجودة');
  if (group.archived_at) throw conflict('المجموعة مؤرشفة', 'GROUP_ARCHIVED');

  const existing = await c.env.DB.prepare('SELECT id FROM attendance_sessions WHERE class_group_id = ? AND session_date = ?')
    .bind(body.classGroupId, date)
    .first<{ id: string }>();
  if (existing) throw conflict('فيه جلسة بالفعل للمجموعة في التاريخ ده', 'SESSION_EXISTS');

  const id = newId();
  await c.env.DB.prepare('INSERT INTO attendance_sessions (id, tenant_id, class_group_id, session_date, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, auth.tenantId, body.classGroupId, date, 'DRAFT', nowMs())
    .run();
  await logAudit(c.env, { tenantId: auth.tenantId, userId: auth.id, entityType: 'ATTENDANCE_SESSION', entityId: id, action: AUDIT_ACTIONS.CREATED, newValue: { date } });
  return c.json({ id, classGroupId: body.classGroupId, sessionDate: date, status: 'DRAFT' }, 201);
});

attendanceRoutes.get('/sessions/:id', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const session = await c.env.DB.prepare(
    'SELECT a.id, a.session_date, a.status, a.finalized_at, a.class_group_id, g.name AS group_name FROM attendance_sessions a JOIN class_groups g ON g.id = a.class_group_id WHERE a.id = ? AND a.tenant_id = ?',
  )
    .bind(c.req.param('id'), auth.tenantId)
    .first<{ id: string; session_date: string; status: string; finalized_at: number | null; class_group_id: string; group_name: string }>();
  if (!session) throw notFound('الجلسة غير موجودة');

  const settings = await getSettings(c.env, auth.tenantId);
  const state = await getSubscriptionState(c.env, auth.tenantId);
  const paid = await c.env.DB.prepare('SELECT student_id FROM payment_records WHERE tenant_id = ? AND period_start = ? GROUP BY student_id')
    .bind(auth.tenantId, state.periodStart)
    .all<{ student_id: string }>();
  const paidSet = new Set((paid.results ?? []).map((row) => row.student_id));

  const roster = await c.env.DB.prepare(
    `SELECT s.id, s.full_name, r.status, r.id AS record_id
     FROM students s LEFT JOIN attendance_records r ON r.student_id = s.id AND r.session_id = ?
     WHERE s.class_group_id = ? AND s.archived_at IS NULL ORDER BY s.full_name`,
  )
    .bind(session.id, session.class_group_id)
    .all<{ id: string; full_name: string; status: string | null; record_id: string | null }>();

  const rosterRows = roster.results ?? [];
  const summary = {
    present: rosterRows.filter((row) => row.status === 'PRESENT').length,
    absent: rosterRows.filter((row) => row.status === 'ABSENT').length,
    late: rosterRows.filter((row) => row.status === 'LATE').length,
    total: rosterRows.length,
  };

  return c.json({
    id: session.id,
    sessionDate: session.session_date,
    status: session.status,
    finalizedAt: session.finalized_at,
    canReopen: session.status === 'FINALIZED',
    classGroup: { id: session.class_group_id, name: session.group_name },
    summary,
    students: (roster.results ?? []).map((row) => {
      const isPaid = paidSet.has(row.id);
      return {
        id: row.id,
        fullName: row.full_name,
        paid: isPaid,
        status: row.status,
        recordId: row.record_id,
        blockedToPresent: settings.block_attendance_for_unpaid_students === 1 && !isPaid,
      };
    }),
  });
});

attendanceRoutes.patch('/sessions/:id/records', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const session = await c.env.DB.prepare('SELECT id, status FROM attendance_sessions WHERE id = ? AND tenant_id = ?')
    .bind(c.req.param('id'), auth.tenantId)
    .first<{ id: string; status: string }>();
  if (!session) throw notFound('الجلسة غير موجودة');
  if (session.status === 'FINALIZED') throw conflict('الجلسة معتمدة. لازم Reopen قبل التعديل', 'SESSION_FINALIZED');

  const body = await c.req.json<{ records?: Array<{ studentId: string; status: string; note?: string }> }>();
  const records = body.records ?? [];
  if (!records.length) throw badRequest('مفيش سجلات', 'NO_RECORDS');

  const settings = await getSettings(c.env, auth.tenantId);
  const state = await getSubscriptionState(c.env, auth.tenantId);
  const paidRows = await c.env.DB.prepare('SELECT student_id FROM payment_records WHERE tenant_id = ? AND period_start = ? GROUP BY student_id')
    .bind(auth.tenantId, state.periodStart)
    .all<{ student_id: string }>();
  const paidSet = new Set((paidRows.results ?? []).map((row) => row.student_id));

  const statements = [];
  for (const record of records) {
    if (!VALID_STATUS.includes(record.status)) throw badRequest('حالة غير صالحة: ' + record.status, 'STATUS_INVALID');
    if (record.status === 'PRESENT' && settings.block_attendance_for_unpaid_students === 1 && !paidSet.has(record.studentId)) {
      throw conflict('الطالب غير مسدد: مسموح غياب فقط', 'UNPAID_CANNOT_BE_PRESENT', { studentId: record.studentId });
    }
    statements.push(
      c.env.DB.prepare(
        `INSERT INTO attendance_records (id, tenant_id, session_id, student_id, status, note, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, student_id) DO UPDATE SET status = excluded.status, note = excluded.note, updated_at = excluded.updated_at`,
      ).bind(newId(), auth.tenantId, session.id, record.studentId, record.status, record.note ?? null, nowMs()),
    );
  }
  await c.env.DB.batch(statements);
  return c.json({ ok: true, saved: records.length });
});

attendanceRoutes.post('/sessions/:id/finalize', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const body = await c.req.json<{ markRemainingAbsent?: boolean; confirmPartial?: boolean }>().catch(() => ({}) as any);
  const session = await c.env.DB.prepare('SELECT id, status, session_date, class_group_id FROM attendance_sessions WHERE id = ? AND tenant_id = ?')
    .bind(c.req.param('id'), auth.tenantId)
    .first<{ id: string; status: string; session_date: string; class_group_id: string }>();
  if (!session) throw notFound('الجلسة غير موجودة');
  if (session.status === 'FINALIZED') throw conflict('الجلسة معتمدة بالفعل', 'SESSION_FINALIZED');

  const missing = await c.env.DB.prepare(
    `SELECT COUNT(*) AS missing FROM students s
     WHERE s.class_group_id = ? AND s.archived_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM attendance_records r WHERE r.session_id = ? AND r.student_id = s.id)`,
  )
    .bind(session.class_group_id, session.id)
    .first<{ missing: number }>();

  if ((missing?.missing ?? 0) > 0) {
    if (!body.markRemainingAbsent && !body.confirmPartial) {
      throw conflict('فيه طلاب بدون تسجيل حضور. سجّل الكل أو أكّد الاعتماد الجزئي', 'INCOMPLETE_ROSTER', { missing: missing?.missing });
    }
    if (body.markRemainingAbsent) {
      await c.env.DB.prepare(
        `INSERT INTO attendance_records (id, tenant_id, session_id, student_id, status, updated_at)
         SELECT lower(hex(randomblob(16))), ?, ?, s.id, 'ABSENT', ?
         FROM students s WHERE s.class_group_id = ? AND s.archived_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM attendance_records r WHERE r.session_id = ? AND r.student_id = s.id)`,
      )
        .bind(auth.tenantId, session.id, nowMs(), session.class_group_id, session.id)
        .run();
    }
  }

  await c.env.DB.prepare("UPDATE attendance_sessions SET status = 'FINALIZED', finalized_at = ? WHERE id = ?").bind(nowMs(), session.id).run();
  await logAudit(c.env, { tenantId: auth.tenantId, userId: auth.id, entityType: 'ATTENDANCE_SESSION', entityId: session.id, action: AUDIT_ACTIONS.FINALIZED });

  // Queue absence messages for guardians (respecting the per-type mode).
  const modeRow = await c.env.DB.prepare("SELECT mode FROM sms_type_settings WHERE tenant_id = ? AND message_type = 'ABSENCE'")
    .bind(auth.tenantId)
    .first<{ mode: string }>();
  let queued = 0;
  let noRecipient = 0;
  if ((modeRow?.mode ?? 'AUTOMATIC') === 'AUTOMATIC') {
    const absentees = await c.env.DB.prepare(
      `SELECT r.id AS record_id, s.id AS student_id, s.full_name,
              (SELECT phone_number FROM guardian_phones p WHERE p.guardian_id = s.guardian_id AND p.archived_at IS NULL ORDER BY p.is_primary DESC LIMIT 1) AS phone
       FROM attendance_records r JOIN students s ON s.id = r.student_id
       WHERE r.session_id = ? AND r.status = 'ABSENT'`,
    )
      .bind(session.id)
      .all<{ record_id: string; student_id: string; full_name: string; phone: string | null }>();

    for (const row of absentees.results ?? []) {
      if (!row.phone) {
        noRecipient += 1;
        await c.env.DB.prepare(
          `INSERT OR IGNORE INTO sms_requests (id, tenant_id, student_id, attendance_record_id, message_type, phone, body, status, attempts, created_at)
           VALUES (?, ?, ?, ?, 'ABSENCE', '', ?, 'NO_RECIPIENT', 0, ?)`,
        )
          .bind(newId(), auth.tenantId, row.student_id, row.record_id, 'غياب ' + row.full_name + ' — ' + session.session_date, nowMs())
          .run();
        continue;
      }
      await enqueueSms(c.env, {
        tenantId: auth.tenantId,
        studentId: row.student_id,
        attendanceRecordId: row.record_id,
        messageType: 'ABSENCE',
        phone: row.phone,
        body: `غياب ${row.full_name} يوم ${session.session_date}. للاستفسار تواصل مع السنتر.`,
      });
      queued += 1;
    }
  }

  const finalRoster = await c.env.DB.prepare(
    'SELECT status FROM attendance_records WHERE session_id = ?',
  ).bind(session.id).all<{ status: string }>();
  const statuses = (finalRoster.results ?? []).map((row) => row.status);
  return c.json({
    ok: true,
    status: 'FINALIZED',
    summary: {
      present: statuses.filter((value) => value === 'PRESENT').length,
      absent: statuses.filter((value) => value === 'ABSENT').length,
      late: statuses.filter((value) => value === 'LATE').length,
      total: statuses.length,
    },
    sms: { queued, noRecipient },
    smsQueued: queued,
    noRecipient,
  });
});

attendanceRoutes.post('/sessions/:id/reopen', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const body = await c.req.json<{ reason?: string }>().catch(() => ({}) as { reason?: string });
  const session = await c.env.DB.prepare('SELECT id, status, session_date FROM attendance_sessions WHERE id = ? AND tenant_id = ?')
    .bind(c.req.param('id'), auth.tenantId)
    .first<{ id: string; status: string; session_date: string }>();
  if (!session) throw notFound('الجلسة غير موجودة');
  if (session.status !== 'FINALIZED') throw conflict('الجلسة مش معتمدة', 'SESSION_NOT_FINALIZED');

  const settings = await getSettings(c.env, auth.tenantId);
  const windowEnd = addDaysIso(session.session_date, settings.attendance_edit_window_days);
  const today = todayIso(c.env);
  if (today > windowEnd) throw conflict('انتهت نافذة التعديل', 'EDIT_WINDOW_CLOSED', { windowEnd });

  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE attendance_sessions SET status = 'DRAFT', reopened_at = ? WHERE id = ?").bind(nowMs(), session.id),
    c.env.DB.prepare("UPDATE sms_requests SET status = 'CANCELLED' WHERE attendance_record_id IN (SELECT id FROM attendance_records WHERE session_id = ?) AND status = 'PENDING'").bind(session.id),
  ]);
  await logAudit(c.env, { tenantId: auth.tenantId, userId: auth.id, entityType: 'ATTENDANCE_SESSION', entityId: session.id, action: AUDIT_ACTIONS.REOPENED, newValue: { reason: body.reason ?? null } });
  return c.json({ ok: true, status: 'DRAFT' });
});

attendanceRoutes.get('/sessions', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const limit = Math.min(50, Math.max(1, Number(c.req.query('limit') ?? 20) || 20));
  const rows = await c.env.DB.prepare(
    `SELECT a.id, a.session_date, a.status, g.name AS group_name,
            (SELECT COUNT(*) FROM attendance_records r WHERE r.session_id = a.id AND r.status = 'PRESENT') AS present,
            (SELECT COUNT(*) FROM attendance_records r WHERE r.session_id = a.id AND r.status = 'ABSENT') AS absent,
            (SELECT COUNT(*) FROM attendance_records r WHERE r.session_id = a.id AND r.status = 'LATE') AS late
     FROM attendance_sessions a JOIN class_groups g ON g.id = a.class_group_id
     WHERE a.tenant_id = ? ORDER BY a.session_date DESC, a.created_at DESC LIMIT ?`,
  )
    .bind(auth.tenantId, limit)
    .all<{ id: string; session_date: string; status: string; group_name: string; present: number; absent: number; late: number }>();
  return c.json({
    items: (rows.results ?? []).map((row) => ({
      id: row.id,
      sessionDate: row.session_date,
      status: row.status,
      classGroup: { name: row.group_name },
      summary: { present: row.present, absent: row.absent, late: row.late },
    })),
  });
});
