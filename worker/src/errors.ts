import type { Context } from 'hono';

export class ApiError extends Error {
  status: number;
  code?: string;
  extra?: Record<string, unknown>;

  constructor(status: number, message: string, code?: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const notFound = (message = 'السجل غير موجود') => new ApiError(404, message, 'NOT_FOUND');
export const badRequest = (message: string, code?: string, extra?: Record<string, unknown>) =>
  new ApiError(400, message, code, extra);
export const conflict = (message: string, code?: string, extra?: Record<string, unknown>) =>
  new ApiError(409, message, code, extra);
export const forbidden = (message: string, code?: string, extra?: Record<string, unknown>) =>
  new ApiError(403, message, code, extra);
export const unauthorized = (message = 'بيانات الدخول غير صحيحة') => new ApiError(401, message, 'UNAUTHORIZED');

export function errorHandler(error: Error, c: Context): Response {
  if (error instanceof ApiError) {
    return c.json({ statusCode: error.status, message: error.message, code: error.code, ...(error.extra ?? {}) }, error.status as 400);
  }
  const message = error instanceof Error ? error.message : 'خطأ غير متوقع';
  const unique = /UNIQUE constraint failed/i.test(message);
  return c.json(
    { statusCode: unique ? 409 : 500, message: unique ? 'هذا السجل موجود بالفعل' : message, code: unique ? 'CONFLICT' : 'INTERNAL' },
    unique ? 409 : 500,
  );
}
