// Runs a command with DATABASE_URL set to the owner connection (MIGRATION_DATABASE_URL).
// Migrations and the seed need owner rights; the app itself connects as bb_app.
import { spawnSync } from 'node:child_process';

const owner = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
const [cmd, ...args] = process.argv.slice(2);
const r = spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, DATABASE_URL: owner } });
process.exit(r.status ?? 1);
