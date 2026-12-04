/**
 * Step 5i phase E: per-user access control. Every route has an access check (coverage test, discovered from
 * the app); role defaults + ALLOW − DENY overrides take effect on the next request; org-type, last-admin and
 * self-lockout guardrails; role default edits; customer PII masking.
 */
import Router from 'router';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/lib/db.js';
import { createDealer, HONDA_OEM_ID, resetDb, seedPricing, userWithCookie } from './helpers.js';

/* ---------- record routes, their own handlers and every mount's middlewares (before the app loads) ---------- */
type AnyRouter = { stack?: unknown[] };
type Handler = ((...a: unknown[]) => unknown) & { [k: symbol]: unknown };
const routes: { owner: AnyRouter; path: string; route: { methods: Record<string, boolean>; stack: { handle: Handler }[] } }[] = [];
const uses: { parent: AnyRouter; path: string; fn: Handler }[] = [];
const proto = (Router as unknown as { prototype: Record<string, (...a: unknown[]) => unknown> }).prototype;
const origRoute = proto.route!;
const origUse = proto.use!;
proto.route = function (this: AnyRouter, path: unknown) {
  const route = origRoute.call(this, path) as (typeof routes)[number]['route'];
  if (typeof path === 'string') routes.push({ owner: this, path, route });
  return route;
};
proto.use = function (this: AnyRouter, ...args: unknown[]) {
  const path = typeof args[0] === 'string' ? args[0] : '/';
  for (const fn of args.flat(Infinity)) if (typeof fn === 'function') uses.push({ parent: this, path, fn: fn as Handler });
  return origUse.apply(this, args);
};
const { createApp } = await import('../src/app.js');
const { ACCESS_CHECK } = await import('../src/auth/middleware.js');
const app = createApp();
const root = (app as unknown as { router: AnyRouter }).router;

