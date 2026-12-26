import { env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { applyMigrations } from './helpers';

interface Registered {
  accessToken: string;
  tenant: { id: string; name: string };
  user: { id: string; email: string };
}

async function api(path: string, init: RequestInit = {}, token?: string): Promise<Response> {
  const headers = new Headers(init.headers ?? {});
  headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return SELF.fetch('https://api.test' + path, { ...init, headers });
}

async function register(name: string, email: string): Promise<Registered> {
  const res = await api('/api/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({ tenantName: name, email, password: 'Password123' }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as Registered;
}

describe('cloudflare api', () => {
  beforeAll(async () => {
    await applyMigrations(env.DB);
  });

  it('reports health with a live database', async () => {
    const res = await api('/api/v1/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok', database: 'up' });
  });

  it('registers a tenant with a trial subscription', async () => {
    const body = await register('سنتر النور', 'owner@nour.test');
    expect(body.tenant.name).toBe('سنتر النور');
    const me = await api('/api/v1/auth/me', {}, body.accessToken);
    const meBody = (await me.json()) as any;
    expect(meBody.tenant.name).toBe('سنتر النور');
    expect(meBody.subscription.status).toBe('TRIAL');
  });

  it('creates a group and a student with an inline guardian', async () => {
    const owner = await register('سنتر تاني', 'owner@two.test');
    const groupRes = await api('/api/v1/class-groups', {
      method: 'POST',
      body: JSON.stringify({ name: 'الصف الثالث', defaultMonthlyPrice: 300, sessionDays: ['SUNDAY'] }),
    }, owner.accessToken);
    expect(groupRes.status).toBe(201);
    const group = (await groupRes.json()) as { id: string };

    const studentRes = await api('/api/v1/students', {
      method: 'POST',
      body: JSON.stringify({
        fullName: 'يوسف أحمد',
        classGroupId: group.id,
        guardian: { fullName: 'أحمد محمود', phones: [{ phoneNumber: '01011112222', isPrimary: true }] },
      }),
    }, owner.accessToken);
    expect(studentRes.status).toBe(201);

    const list = await api('/api/v1/students?search=يوسف', {}, owner.accessToken);
    const listBody = (await list.json()) as any;
    expect(listBody.total).toBe(1);
    expect(listBody.items[0].guardian.phone).toBe('01011112222');
    expect(listBody.items[0].classGroup.name).toBe('الصف الثالث');
  });

  it('isolates tenants: another tenant cannot read the student', async () => {
    const a = await register('أ', 'a@iso.test');
    const b = await register('ب', 'b@iso.test');
    const group = (await (await api('/api/v1/class-groups', {
      method: 'POST',
      body: JSON.stringify({ name: 'مجموعة أ', defaultMonthlyPrice: 100 }),
    }, a.accessToken)).json()) as { id: string };
    const student = (await (await api('/api/v1/students', {
      method: 'POST',
      body: JSON.stringify({ fullName: 'طالب أ', classGroupId: group.id, guardian: { fullName: 'ولي أمر أ' } }),
    }, a.accessToken)).json()) as { id: string };

    const forbidden = await api('/api/v1/students/' + student.id, {}, b.accessToken);
    expect(forbidden.status).toBe(404);
  });

  it('refuses new students in an archived group', async () => {
    const owner = await register('سنتر مؤرشفة', 'owner@arch.test');
    const group = (await (await api('/api/v1/class-groups', {
      method: 'POST',
      body: JSON.stringify({ name: 'مجموعة', defaultMonthlyPrice: 150 }),
    }, owner.accessToken)).json()) as { id: string };
    await api('/api/v1/class-groups/' + group.id + '/archive', { method: 'POST', body: '{}' }, owner.accessToken);

    const res = await api('/api/v1/students', {
      method: 'POST',
      body: JSON.stringify({ fullName: 'طالب', classGroupId: group.id, guardian: { fullName: 'ولي أمر' } }),
    }, owner.accessToken);
    expect(res.status).toBe(409);
  });

  it('rate limits repeated logins for the same email', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      const res = await api('/api/v1/auth/login', { method: 'POST', body: JSON.stringify({ email: 'brute@test.local', password: 'wrong' }) });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it('records a payment and reflects it in the list and summary', async () => {
    const owner = await register('سنتر المدفوعات', 'owner@pay.test');
    const group = (await (await api('/api/v1/class-groups', {
      method: 'POST',
      body: JSON.stringify({ name: 'مجموعة دفع', defaultMonthlyPrice: 350 }),
    }, owner.accessToken)).json()) as { id: string };
    const student = (await (await api('/api/v1/students', {
      method: 'POST',
      body: JSON.stringify({ fullName: 'طالب مدفوع', classGroupId: group.id, guardian: { fullName: 'ولي أمر', phones: [{ phoneNumber: '01000000001' }] } }),
    }, owner.accessToken)).json()) as { id: string };

    const before = (await (await api('/api/v1/payments/students', {}, owner.accessToken)).json()) as any;
    expect(before.items[0].paid).toBe(false);
    expect(before.items[0].dueAmount).toBe(350);

    const pay = await api('/api/v1/payments/students/' + student.id + '/pay', { method: 'POST', body: JSON.stringify({}) }, owner.accessToken);
    expect(pay.status).toBe(201);
    const payment = (await pay.json()) as { amount: number };
    expect(payment.amount).toBe(350);

    const after = (await (await api('/api/v1/payments/students?status=paid', {}, owner.accessToken)).json()) as any;
    expect(after.total).toBe(1);
    const summary = (await (await api('/api/v1/payments/summary', {}, owner.accessToken)).json()) as any;
    expect(summary.collected).toBe(350);
    expect(summary.paidStudents).toBe(1);
  });

  it('runs the attendance lifecycle: draft -> finalize -> sms -> reopen', async () => {
    const owner = await register('سنتر الحضور', 'owner@att.test');
    const group = (await (await api('/api/v1/class-groups', {
      method: 'POST',
      body: JSON.stringify({ name: 'مجموعة حضور', defaultMonthlyPrice: 200, sessionDays: ['SATURDAY'] }),
    }, owner.accessToken)).json()) as { id: string };
    const present = (await (await api('/api/v1/students', {
      method: 'POST',
      body: JSON.stringify({ fullName: 'حاضر', classGroupId: group.id, guardian: { fullName: 'ولي أمر ١', phones: [{ phoneNumber: '01000000002' }] } }),
    }, owner.accessToken)).json()) as { id: string };
    const absent = (await (await api('/api/v1/students', {
      method: 'POST',
      body: JSON.stringify({ fullName: 'غائب', classGroupId: group.id, guardian: { fullName: 'ولي أمر ٢', phones: [{ phoneNumber: '01000000003' }] } }),
    }, owner.accessToken)).json()) as { id: string };

    const sessionRes = await api('/api/v1/attendance/sessions', { method: 'POST', body: JSON.stringify({ classGroupId: group.id, date: '2026-12-26' }) }, owner.accessToken);
    expect(sessionRes.status).toBe(201);
    const session = (await sessionRes.json()) as { id: string };

    const duplicate = await api('/api/v1/attendance/sessions', { method: 'POST', body: JSON.stringify({ classGroupId: group.id, date: '2026-12-26' }) }, owner.accessToken);
    expect(duplicate.status).toBe(409);

    const save = await api('/api/v1/attendance/sessions/' + session.id + '/records', {
      method: 'PATCH',
      body: JSON.stringify({ records: [{ studentId: present.id, status: 'PRESENT' }, { studentId: absent.id, status: 'ABSENT' }] }),
    }, owner.accessToken);
    expect(save.status).toBe(200);

    const finalize = await api('/api/v1/attendance/sessions/' + session.id + '/finalize', { method: 'POST', body: JSON.stringify({}) }, owner.accessToken);
    expect(finalize.status).toBe(200);
    const finalizeBody = (await finalize.json()) as { smsQueued: number; status: string };
    expect(finalizeBody.status).toBe('FINALIZED');
    expect(finalizeBody.smsQueued).toBe(1);

    const stats = (await (await api('/api/v1/sms/stats', {}, owner.accessToken)).json()) as any;
    expect(stats.PENDING).toBe(1);

    const worker = (await (await api('/api/v1/sms/worker/run', { method: 'POST', body: '{}' }, owner.accessToken)).json()) as any;
    expect(worker.sent).toBe(1);

    const blockedEdit = await api('/api/v1/attendance/sessions/' + session.id + '/records', {
      method: 'PATCH',
      body: JSON.stringify({ records: [{ studentId: present.id, status: 'ABSENT' }] }),
    }, owner.accessToken);
    expect(blockedEdit.status).toBe(409);

    const reopen = await api('/api/v1/attendance/sessions/' + session.id + '/reopen', { method: 'POST', body: JSON.stringify({ reason: 'تصحيح' }) }, owner.accessToken);
    expect(reopen.status).toBe(200);
  });

  it('serves a dashboard summary for the tenant', async () => {
    const owner = await register('سنتر اللوحة', 'owner@dash.test');
    const body = (await (await api('/api/v1/reports/dashboard', {}, owner.accessToken)).json()) as any;
    expect(body.students).toBe(0);
    expect(body.subscription.status).toBe('TRIAL');
    expect(Array.isArray(body.recentActivity)).toBe(true);
  });

  it('records attendance by scanning a student QR token', async () => {
    const owner = await register('سنتر الكود', 'owner@qr.test');
    const groupRes = await api('/api/v1/class-groups', {
      method: 'POST',
      body: JSON.stringify({ name: 'مجموعة الكود', defaultMonthlyPrice: 250 }),
    }, owner.accessToken);
    const group = (await groupRes.json()) as { id: string };

    const studentRes = await api('/api/v1/students', {
      method: 'POST',
      body: JSON.stringify({ fullName: 'سارة كمال', classGroupId: group.id, guardian: { fullName: 'كمال', phones: [{ phoneNumber: '01000000000', isPrimary: true }] } }),
    }, owner.accessToken);
    expect(studentRes.status).toBe(201);
    const student = (await studentRes.json()) as { id: string };

    const detail = await api('/api/v1/students/' + student.id, {}, owner.accessToken);
    const detailBody = (await detail.json()) as { qrToken: string };
    expect(detailBody.qrToken).toBeTruthy();

    const scan = await api('/api/v1/attendance/scan', {
      method: 'POST',
      body: JSON.stringify({ token: detailBody.qrToken }),
    }, owner.accessToken);
    expect(scan.status).toBe(200);
    const scanBody = (await scan.json()) as any;
    expect(scanBody.student.fullName).toBe('سارة كمال');
    expect(scanBody.status).toBe('PRESENT');
    expect(scanBody.alreadyMarked).toBe(false);

    const rescan = await api('/api/v1/attendance/scan', {
      method: 'POST',
      body: JSON.stringify({ token: detailBody.qrToken }),
    }, owner.accessToken);
    const rescanBody = (await rescan.json()) as any;
    expect(rescanBody.alreadyMarked).toBe(true);

    const session = await api('/api/v1/attendance/sessions/' + scanBody.sessionId, {}, owner.accessToken);
    const sessionBody = (await session.json()) as any;
    expect(sessionBody.summary.present).toBe(1);
    expect(sessionBody.summary.total).toBe(1);

    const unknown = await api('/api/v1/attendance/scan', {
      method: 'POST',
      body: JSON.stringify({ token: 'nope' }),
    }, owner.accessToken);
    expect(unknown.status).toBe(404);
  });
});
