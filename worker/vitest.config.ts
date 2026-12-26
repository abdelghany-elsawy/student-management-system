import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

export default defineWorkersConfig({
  test: {
    poolOptions: {
      workers: {
        wrangler: { configPath: './wrangler.toml' },
        miniflare: {
          bindings: {
            JWT_SECRET: 'test-secret',
            JWT_SUPER_SECRET: 'test-super-secret',
            DEFAULT_TIMEZONE: 'Africa/Cairo',
            TRIAL_DAYS: '7',
            PRICE_PER_ACTIVE_STUDENT: '1',
            SMS_PROVIDER: 'console',
            CORS_ORIGINS: 'http://localhost:5173',
          },
        },
      },
    },
  },
});
