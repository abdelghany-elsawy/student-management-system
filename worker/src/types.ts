export interface Env {
  DB: D1Database;
  JWT_SECRET: string;
  JWT_SUPER_SECRET: string;
  DEFAULT_TIMEZONE?: string;
  TRIAL_DAYS?: string;
  PRICE_PER_ACTIVE_STUDENT?: string;
  SMS_PROVIDER?: string;
  SMS_HTTP_URL?: string;
  SMS_HTTP_TOKEN?: string;
  SMS_HTTP_SENDER?: string;
  CORS_ORIGINS?: string;
}

export interface AuthUser {
  kind: 'user';
  id: string;
  tenantId: string;
  email: string;
  fullName: string | null;
}

export interface AuthSuper {
  kind: 'super';
  id: string;
  email: string;
}

export type Auth = AuthUser | AuthSuper;

export type Variables = { auth: Auth };

export interface TokenPayload {
  sub: string;
  tenant?: string;
  kind: 'user' | 'super';
  email: string;
  exp: number;
}
