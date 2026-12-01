import http from 'node:http';
import { afterAll, vi } from 'vitest';
import { prisma } from '../src/lib/db.js';

/*
 * supertest normally starts and stops a new HTTP server for every request. With thousands of requests on
 * macOS, about 1 in a few thousand then never got an answer or got "socket hang up" (the old flaky tests,
 * and a hung request kept DB locks so later files failed too). Each app now gets ONE server per test file,
 * reused for all its requests, and connections are not kept alive.
 */
http.globalAgent = new http.Agent({ keepAlive: false });
const servers: http.Server[] = [];
vi.mock('supertest', async (importOriginal) => {
  const real = (await importOriginal()) as { default: (app: unknown) => unknown };
  const byApp = new WeakMap<object, http.Server>();
  const request = (app: unknown) => {
    if (typeof app !== 'function') return real.default(app);
    let server = byApp.get(app);
    if (!server) {
      server = http.createServer(app as http.RequestListener).listen(0);
      byApp.set(app, server);
      servers.push(server);
    }
    return real.default(server);
  };
  return { ...real, default: request };
});

afterAll(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((done) => s.close(() => done()))));
  // Every test file gets its own Prisma client in the single fork; close it so connections do not pile up.
  await (prisma as { $disconnect?: () => Promise<void> }).$disconnect?.(); // api.test mocks the client
});
