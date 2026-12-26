import { addDays, computeBillingPeriod, computeTrialEnd, daysBetween, toCivil } from './dates';
import { ApiError } from './errors';
import type { Env } from './types';

export type TenantStatus = 'TRIAL' | 'ACTIVE' | 'GRACE' | 'RESTRICTED' | 'ARCHIVED';

export interface SubscriptionState {
  status: TenantStatus;
  periodStart: string;
  periodEnd: string;
  dueDate: Date;
  trialEndsAt: Date;
  graceEndsAt: Date;
  archiveAt: Date;
  daysUntilDue: number;
  billingRecord: { id: string; status: string; amountDue: number } | null;
  canWrite: boolean;
  canSendSms: boolean;
}

interface TenantRow {
  id: string;
  name: string;
  status: TenantStatus;
  created_at: number;
  restricted_at: number | null;
  archived_at: number | null;
}

interface SettingsRow {
  grace_period_days: number;
  archive_after_restricted_days: number;
  student_billing_cycle_type: string;
  block_attendance_for_unpaid_students: number;
  attendance_edit_window_days: number;
  sms_mode: string;
}

export async function getTenantOrFail(env: Env, tenantId: string): Promise<TenantRow> {
  const row = await env.DB.prepare('SELECT * FROM tenants WHERE id = ?').bind(tenantId).first<TenantRow>();
  if (!row) throw new ApiError(404, 'الحساب غير موجود', 'TENANT_NOT_FOUND');
  return row;
}

export async function getSettings(env: Env, tenantId: string): Promise<SettingsRow> {
  const row = await env.DB.prepare('SELECT * FROM tenant_settings WHERE tenant_id = ?').bind(tenantId).first<SettingsRow>();
  if (row) return row;
  await env.DB.prepare('INSERT INTO tenant_settings (tenant_id) VALUES (?)').bind(tenantId).run();
  return (await env.DB.prepare('SELECT * FROM tenant_settings WHERE tenant_id = ?').bind(tenantId).first<SettingsRow>())!;
}

/** Single source of truth for the tenant lifecycle. Computed on read, persisted on change. */
export async function getSubscriptionState(env: Env, tenantId: string, now = new Date()): Promise<SubscriptionState> {
  const tenant = await getTenantOrFail(env, tenantId);
  const settings = await getSettings(env, tenantId);
  const timeZone = env.DEFAULT_TIMEZONE ?? 'Africa/Cairo';
  const trialDays = Number(env.TRIAL_DAYS ?? 7);
  const createdAt = new Date(tenant.created_at);

  const { periodStart, periodEnd, isFirstPeriod } = computeBillingPeriod(createdAt, now, timeZone);
  const trialEndsAt = computeTrialEnd(createdAt, trialDays);
  const dueDate = isFirstPeriod ? trialEndsAt : new Date(`${periodStart}T00:00:00Z`);

  const record = await env.DB.prepare('SELECT id, status, amount_due FROM billing_records WHERE tenant_id = ? AND period_start = ?')
    .bind(tenantId, periodStart)
    .first<{ id: string; status: string; amount_due: number }>();

  const graceEndsAt = addDays(dueDate, settings.grace_period_days);
  const archiveAt = addDays(graceEndsAt, settings.archive_after_restricted_days);

  let status: TenantStatus;
  if (tenant.status === 'ARCHIVED') status = 'ARCHIVED';
  else if (record?.status === 'CONFIRMED') status = 'ACTIVE';
  else if (now.getTime() < dueDate.getTime()) status = 'TRIAL';
  else if (now.getTime() < graceEndsAt.getTime()) status = 'GRACE';
  else if (now.getTime() < archiveAt.getTime()) status = 'RESTRICTED';
  else status = 'ARCHIVED';

  if (status !== tenant.status) {
    const restrictedAt = status === 'RESTRICTED' && !tenant.restricted_at ? now.getTime() : status === 'RESTRICTED' ? tenant.restricted_at : null;
    const archivedAt = status === 'ARCHIVED' && !tenant.archived_at ? now.getTime() : status === 'ARCHIVED' ? tenant.archived_at : null;
    await env.DB.prepare('UPDATE tenants SET status = ?, restricted_at = ?, archived_at = ? WHERE id = ?')
      .bind(status, restrictedAt, archivedAt, tenantId)
      .run();
  }

  const canWrite = status === 'TRIAL' || status === 'ACTIVE' || status === 'GRACE';
  return {
    status,
    periodStart,
    periodEnd,
    dueDate,
    trialEndsAt,
    graceEndsAt,
    archiveAt,
    daysUntilDue: daysBetween(now, dueDate),
    billingRecord: record ? { id: record.id, status: record.status, amountDue: record.amount_due } : null,
    canWrite,
    canSendSms: canWrite,
  };
}

export async function assertWritable(env: Env, tenantId: string): Promise<SubscriptionState> {
  const state = await getSubscriptionState(env, tenantId);
  if (!state.canWrite) {
    throw new ApiError(
      403,
      state.status === 'RESTRICTED'
        ? 'الاشتراك موقوف مؤقتًا: يمكنك عرض البيانات لكن لا يمكن الإضافة أو إرسال الرسائل'
        : 'الحساب مؤرشف: جدّد الاشتراك لإعادة التفعيل',
      'SUBSCRIPTION_RESTRICTED',
      { status: state.status },
    );
  }
  return state;
}

export function todayIso(env: Env, now = new Date()): string {
  return toCivil(now, env.DEFAULT_TIMEZONE ?? 'Africa/Cairo');
}
