import bcrypt from 'bcryptjs';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory stand-in for Prisma so tests run without a database.
const db = vi.hoisted(() => ({
  users: [] as Array<{ id: string; email: string; name: string; role: string; passwordHash: string; active: boolean; orgType: string; oemId: string | null; status?: string; sessionVersion?: number; isService?: boolean; failedLoginCount?: number }>,
  audit: [] as unknown[],
}));

vi.mock('../src/lib/db.js', async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks');
  const agg = { _count: 0, _sum: { amountPaise: null } };
  return {
    scopeStore: new AsyncLocalStorage(),
    unscoped: <T>(fn: () => Promise<T>) => fn(),
    prisma: {
      $queryRaw: vi.fn(async () => []),
      user: {
        findUnique: vi.fn(async ({ where }: { where: { id?: string; email?: string } }) =>
          db.users.find((u) => (where.id ? u.id === where.id : u.email === where.email)) ?? null,
        ),
        update: vi.fn(async () => ({})),
        findMany: vi.fn(async () => []),
      },
      auditLog: {
        create: vi.fn(async ({ data }: { data: unknown }) => {
          db.audit.push(data);
          return data;
        }),
        findMany: vi.fn(async () => []),
        count: vi.fn(async () => 0),
      },
      paymentRequest: {
        aggregate: vi.fn(async () => agg),
        findMany: vi.fn(async () => []),
        count: vi.fn(async () => 0),
      },
      bookingStage: { groupBy: vi.fn(async () => []) },
      userOemAccess: { findMany: vi.fn(async () => []) },
      paymentBatch: { findMany: vi.fn(async () => []) },
      // Step 5i: role defaults straight from the code, no overrides.
      rolePermission: { findMany: vi.fn(async ({ where }: { where: { role: string } }) => ((await import('../src/services/permissions.js')).ROLE_DEFAULTS as Record<string, string[]>)[where.role]!.map((permissionKey) => ({ permissionKey }))) },
      userPermissionOverride: { findMany: vi.fn(async () => []) },
      refund: { aggregate: vi.fn(async () => ({ _count: 0, _sum: { amountPaise: null } })) },
    },
  };
});

const { createApp } = await import('../src/app.js');
const app = createApp();
const PASSWORD = 'correct-horse-battery';

async function loginAs(email: string) {
  const res = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD });
  expect(res.status).toBe(200);
  return res.headers['set-cookie'] as unknown as string[];
}

beforeEach(async () => {
  const hash = await bcrypt.hash(PASSWORD, 4);
  db.audit.length = 0;
  db.users = [
    { id: '00000000-0000-0000-0000-000000000001', email: 'admin@brightblu.com', name: 'Admin', role: 'ADMIN', passwordHash: hash, active: true, orgType: 'BRIGHTBLU', oemId: null, status: 'ACTIVE', sessionVersion: 1, isService: false, failedLoginCount: 0 },
    { id: '00000000-0000-0000-0000-000000000004', email: 'accountant@brightblu.com', name: 'Accountant', role: 'ACCOUNTANT', passwordHash: hash, active: true, orgType: 'BRIGHTBLU', oemId: null, status: 'ACTIVE', sessionVersion: 1, isService: false, failedLoginCount: 0 },
    { id: '00000000-0000-0000-0000-000000000009', email: 'inactive@brightblu.com', name: 'Inactive', role: 'OPERATIONS', passwordHash: hash, active: false, orgType: 'BRIGHTBLU', oemId: null },
  ];
});

describe('auth', () => {
  it('logs in with valid credentials, sets an httpOnly cookie and writes an audit row', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({ email: 'Admin@BrightBlu.com', password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ email: 'admin@brightblu.com', role: 'ADMIN' });
    expect(res.body.user.passwordHash).toBeUndefined();
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/bb_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Max-Age=28800/);
    expect(db.audit).toContainEqual(expect.objectContaining({ action: 'LOGIN' }));

    const me = await request(app).get('/api/v1/auth/me').set('Cookie', res.headers['set-cookie']);
    expect(me.status).toBe(200);
    expect(me.body.user.role).toBe('ADMIN');
  });

  it('rejects a wrong password', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({ email: 'admin@brightblu.com', password: 'nope' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('rejects an inactive user', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({ email: 'inactive@brightblu.com', password: PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('USER_INACTIVE');
  });

  it('rejects an invalid body with a validation error', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({ email: 'not-an-email' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('returns 401 from /me without a session', async () => {
    const res = await request(app).get('/api/v1/auth/me');
    expect(res.status).toBe(401);
  });
});

describe('requireRole', () => {
  it('blocks the Accountant from the audit log', async () => {
    const cookie = await loginAs('accountant@brightblu.com');
    const res = await request(app).get('/api/v1/audit-logs').set('Cookie', cookie);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('allows the Admin into the audit log', async () => {
    const cookie = await loginAs('admin@brightblu.com');
    const res = await request(app).get('/api/v1/audit-logs').set('Cookie', cookie);
    expect(res.status).toBe(200);
  });
});

describe('GET /api/v1/dashboard', () => {
  it('requires a session', async () => {
    const res = await request(app).get('/api/v1/dashboard');
    expect(res.status).toBe(401);
  });

  it('returns the expected shape', async () => {
    const cookie = await loginAs('accountant@brightblu.com');
    const res = await request(app).get('/api/v1/dashboard').set('Cookie', cookie);
    expect(res.status).toBe(200);
    const metric = { count: expect.any(Number), amountPaise: expect.any(Number) };
    const period = { requestsSent: { count: 0 }, paymentsReceived: metric, collected: { amountPaise: 0 }, refunds: metric, newBookings: { count: 0 } };
    expect(res.body).toMatchObject({
      generatedAt: expect.any(String),
      today: period,
      thisMonth: period,
      now: { pending: metric, pendingOver7Days: metric, openMismatches: { count: 0 }, refundsAwaitingApproval: metric, bulkExcessNotRefunded: metric },
      pipeline: expect.objectContaining({ kitLocked: expect.any(Number), overdue: expect.any(Number) }),
      followUpsDue: [],
      pendingFollowUps: expect.any(Array),
      recentPayments: expect.any(Array),
    });
  });
});
