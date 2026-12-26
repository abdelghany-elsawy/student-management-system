import type { MiddlewareHandler } from 'hono';
import { ApiError, unauthorized } from './errors';
import { verifyJwt } from './jwt';
import type { Auth, Env, TokenPayload, Variables } from './types';

export const authGuard: MiddlewareHandler<{ Bindings: Env; Variables: Variables }> = async (c, next) => {
  const header = c.req.header('Authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) throw unauthorized('التوكن مطلوب');

  let claims = await verifyJwt<TokenPayload>(token, c.env.JWT_SECRET);
  if (!claims) claims = await verifyJwt<TokenPayload>(token, c.env.JWT_SUPER_SECRET);
  if (!claims) throw unauthorized('التوكن غير صالح أو منتهي');

  const auth: Auth =
    claims.kind === 'super'
      ? { kind: 'super', id: claims.sub, email: claims.email }
      : { kind: 'user', id: claims.sub, tenantId: claims.tenant ?? '', email: claims.email, fullName: null };
  if (auth.kind === 'user' && !auth.tenantId) throw unauthorized('التوكن غير صالح');
  c.set('auth', auth);
  return next();
};

export function requireUser(auth: Auth): Extract<Auth, { kind: 'user' }> {
  if (auth.kind !== 'user') throw new ApiError(403, 'هذا المسار مخصص لحسابات المدرسين', 'TENANT_ONLY');
  return auth;
}

export function requireSuper(auth: Auth): Extract<Auth, { kind: 'super' }> {
  if (auth.kind !== 'super') throw new ApiError(403, 'هذا المسار مخصص لإدارة المنصة', 'SUPER_ONLY');
  return auth;
}
