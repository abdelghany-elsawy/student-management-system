import { newId, nowMs } from './ids';
import type { Env } from './types';

export type SmsStatus = 'PENDING' | 'SENT' | 'FAILED' | 'NO_RECIPIENT' | 'CANCELLED';

export interface SendResult {
  ok: boolean;
  providerMessageId?: string;
  error?: string;
}

/**
 * Provider adapter. `console` writes to the Worker log (free, used for trials),
 * `http` posts to any gateway (Vodafone/Infobip/SMSMisr/WhatsApp bridge) with
 * SMS_HTTP_URL + SMS_HTTP_TOKEN, so switching provider needs no code change.
 */
export async function sendSms(env: Env, phone: string, body: string): Promise<SendResult> {
  const provider = (env.SMS_PROVIDER ?? 'console').toLowerCase();
  if (provider === 'console') {
    console.log('[sms:console]', phone.slice(0, 4) + '****' + phone.slice(-2), body.slice(0, 60));
    return { ok: true, providerMessageId: 'console-' + newId().slice(0, 8) };
  }
  if (!env.SMS_HTTP_URL) return { ok: false, error: 'SMS_HTTP_URL is not configured' };
  try {
    const res = await fetch(env.SMS_HTTP_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(env.SMS_HTTP_TOKEN ? { Authorization: `Bearer ${env.SMS_HTTP_TOKEN}` } : {}),
      },
      body: JSON.stringify({ to: phone, message: body, sender: env.SMS_HTTP_SENDER ?? '' }),
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, error: `${res.status}: ${text.slice(0, 180)}` };
    return { ok: true, providerMessageId: text.slice(0, 120) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'network error' };
  }
}

export async function enqueueSms(
  env: Env,
  input: {
    tenantId: string;
    studentId: string | null;
    attendanceRecordId?: string | null;
    messageType: string;
    phone: string;
    body: string;
  },
): Promise<void> {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO sms_requests (id, tenant_id, student_id, attendance_record_id, message_type, phone, body, status, attempts, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, ?)`,
  )
    .bind(newId(), input.tenantId, input.studentId, input.attendanceRecordId ?? null, input.messageType, input.phone, input.body, nowMs())
    .run();
}

export async function processQueue(env: Env, tenantId: string | null, limit = 25): Promise<{ processed: number; sent: number; failed: number }> {
  const rows = tenantId
    ? await env.DB.prepare("SELECT * FROM sms_requests WHERE status = 'PENDING' AND tenant_id = ? ORDER BY created_at LIMIT ?").bind(tenantId, limit).all<any>()
    : await env.DB.prepare("SELECT * FROM sms_requests WHERE status = 'PENDING' ORDER BY created_at LIMIT ?").bind(limit).all<any>();

  let sent = 0;
  let failed = 0;
  for (const row of rows.results ?? []) {
    const result = await sendSms(env, row.phone, row.body);
    const status: SmsStatus = result.ok ? 'SENT' : 'FAILED';
    if (result.ok) sent += 1;
    else failed += 1;
    await env.DB.batch([
      env.DB.prepare('UPDATE sms_requests SET status = ?, attempts = attempts + 1, provider_message_id = ?, error = ?, sent_at = ? WHERE id = ?').bind(
        status,
        result.providerMessageId ?? null,
        result.error ?? null,
        result.ok ? nowMs() : null,
        row.id,
      ),
      env.DB.prepare('INSERT INTO sms_attempts (id, tenant_id, sms_request_id, attempt_no, status, response, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(
        newId(),
        row.tenant_id,
        row.id,
        (row.attempts ?? 0) + 1,
        status,
        result.error ?? result.providerMessageId ?? null,
        nowMs(),
      ),
    ]);
  }
  return { processed: (rows.results ?? []).length, sent, failed };
}
