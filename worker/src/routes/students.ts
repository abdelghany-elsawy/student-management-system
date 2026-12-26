import { Hono } from 'hono';
import { AUDIT_ACTIONS, logAudit } from '../audit';
import { badRequest, conflict, notFound } from '../errors';
import { newId, nowMs } from '../ids';
import { authGuard, requireUser } from '../middleware';
import { assertWritable } from '../subscription';
import type { AuthUser, Env, Variables } from '../types';

function newQrToken() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export const studentRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
studentRoutes.use('*', authGuard);

interface StudentRow {
  id: string;
  full_name: string;
  class_group_id: string;
  guardian_id: string;
  group_name: string;
  default_monthly_price: number;
  guardian_name: string;
  phone: string | null;
  archived_at: number | null;
  qr_token: string | null;
}

const STUDENT_SELECT = `
  SELECT s.id, s.full_name, s.class_group_id, s.guardian_id, s.archived_at, s.qr_token,
         g.name AS group_name, g.default_monthly_price,
         gu.full_name AS guardian_name,
         (SELECT phone_number FROM guardian_phones p WHERE p.guardian_id = s.guardian_id AND p.archived_at IS NULL
          ORDER BY p.is_primary DESC LIMIT 1) AS phone
  FROM students s
  JOIN class_groups g ON g.id = s.class_group_id
  JOIN guardians gu ON gu.id = s.guardian_id
`;

function toStudent(row: StudentRow) {
  return {
    id: row.id,
    fullName: row.full_name,
    archived: row.archived_at !== null,
    classGroup: { id: row.class_group_id, name: row.group_name, defaultMonthlyPrice: row.default_monthly_price },
    guardian: { id: row.guardian_id, fullName: row.guardian_name, phone: row.phone },
    qrToken: row.qr_token,
  };
}

studentRoutes.get('/', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const search = (c.req.query('search') ?? '').trim();
  const includeArchived = c.req.query('includeArchived') === 'true';
  const page = Math.max(1, Number(c.req.query('page') ?? 1) || 1);
  const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? 20) || 20));
  const offset = (page - 1) * limit;

  const filters: string[] = ['s.tenant_id = ?', includeArchived ? 's.archived_at IS NOT NULL' : 's.archived_at IS NULL'];
  const params: unknown[] = [auth.tenantId];
  if (search) {
    filters.push('(s.full_name LIKE ? OR gu.full_name LIKE ? OR EXISTS (SELECT 1 FROM guardian_phones p WHERE p.guardian_id = s.guardian_id AND p.phone_number LIKE ?))');
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }
  const where = filters.join(' AND ');

  const listRes = await c.env.DB.prepare(`${STUDENT_SELECT} WHERE ${where} ORDER BY s.full_name LIMIT ? OFFSET ?`)
    .bind(...params, limit, offset)
    .all<StudentRow>();
  const countRes = await c.env.DB.prepare(
    `SELECT COUNT(*) AS total FROM students s JOIN guardians gu ON gu.id = s.guardian_id WHERE ${where}`,
  )
    .bind(...params)
    .first<{ total: number }>();

  const total = countRes?.total ?? 0;
  return c.json({
    items: (listRes.results ?? []).map(toStudent),
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  });
});

studentRoutes.get('/:id', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const row = await c.env.DB.prepare(`${STUDENT_SELECT} WHERE s.id = ? AND s.tenant_id = ?`)
    .bind(c.req.param('id'), auth.tenantId)
    .first<StudentRow>();
  if (!row) throw notFound('الطالب غير موجود');
  const phones = await c.env.DB.prepare('SELECT id, phone_number, is_primary, label FROM guardian_phones WHERE guardian_id = ? AND archived_at IS NULL')
    .bind(row.guardian_id)
    .all<{ id: string; phone_number: string; is_primary: number; label: string | null }>();
  return c.json({
    ...toStudent(row),
    guardianPhones: (phones.results ?? []).map((p) => ({ id: p.id, phoneNumber: p.phone_number, isPrimary: p.is_primary === 1, label: p.label })),
  });
});

