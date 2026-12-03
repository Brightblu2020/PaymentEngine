import { defineConfig } from 'vitest/config';

// Tests that touch Postgres use a separate database. Never the dev database.
const testDbUrl = process.env.TEST_DATABASE_URL ?? 'postgresql://bb:bb_local_dev@localhost:5433/bb_payment_engine_test?schema=public';
if (!/\/[^/?]+_test(\?|$)/.test(testDbUrl)) {
  throw new Error('TEST_DATABASE_URL must point to a database whose name ends with _test');
}

export default defineConfig({
  test: {
    environment: 'node',
    // All files share one Postgres test DB and each starts with resetDb(), so they must never overlap:
    // one file at a time, in a single forked process.
    fileParallelism: false,
    pool: 'forks',
    setupFiles: ['./test/setup.ts'],
    poolOptions: { forks: { singleFork: true } },
    env: {
      NODE_ENV: 'test',
      JWT_SECRET: 'test-secret-test-secret-test-secret',
      AUTH_MODE: 'test',
      CORS_ORIGIN: 'http://localhost:5173',
      DATABASE_URL: testDbUrl,
      RAZORPAY_MODE: 'mock',
      // Tests never talk to a real Zoho org, whatever .env says (it may point at a Zoho test org).
      ZOHO_MODE: 'mock',
      RAZORPAY_WEBHOOK_SECRET: 'test_webhook_secret',
      EMAIL_TRANSPORT: 'json',
      ACCOUNTS_FROM: 'BrightBlu Accounts <accounts.receivable@brightblu.test>',
      JOBS_ENABLED: 'false',
      STORAGE_ROOT: './.test-storage',
      MOBILE_APP_KEY: 'test-mobile-app-key-0123456789abcdef0123',
    },
  },
});
