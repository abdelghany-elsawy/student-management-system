import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { errorHandler } from './errors';
import { authRoutes } from './routes/auth';
import { groupRoutes } from './routes/groups';
import { studentRoutes } from './routes/students';
import { paymentRoutes } from './routes/payments';
import { attendanceRoutes } from './routes/attendance';
import { smsRoutes } from './routes/sms';
import { reportRoutes } from './routes/reports';
import { adminRoutes } from './routes/admin';
import { assessmentRoutes, billingRoutes, settingsRoutes, studentExtraRoutes } from './routes/extras';
import type { Env, Variables } from './types';

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

app.use('*', async (c, next) => {
  const origins = (c.env.CORS_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean);
  const handler = cors({
    origin: origins.length ? origins : ['http://localhost:5173'],
    allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
    maxAge: 86400,
  });
  return handler(c, next);
});

app.get('/api/v1/health', async (c) => {
  const row = await c.env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();
  return c.json({ status: 'ok', database: row?.ok === 1 ? 'up' : 'down' });
});

app.route('/api/v1/auth', authRoutes);
app.route('/api/v1/class-groups', groupRoutes);
app.route('/api/v1/students', studentRoutes);
app.route('/api/v1/payments', paymentRoutes);
app.route('/api/v1/attendance', attendanceRoutes);
app.route('/api/v1/sms', smsRoutes);
app.route('/api/v1/reports', reportRoutes);
app.route('/api/v1/admin', adminRoutes);
app.route('/api/v1/settings', settingsRoutes);
app.route('/api/v1/billing', billingRoutes);
app.route('/api/v1/assessment-categories', assessmentRoutes);
app.route('/api/v1/assessments', assessmentRoutes);
app.route('/api/v1/students', studentExtraRoutes);

app.notFound((c) => c.json({ statusCode: 404, message: 'المسار غير موجود', code: 'ROUTE_NOT_FOUND' }, 404));
app.onError(errorHandler);

export default app;
