import { newId, nowMs } from './ids';
import type { Env } from './types';

export const AUDIT_ACTIONS = {
  CREATED: 'CREATED',
  UPDATED: 'UPDATED',
  DELETED: 'DELETED',
  ARCHIVED: 'ARCHIVED',
  RESTORED: 'RESTORED',
  FINALIZED: 'FINALIZED',
  REOPENED: 'REOPENED',
  PAID: 'PAID',
} as const;

export async function logAudit(
  env: Env,
  input: {
    tenantId: string;
    userId?: string | null;
    entityType: string;
    entityId?: string | null;
    action: string;
    oldValue?: unknown;
    newValue?: unknown;
  },
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO audit_logs (id, tenant_id, user_id, entity_type, entity_id, action, old_value, new_value, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      newId(),
      input.tenantId,
      input.userId ?? null,
      input.entityType,
      input.entityId ?? null,
      input.action,
      input.oldValue === undefined ? null : JSON.stringify(input.oldValue),
      input.newValue === undefined ? null : JSON.stringify(input.newValue),
      nowMs(),
    )
    .run();
}
