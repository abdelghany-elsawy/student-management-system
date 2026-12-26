import { nowMs } from './ids';
import type { Env } from './types';

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * Fixed-window limiter stored in D1 so it works across every Worker instance.
 * Cheap enough for the login/register paths it guards; a KV namespace is the
 * upgrade path if the write volume grows.
 */
export async function hitRateLimit(env: Env, key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
  const now = nowMs();
  const row = await env.DB.prepare('SELECT count, reset_at FROM rate_limits WHERE key = ?').bind(key).first<{ count: number; reset_at: number }>();

  if (!row || row.reset_at <= now) {
    await env.DB.prepare('INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = 1, reset_at = excluded.reset_at')
      .bind(key, now + windowMs)
      .run();
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (row.count >= limit) {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((row.reset_at - now) / 1000)) };
  }

  await env.DB.prepare('UPDATE rate_limits SET count = count + 1 WHERE key = ?').bind(key).run();
  return { allowed: true, retryAfterSeconds: 0 };
}
