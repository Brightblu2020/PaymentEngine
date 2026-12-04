/**
 * Step 5h guard: EVERY GET route of the staff API is called by users limited to Hyundai (an OEM_USER and an
 * Admin with OEM access = Hyundai only), with Honda's IDs in the URL. No response may contain Honda data.
 * Routes are discovered from the app itself, so a new route that skips the OEM scope makes this test fail.
 */
import Router from 'router';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import type { Role } from '@prisma/client';
import { prisma } from '../src/lib/db.js';
import { signWebhook } from '../src/services/razorpay/index.js';
import { createDealer, EXAMPLE_SKU_ID, HONDA_OEM_ID, resetDb, seedPricing, userWithCookie, ZOHO_ITEMS } from './helpers.js';

/* ---------- record every route as the app builds it (before the app modules load) ---------- */
type AnyRouter = { stack?: unknown[] };
type RouteRec = { owner: AnyRouter; path: string; route: { methods: Record<string, boolean> } };
const routes: RouteRec[] = [];
const mounts: { parent: AnyRouter; path: string; child: AnyRouter }[] = [];
const proto = (Router as unknown as { prototype: Record<string, (...a: unknown[]) => unknown> }).prototype;
const origRoute = proto.route!;
const origUse = proto.use!;
proto.route = function (this: AnyRouter, path: unknown) {
  const route = origRoute.call(this, path) as RouteRec['route'];
  if (typeof path === 'string') routes.push({ owner: this, path, route });
  return route;
};
proto.use = function (this: AnyRouter, ...args: unknown[]) {
  const path = typeof args[0] === 'string' ? args[0] : '/';
  for (const fn of args.flat(Infinity)) if (typeof fn === 'function' && Array.isArray((fn as AnyRouter).stack)) mounts.push({ parent: this, path, child: fn as AnyRouter });
  return origUse.apply(this, args);
};
const { createApp } = await import('../src/app.js');
const { registerAllJobHandlers } = await import('../src/services/jobHandlers.js');
const { runDueJobs } = await import('../src/services/jobs.js');
const app = createApp();
registerAllJobHandlers();
// One server for the whole file (supertest would otherwise start and stop a server per request).
const server = app.listen(0);
afterAll(() => new Promise<void>((done) => server.close(() => done())));

/** Full paths of one method: each route's path prefixed by the mount paths up to the app's root router. */
function getPaths(root: AnyRouter, method = 'get'): string[] {
  const prefixes = (r: AnyRouter, seen = new Set<AnyRouter>()): string[] => {
    if (r === root) return [''];
    if (seen.has(r)) return [];
    seen.add(r);
    return mounts.filter((m) => m.child === r).flatMap((m) => prefixes(m.parent, seen).map((p) => (p + (m.path === '/' ? '' : m.path)).replace(/\/+$/, '')));
  };
  const out = new Set<string>();
  for (const r of routes) {
    if (!r.route.methods[method]) continue;
    for (const p of prefixes(r.owner)) out.add((p + (r.path === '/' ? '' : r.path)) || '/');
  }
  return [...out].sort();
}