/** Every route with its full path and all access-check markers on the way to it. */
function routesWithChecks() {
  const isRouter = (f: Handler) => Array.isArray((f as unknown as AnyRouter).stack);
  const chains = (r: AnyRouter, seen = new Set<AnyRouter>()): { prefix: string; marks: string[][] }[] => {
    const own = uses.filter((u) => u.parent === r && u.path === '/' && !isRouter(u.fn)).map((u) => u.fn[ACCESS_CHECK] as string[] | undefined).filter(Boolean) as string[][];
    if (r === root) return [{ prefix: '', marks: own }];
    if (seen.has(r)) return [];
    seen.add(r);
    return uses
      .filter((u) => (u.fn as unknown as AnyRouter) === r)
      .flatMap((m) => {
        const mountMarks = uses.filter((u) => u.parent === m.parent && u.path === m.path && !isRouter(u.fn)).map((u) => u.fn[ACCESS_CHECK] as string[] | undefined).filter(Boolean) as string[][];
        return chains(m.parent, seen).map((c) => ({ prefix: (c.prefix + (m.path === '/' ? '' : m.path)).replace(/\/+$/, ''), marks: [...c.marks, ...mountMarks, ...own] }));
      });
  };
  const out: { method: string; path: string; marks: string[][] }[] = [];
  for (const r of routes) {
    const routeMarks = r.route.stack.map((l) => l.handle[ACCESS_CHECK] as string[] | undefined).filter(Boolean) as string[][];
    for (const c of chains(r.owner)) for (const method of Object.keys(r.route.methods)) out.push({ method: method.toUpperCase(), path: (c.prefix + (r.path === '/' ? '' : r.path)) || '/', marks: [...c.marks, ...routeMarks] });
  }
  return out;
}
/** No session at all: login, webhooks (signature), the mobile app (app key), health. */
const PUBLIC = [/^\/api\/v1\/auth\/(login|config|logout|me|link|set-password|forgot-password|reset-password)$/, /^\/api\/v1\/webhooks\//, /^\/api\/v1\/mobile\//, /^\/api\/v1\/health$/, /^\/api\/partner\//];

describe('route coverage', () => {
  it('every route has an access check; every write checks a permission that is more than "view"', () => {
    const all = routesWithChecks();
    expect(all.length).toBeGreaterThan(100);
    const missing = all.filter((r) => !PUBLIC.some((re) => re.test(r.path)) && r.marks.length === 0).map((r) => `${r.method} ${r.path}`);
    expect(missing, missing.join('\n')).toEqual([]);
    const weakWrites = all
      // A user's own choices need no permission: the OEM switcher and the theme preference (Step 7c).
      .filter((r) => r.method !== 'GET' && !PUBLIC.some((re) => re.test(r.path)) && r.path !== '/api/v1/me/oem' && r.path !== '/api/v1/auth/me/preferences')
      .filter((r) => !r.marks.some((m) => m.some((k) => k !== '*' && !k.endsWith('.view'))))
      .map((r) => `${r.method} ${r.path}`);
    expect(weakWrites, weakWrites.join('\n')).toEqual([]);
  });
});

/* ---------- behaviour ---------- */
const U: Record<string, { id: string; cookie: string }> = {};
const me = async (who: string) => (await request(app).get('/api/v1/auth/me').set('Cookie', U[who]!.cookie)).body.permissions as string[];
// Step 5j: access changes take no reason.
const setOverride = (who: string, target: string, key: string, effect: 'ALLOW' | 'DENY' | null) =>
  request(app).put(`/api/v1/users/${U[target]!.id}/permissions/${key}`).set('Cookie', U[who]!.cookie).send({ effect });
let bookingRef = '';

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  U.ADMIN = await userWithCookie('ADMIN');
  U.ADMIN2 = await userWithCookie('ADMIN', 'admin2@test.local');
  for (const r of ['MANAGER', 'OPERATIONS', 'ACCOUNTANT'] as const) U[r] = await userWithCookie(r);
  const dealer = await createDealer({ name: 'Perm Motors', emails: ['acc@perm.example'], state: 'Maharashtra', gstin: '27AABCP9999F1ZQ' }, 'PM-1');
  const du = await prisma.user.create({ data: { email: 'dealer.perm@test.local', name: 'Dealer', role: 'DEALER_USER', orgType: 'DEALER', oemId: HONDA_OEM_ID, dealerId: dealer.id } });
  U.DEALER = { id: du.id, cookie: '' };
  const b = await request(app).post('/api/v1/bookings').set('Cookie', U.OPERATIONS!.cookie).send({ bookingId: 'PERM-1', oemId: HONDA_OEM_ID, dealerId: dealer.id, chargerSku: 'JOLT-LITE', phone: '9820012345', email: 'neha@example.com', address: '1 Road' });
  expect(b.status).toBe(201);
  bookingRef = b.body.publicId;
});

