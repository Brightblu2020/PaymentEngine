// npm run db:reset -w apps/api : DROPS the dev database schema, runs every migration, sets the app role
// and seeds two OEMs from scratch (charger SKUs are re-imported from prisma/seed-data).
// Test phase only: refuses in production and on *_test databases (those use db:test:prepare).
import { spawnSync } from 'node:child_process';

const url = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL || '';
if (process.env.NODE_ENV === 'production') {
  console.error('db:reset is disabled in production.');
  process.exit(1);
}
if (/\/[^/?]+_test(\?|$)/.test(url)) {
  console.error('This is a test database: use npm run db:test:prepare instead.');
  process.exit(1);
}
const env = { ...process.env, DATABASE_URL: url };
const run = (cmd, args) => {
  console.log(`\n> ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', env, shell: process.platform === 'win32' });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
run('npx', ['prisma', 'migrate', 'reset', '--force', '--skip-seed']);
if (process.env.APP_DB_PASSWORD) run('node', ['scripts/set-app-role-password.mjs']);
run('npx', ['tsx', 'prisma/seed.ts']);
console.log('\nDatabase reset and seeded. Restart the API so the running worker and caches start clean.');