/* ---------- data: Honda (the "other" OEM) has marked data; Hyundai is the user's OEM ---------- */
const MARK = 'ZZHONDASECRET';
const H: Record<string, string> = {};
let hy = '';
const cookie = (id: string, role: Role) => `bb_session=${jwt.sign({ role }, process.env.JWT_SECRET!, { subject: id, expiresIn: 600 })}`;
const webhook = (body: object) => {
  const raw = JSON.stringify(body);
  return request(server).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', signWebhook(raw, 'test_webhook_secret')).set('X-Razorpay-Event-Id', `evt_${Math.random().toString(36).slice(2)}`).send(raw);
};
/** Users under test; `extra` = markers of data in the user's own OEM that they still must not see (another dealer). */
const users: { label: string; cookie: string; extra?: string[] }[] = [];

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  const ops = await userWithCookie('OPERATIONS');
  const admin = await userWithCookie('ADMIN');
  hy = (await prisma.oem.create({ data: { name: 'Hyundai', code: 'HYUNDAI', invoiceClientCode: 'HY', status: 'ACTIVE' } })).id;
  await prisma.oemPricing.create({ data: { oemId: hy, surveyAmountPaise: 236000n, kitAmountPaise: 6490000n, ...ZOHO_ITEMS } });
  await prisma.oemChargerSku.create({ data: { oemId: hy, chargerSkuId: EXAMPLE_SKU_ID } });

  // Honda: dealer, booking, paid survey with invoice, a pending refund request, a follow-up.
  const hd = await createDealer({ name: `${MARK} Motors`, emails: ['acc@secret.example'], state: 'Maharashtra', gstin: '27AABCS9999F1ZN', city: `${MARK} City` }, `${MARK}-D1`);
  H.dealerId = hd.id;
  const b = await request(server).post('/api/v1/bookings').set('Cookie', ops.cookie).send({ bookingId: `${MARK}-1`, oemId: HONDA_OEM_ID, dealerId: hd.id, chargerSku: 'JOLT-LITE', customerName: `${MARK} Customer`, phone: '9820099999' });
  expect(b.status).toBe(201);
  H.bookingUuid = b.body.id;
  H.booking = b.body.publicId;
  const send = await request(server).post(`/api/v1/bookings/${H.booking}/stages/SURVEY/requests`).set('Cookie', ops.cookie).send({});
  H.request = send.body.id;
  const req = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: send.body.id } });
  await webhook({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: req.razorpayLinkId } }, payment: { entity: { id: 'pay_zzsecret_1', amount: Number(req.amountPaise), method: 'upi' } } } });
  await runDueJobs();
  await runDueJobs();
  const pay = await prisma.payment.findUniqueOrThrow({ where: { razorpayPaymentId: 'pay_zzsecret_1' }, include: { zohoDocuments: { where: { type: 'INVOICE' } } } });
  H.payment = pay.id;
  H.invoice = pay.zohoDocuments[0]!.id;
  // Every new invoice shows 'Pending Zoho number', so the document's public id is the leak marker.
  H.invoicePublicId = pay.zohoDocuments[0]!.publicId;
  const rf = await request(server).post(`/api/v1/payments/${pay.id}/refunds`).set('Cookie', ops.cookie).send({ amountPaise: Number(pay.amountPaise), reason: `${MARK} refund reason` });
  H.refund = rf.body.id;

  // Hyundai: its own dealer and booking (must stay visible).
  const hyDealer = await createDealer({ name: 'Hyundai Visible Motors', emails: ['acc@visible.example'], state: 'Maharashtra', gstin: '27AABCV1234F1ZO' }, 'HY-V1', hy);
  const hb = await request(server).post('/api/v1/bookings').set('Cookie', ops.cookie).send({ bookingId: 'HY-VISIBLE-1', oemId: hy, dealerId: hyDealer.id, chargerSku: 'JOLT-LITE' });
  expect(hb.status).toBe(201);
  // A second Hyundai dealer with a dealer-portal user: it must not see Hyundai Visible Motors' booking either.
  const hyDealer2 = await createDealer({ name: 'Hyundai Dealer Two', emails: ['acc@two.example'], state: 'Maharashtra', gstin: '27AABCT1234F1ZQ' }, 'HY-T2', hy);
  const dealerUser = await prisma.user.create({ data: { email: 'guard.dealer@test.local', name: 'Guard dealer', role: 'DEALER_USER', orgType: 'DEALER', oemId: hy, dealerId: hyDealer2.id } });
  users.push({ label: 'DEALER_USER (Hyundai Dealer Two)', cookie: cookie(dealerUser.id, 'DEALER_USER'), extra: ['HY-VISIBLE-1', 'Hyundai Visible Motors'] });

  // The users under test: limited to Hyundai.
  const oemUser = await prisma.user.create({ data: { email: 'guard.oemuser@test.local', name: 'Guard OEM user', role: 'OEM_USER', orgType: 'OEM', oemId: hy } });
  users.push({ label: 'OEM_USER (Hyundai)', cookie: cookie(oemUser.id, 'OEM_USER') });
  const limitedAdmin = await prisma.user.create({ data: { email: 'guard.admin@test.local', name: 'Guard admin', role: 'ADMIN' } });
  await prisma.userOemAccess.create({ data: { userId: limitedAdmin.id, oemId: hy } });
  users.push({ label: 'ADMIN (Hyundai only)', cookie: cookie(limitedAdmin.id, 'ADMIN') });
  H.adminUser = admin.id;
}, 60_000);

/** Fills route params with Honda's IDs (the "attack"), by the segment before the param. */
function fill(path: string) {
  const byPrefix: Record<string, string> = {
    bookings: H.booking!,
    'by-booking': H.booking!,
    invoices: H.invoice!,
    payments: H.payment!,
    refunds: H.refund!,
    'payment-requests': H.request!,
    'dealer-dues': H.dealerId!,
    dealers: H.dealerId!,
    'dealer-master': H.dealerId!,
    oems: HONDA_OEM_ID,
    users: H.adminUser!,
  };
  const seg = path.split('/');
  return seg
    .map((s, i) => {
      if (!s.startsWith(':')) return s;
      const name = s.slice(1);
      if (name === 'stage') return 'SURVEY';
      if (name === 'type') return 'collections';
      if (name === 'format') return 'csv';
      return byPrefix[seg[i - 1] ?? ''] ?? H.bookingUuid!;
    })
    .join('/');
}