describe('effective permissions', () => {
  it('/auth/me returns the role defaults (Accountant: no bookings)', async () => {
    const p = await me('ACCOUNTANT');
    expect(p).toEqual(expect.arrayContaining(['dashboard.view', 'invoices.view', 'reports.export']));
    expect(p).not.toContain('bookings.view');
    expect((await request(app).get('/api/v1/bookings').set('Cookie', U.ACCOUNTANT!.cookie)).status).toBe(403);
  });

  it('an ALLOW override grants a screen on the next request; a DENY blocks it; removal restores the role default', async () => {
    expect((await setOverride('ADMIN', 'ACCOUNTANT', 'bookings.view', 'ALLOW')).status).toBe(200);
    expect(await me('ACCOUNTANT')).toContain('bookings.view');
    expect((await request(app).get('/api/v1/bookings').set('Cookie', U.ACCOUNTANT!.cookie)).status).toBe(200);

    expect((await setOverride('ADMIN', 'ACCOUNTANT', 'invoices.view', 'DENY')).status).toBe(200);
    expect((await request(app).get('/api/v1/invoices').set('Cookie', U.ACCOUNTANT!.cookie)).status).toBe(403);
    expect(await me('ACCOUNTANT')).not.toContain('invoices.view');
    await setOverride('ADMIN', 'ACCOUNTANT', 'invoices.view', null);
    expect((await request(app).get('/api/v1/invoices').set('Cookie', U.ACCOUNTANT!.cookie)).status).toBe(200);

    const access = await request(app).get(`/api/v1/users/${U.ACCOUNTANT!.id}/access`).set('Cookie', U.ADMIN!.cookie);
    const row = (k: string) => access.body.permissions.find((p: { key: string }) => p.key === k);
    expect(row('bookings.view')).toMatchObject({ source: 'ALLOWED_BY_OVERRIDE', effective: true, override: { effect: 'ALLOW' } });
    expect(row('bookings.view').override).not.toHaveProperty('reason');
    expect(row('invoices.view')).toMatchObject({ source: 'FROM_ROLE', effective: true, override: null });
    expect(row('audit.view')).toMatchObject({ source: 'NONE', effective: false });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'PERMISSION_OVERRIDE_SET', entityId: U.ACCOUNTANT!.id, after: { path: ['key'], equals: 'bookings.view' } } });
    expect(audit).toMatchObject({ actorId: U.ADMIN!.id, before: { key: 'bookings.view', override: null, effective: false } });
    expect(audit.after).toEqual({ key: 'bookings.view', override: 'ALLOW', effective: true });
    expect(await prisma.auditLog.count({ where: { action: 'PERMISSION_OVERRIDE_REMOVED', entityId: U.ACCOUNTANT!.id } })).toBe(1);
    // An old client that still sends a reason is accepted; the reason is ignored.
    expect((await request(app).put(`/api/v1/users/${U.ACCOUNTANT!.id}/permissions/audit.view`).set('Cookie', U.ADMIN!.cookie).send({ effect: 'ALLOW', reason: 'Old client' })).status).toBe(200);
    expect((await prisma.userPermissionOverride.findFirstOrThrow({ where: { userId: U.ACCOUNTANT!.id, permissionKey: 'audit.view' } })).reason).toBeNull();
    // Reset to role defaults: no body needed, still audited.
    await request(app).post(`/api/v1/users/${U.ACCOUNTANT!.id}/permissions/reset`).set('Cookie', U.ADMIN!.cookie).expect(200);
    expect(await me('ACCOUNTANT')).not.toContain('bookings.view');
    const reset = await prisma.auditLog.findFirstOrThrow({ where: { action: 'PERMISSIONS_RESET', entityId: U.ACCOUNTANT!.id } });
    expect(reset.after).toEqual({ overrides: [] });
    expect((reset.before as { overrides: unknown[] }).overrides).toHaveLength(2);
  });

  it('only users with settings.users manage access', async () => {
    expect((await setOverride('MANAGER', 'ACCOUNTANT', 'bookings.view', 'ALLOW')).status).toBe(403);
  });
});

describe('guardrails', () => {
  it('a permission is given only to the org types allowed for it', async () => {
    const r = await setOverride('ADMIN', 'DEALER', 'refunds.approve', 'ALLOW');
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('NOT_ALLOWED_FOR_ORG');
    const role = await request(app).put('/api/v1/users/roles/DEALER_USER/permissions').set('Cookie', U.ADMIN!.cookie).send({ keys: ['dashboard.view', 'refunds.approve'], confirm: true });
    expect(role.body.error.code).toBe('NOT_ALLOWED_FOR_ORG');
  });

  it('an Admin cannot remove their own settings.users, and the last one always stays', async () => {
    const self = await setOverride('ADMIN', 'ADMIN', 'settings.users', 'DENY');
    expect(self.body.error.code).toBe('SELF_LOCKOUT');
    // Admin 2 takes it from Admin 1: allowed (Admin 2 still has it) and effective at once.
    expect((await setOverride('ADMIN2', 'ADMIN', 'settings.users', 'DENY')).status).toBe(200);
    expect((await request(app).get('/api/v1/users').set('Cookie', U.ADMIN!.cookie)).status).toBe(403);
    // Now Admin 2 is the last one: removing settings.users from the ADMIN role would lock everyone out.
    const keys = (await request(app).get('/api/v1/users/roles/permissions').set('Cookie', U.ADMIN2!.cookie)).body.roles.find((r: { role: string }) => r.role === 'ADMIN').keys.filter((k: string) => k !== 'settings.users');
    const last = await request(app).put('/api/v1/users/roles/ADMIN/permissions').set('Cookie', U.ADMIN2!.cookie).send({ keys, confirm: true });
    expect(['LAST_ADMIN', 'SELF_LOCKOUT']).toContain(last.body.error.code);
    expect((await request(app).patch(`/api/v1/users/${U.ADMIN2!.id}`).set('Cookie', U.ADMIN2!.cookie).send({ active: false })).status).toBe(422);
    await setOverride('ADMIN2', 'ADMIN', 'settings.users', null);
    expect((await request(app).get('/api/v1/users').set('Cookie', U.ADMIN!.cookie)).status).toBe(200);
  });
});