studentRoutes.post('/', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const body = await c.req.json<{
    fullName?: string;
    classGroupId?: string;
    guardian?: { fullName?: string; phones?: Array<{ phoneNumber: string; isPrimary?: boolean; label?: string }> };
  }>();
  const fullName = (body.fullName ?? '').trim();
  const guardianName = (body.guardian?.fullName ?? '').trim();
  if (!fullName) throw badRequest('اسم الطالب مطلوب', 'NAME_REQUIRED');
  if (!body.classGroupId) throw badRequest('المجموعة مطلوبة', 'GROUP_REQUIRED');
  if (!guardianName) throw badRequest('اسم ولي الأمر مطلوب', 'GUARDIAN_REQUIRED');

  const group = await c.env.DB.prepare('SELECT id, archived_at FROM class_groups WHERE id = ? AND tenant_id = ?')
    .bind(body.classGroupId, auth.tenantId)
    .first<{ id: string; archived_at: number | null }>();
  if (!group) throw notFound('المجموعة غير موجودة');
  if (group.archived_at) throw conflict('المجموعة مؤرشفة. لازم ترجعها الأول', 'GROUP_ARCHIVED');

  const studentId = newId();
  const guardianId = newId();
  const createdAt = nowMs();
  const phones = body.guardian?.phones ?? [];
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO guardians (id, tenant_id, full_name, created_at) VALUES (?, ?, ?, ?)').bind(guardianId, auth.tenantId, guardianName, createdAt),
    ...phones.map((phone, index) =>
      c.env.DB.prepare('INSERT INTO guardian_phones (id, tenant_id, guardian_id, phone_number, is_primary, label) VALUES (?, ?, ?, ?, ?, ?)').bind(
        newId(), auth.tenantId, guardianId, phone.phoneNumber, phone.isPrimary ?? index === 0 ? 1 : 0, phone.label ?? null,
      ),
    ),
    c.env.DB.prepare('INSERT INTO students (id, tenant_id, full_name, class_group_id, guardian_id, created_at, qr_token) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(
      studentId, auth.tenantId, fullName, body.classGroupId, guardianId, createdAt, newQrToken(),
    ),
  ]);
  await logAudit(c.env, { tenantId: auth.tenantId, userId: auth.id, entityType: 'STUDENT', entityId: studentId, action: AUDIT_ACTIONS.CREATED, newValue: { fullName } });
  return c.json({ id: studentId, fullName, guardian: { id: guardianId, fullName: guardianName } }, 201);
});

studentRoutes.post('/:id/archive', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const id = c.req.param('id');
  const row = await c.env.DB.prepare('SELECT id FROM students WHERE id = ? AND tenant_id = ?').bind(id, auth.tenantId).first();
  if (!row) throw notFound('الطالب غير موجود');
  await c.env.DB.prepare('UPDATE students SET archived_at = ? WHERE id = ?').bind(nowMs(), id).run();
  await logAudit(c.env, { tenantId: auth.tenantId, userId: auth.id, entityType: 'STUDENT', entityId: id, action: AUDIT_ACTIONS.ARCHIVED });
  return c.json({ ok: true });
});

studentRoutes.post('/:id/restore', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const id = c.req.param('id');
  const row = await c.env.DB.prepare('SELECT id FROM students WHERE id = ? AND tenant_id = ?').bind(id, auth.tenantId).first();
  if (!row) throw notFound('الطالب غير موجود');
  await c.env.DB.prepare('UPDATE students SET archived_at = NULL WHERE id = ?').bind(id).run();
  await logAudit(c.env, { tenantId: auth.tenantId, userId: auth.id, entityType: 'STUDENT', entityId: id, action: AUDIT_ACTIONS.RESTORED });
  return c.json({ ok: true });
});
