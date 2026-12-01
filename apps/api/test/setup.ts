import { afterAll } from 'vitest';
import { prisma } from '../src/lib/db.js';

// Every test file gets its own module graph (and Prisma client) in the single fork. Close the client
// when the file is done, so idle connections do not pile up across files and exhaust Postgres.
afterAll(async () => {
  await (prisma as { $disconnect?: () => Promise<void> }).$disconnect?.(); // api.test mocks the client
});