describe('role defaults', () => {
  it('preview shows the users affected; confirm applies to every user of the role at once', async () => {
    const roles = await request(app).get('/api/v1/users/roles/permissions').set('Cookie', U.ADMIN!.cookie);
    const acc = roles.body.roles.find((r: { role: string }) => r.role === 'ACCOUNTANT');
    expect(acc.users).toBe(1);
    const keys = acc.keys.filter((k: string) => k !== 'reports.export');
    const preview = await request(app).put('/api/v1/users/roles/ACCOUNTANT/permissions').set('Cookie', U.ADMIN!.cookie).send({ keys });
    expect(preview.body).toMatchObject({ preview: true, affectedUsers: 1, removed: ['reports.export'], added: [] });
    expect(await me('ACCOUNTANT')).toContain('reports.export'); // nothing changed yet
    await request(app).put('/api/v1/users/roles/ACCOUNTANT/permissions').set('Cookie', U.ADMIN!.cookie).send({ keys, confirm: true }).expect(200);
    expect((await request(app).get('/api/v1/reports/collections/export.csv').set('Cookie', U.ACCOUNTANT!.cookie)).status).toBe(403);
    const roleAudit = await prisma.auditLog.findMany({ where: { action: 'ROLE_PERMISSIONS_UPDATED', entityId: 'ACCOUNTANT' } });
    expect(roleAudit).toHaveLength(1);
    expect(roleAudit[0]!.after).toEqual({ keys: [...keys].sort(), added: [], removed: ['reports.export'], affectedUsers: 1 });
  });
});

describe('customer PII', () => {
  it('without customer_pii.view phone, email and address are masked, and edits never write masked values back', async () => {
    const full = await request(app).get(`/api/v1/bookings/${bookingRef}`).set('Cookie', U.OPERATIONS!.cookie);
    expect(full.body.booking).toMatchObject({ phone: '9820012345', email: 'neha@example.com', address: '1 Road' });
    await setOverride('ADMIN', 'OPERATIONS', 'customer_pii.view', 'DENY');
    const masked = await request(app).get(`/api/v1/bookings/${bookingRef}`).set('Cookie', U.OPERATIONS!.cookie);
    expect(masked.body.booking).toMatchObject({ phone: '••••••••45', email: 'n•••@example.com', address: '••• hidden •••', piiHidden: true });
    const list = await request(app).get('/api/v1/bookings').set('Cookie', U.OPERATIONS!.cookie);
    expect(list.body.items[0].phone).toBe('••••••••45');
    await request(app).patch(`/api/v1/bookings/${bookingRef}`).set('Cookie', U.OPERATIONS!.cookie).send({ phone: '••••••••45', carModel: 'Honda Elevate EV' }).expect(200);
    const stored = await prisma.booking.findFirstOrThrow({ where: { oemBookingId: 'PERM-1' } });
    expect(stored).toMatchObject({ phone: '9820012345', carModel: 'Honda Elevate EV' });
  });
});
