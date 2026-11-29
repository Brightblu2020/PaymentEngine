// Applies migrations to the test database (creates it if missing). Refuses any DB not named *_test.
import { execSync } from 'node:child_process';

const url = process.env.TEST_DATABASE_URL ?? 'postgresql://bb:bb_local_dev@localhost:5433/bb_payment_engine_test?schema=public';
if (!/\/[^/?]+_test(\?|$)/.test(url)) {
  console.error('TEST_DATABASE_URL must point to a database whose name ends with _test');
  process.exit(1);
}
execSync('npx prisma migrate deploy', { stdio: 'inherit', env: { ...process.env, DATABASE_URL: url } });