/** Public or non-staff routes: no session, so nothing OEM-scoped can leak through them. */
const NOT_STAFF = [/^\/api\/partner\//, /^\/api\/v1\/health$/, /^\/api\/v1\/auth\/(config|link)$/, /^\/api\/v1\/mobile\//, /^\/api\/v1\/dealer-master\/template\./];

describe('OEM scope guard (every GET route)', () => {
  it('discovers the staff GET routes', () => {
    const paths = getPaths((app as unknown as { router: AnyRouter }).router);
    expect(paths.length).toBeGreaterThan(40);
    expect(paths).toEqual(expect.arrayContaining(['/api/v1/bookings', '/api/v1/bookings/:id', '/api/v1/invoices/:id/pdf', '/api/v1/refunds', '/api/v1/reports/:type', '/api/v1/search', '/api/v1/dashboard']));
  });

  it('no route returns another OEM\'s data to a user limited to one OEM', async () => {
    const paths = getPaths((app as unknown as { router: AnyRouter }).router).filter((p) => !NOT_STAFF.some((re) => re.test(p)));
    const leaks: string[] = [];
    for (const u of users) {
      const markers = [MARK, H.booking!, H.invoicePublicId!, ...(u.extra ?? [])];
      for (const p of paths) {
        const url = fill(p);
        // Search echoes `q`, so search by the Honda customer's phone: a leak shows up as Honda names in the results.
        const extra = p === '/api/v1/search' ? '?q=9820099999' : '';
        const t0 = Date.now();
        let r;
        try {
          r = await request(server)
            .get(url + extra)
            .set('Cookie', u.cookie)
            .timeout({ response: 15_000 })
            .buffer(true)
            .parse((res, cb) => {
              let data = '';
              res.setEncoding('latin1');
              res.on('data', (c: string) => (data += c));
              res.on('end', () => cb(null, data));
            });
        } catch (e) {
          leaks.push(`${u.label} GET ${url}: no response in ${Date.now() - t0} ms (${e instanceof Error ? e.message : String(e)})`);
          continue;
        }
        const body = String(r.body ?? '');
        if (r.status >= 500) leaks.push(`${u.label} GET ${url}: HTTP ${r.status}`);
        const hit = markers.find((m) => body.toUpperCase().includes(m.toUpperCase()));
        if (hit) leaks.push(`${u.label} GET ${url}: HTTP ${r.status} contains ${hit}`);
      }
    }
    expect(leaks, leaks.join("\n")).toEqual([]);
  }, 120_000);

  it('every write route refuses OEM and dealer users (read-only), except sign-out, their own theme preference and dealer bulk payments', async () => {
    const root = (app as unknown as { router: AnyRouter }).router;
    // Step 7c: a user's own display preference (theme) is the one other write every org type may make.
    const open = [/^\/api\/partner\//, /^\/api\/v1\/auth\/(login|logout|set-password|forgot-password|reset-password)$/, /^\/api\/v1\/auth\/me\/preferences$/, /^\/api\/v1\/webhooks\//, /^\/api\/v1\/mobile\//];
    const wrong: string[] = [];
    let checked = 0;
    for (const u of users.filter((x) => !x.label.startsWith('ADMIN'))) {
      for (const method of ['post', 'put', 'patch', 'delete'] as const) {
        // Dealer users may write only their bulk payments (Step 5i); those routes check the dealer themselves.
        const allowed = u.label.startsWith('DEALER') ? [...open, /^\/api\/v1\/dealer\/payment-batches/] : open;
        for (const p of getPaths(root, method).filter((x) => !allowed.some((re) => re.test(x)))) {
          const r = await request(server)[method](fill(p)).set('Cookie', u.cookie).send({});
          checked++;
          if (r.status !== 403) wrong.push(`${u.label} ${method.toUpperCase()} ${p}: HTTP ${r.status}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(30);
    expect(wrong, wrong.join("\n")).toEqual([]);
  }, 120_000);

  it('the Hyundai user still sees Hyundai data (the guard is not just blocking everything)', async () => {
    const oemUser = users.find((u) => u.label.startsWith('OEM_USER'))!;
    const r = await request(server).get('/api/v1/bookings').set('Cookie', oemUser.cookie);
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).toContain('HY-VISIBLE-1');
  });
});
