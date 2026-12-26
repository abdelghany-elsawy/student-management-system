import { Hono } from 'hono';
import { AUDIT_ACTIONS, logAudit } from '../audit';
import { conflict, notFound } from '../errors';
import { newId, nowMs } from '../ids';
import { authGuard, requireUser } from '../middleware';
import { assertWritable } from '../subscription';
import type { AuthUser, Env, Variables } from '../types';

export const groupRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
groupRoutes.use('*', authGuard);

interface GroupRow {
  id: string;
  name: string;
  default_monthly_price: number;
  archived_at: number | null;
  student_count?: number;
  assessment_category_count?: number;
}

async function withDays(env: Env, tenantId: string, groups: GroupRow[]) {
  if (!groups.length) return [];
  const placeholders = groups.map(() => '?').join(',');
  const rows = await env.DB.prepare(`SELECT class_group_id, day_of_week FROM class_group_days WHERE class_group_id IN (${placeholders})`)
    .bind(...groups.map((g) => g.id))
    .all<{ class_group_id: string; day_of_week: string }>();
  const byGroup = new Map<string, string[]>();
  for (const row of rows.results ?? []) {
    const list = byGroup.get(row.class_group_id) ?? [];
    list.push(row.day_of_week);
    byGroup.set(row.class_group_id, list);
  }
  return groups.map((g) => ({
    id: g.id,
    name: g.name,
    defaultMonthlyPrice: g.default_monthly_price,
    archived: g.archived_at !== null,
    sessionDays: byGroup.get(g.id) ?? [],
    studentCount: g.student_count ?? 0,
    assessmentCategoryCount: g.assessment_category_count ?? 0,
  }));
}

groupRoutes.get('/', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  const includeArchived = c.req.query('includeArchived') === 'true';
  const rows = await c.env.DB.prepare(
    `SELECT g.id, g.name, g.default_monthly_price, g.archived_at,
            (SELECT COUNT(*) FROM students s WHERE s.class_group_id = g.id AND s.archived_at IS NULL) AS student_count,
            (SELECT COUNT(*) FROM assessment_categories ac WHERE ac.class_group_id = g.id) AS assessment_category_count
     FROM class_groups g
     WHERE g.tenant_id = ? AND g.archived_at IS ${includeArchived ? 'NOT NULL' : 'NULL'} ORDER BY g.name`,
  )
    .bind(auth.tenantId)
    .all<GroupRow>();
  const items = await withDays(c.env, auth.tenantId, rows.results ?? []);
  return c.json({ items, total: items.length });
});

groupRoutes.post('/', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const body = await c.req.json<{ name?: string; defaultMonthlyPrice?: number; sessionDays?: string[] }>();
  const name = (body.name ?? '').trim();
  if (!name) throw conflict('اسم المجموعة مطلوب', 'NAME_REQUIRED');
  const id = newId();
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO class_groups (id, tenant_id, name, default_monthly_price, created_at) VALUES (?, ?, ?, ?, ?)').bind(
      id, auth.tenantId, name, Number(body.defaultMonthlyPrice ?? 0), nowMs(),
    ),
    ...(body.sessionDays ?? []).map((day) =>
      c.env.DB.prepare('INSERT INTO class_group_days (id, tenant_id, class_group_id, day_of_week) VALUES (?, ?, ?, ?)').bind(
        newId(), auth.tenantId, id, day,
      ),
    ),
  ]);
  await logAudit(c.env, { tenantId: auth.tenantId, userId: auth.id, entityType: 'CLASS_GROUP', entityId: id, action: AUDIT_ACTIONS.CREATED, newValue: { name } });
  return c.json({ id, name, defaultMonthlyPrice: Number(body.defaultMonthlyPrice ?? 0), archived: false, sessionDays: body.sessionDays ?? [] }, 201);
});

groupRoutes.post('/:id/archive', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const id = c.req.param('id');
  const group = await c.env.DB.prepare('SELECT id FROM class_groups WHERE id = ? AND tenant_id = ?').bind(id, auth.tenantId).first();
  if (!group) throw notFound('المجموعة غير موجودة');
  await c.env.DB.prepare('UPDATE class_groups SET archived_at = ? WHERE id = ?').bind(nowMs(), id).run();
  await logAudit(c.env, { tenantId: auth.tenantId, userId: auth.id, entityType: 'CLASS_GROUP', entityId: id, action: AUDIT_ACTIONS.ARCHIVED });
  return c.json({ ok: true });
});

groupRoutes.post('/:id/restore', async (c) => {
  const auth = requireUser(c.get('auth')) as AuthUser;
  await assertWritable(c.env, auth.tenantId);
  const id = c.req.param('id');
  const group = await c.env.DB.prepare('SELECT id FROM class_groups WHERE id = ? AND tenant_id = ?').bind(id, auth.tenantId).first();
  if (!group) throw notFound('المجموعة غير موجودة');
  await c.env.DB.prepare('UPDATE class_groups SET archived_at = NULL WHERE id = ?').bind(id).run();
  await logAudit(c.env, { tenantId: auth.tenantId, userId: auth.id, entityType: 'CLASS_GROUP', entityId: id, action: AUDIT_ACTIONS.RESTORED });
  return c.json({ ok: true });
});
