/**
 * Step 5i phase A: dealer users (DEALER_USER) and the dealer scope. A dealer user signs in, sees only its
 * own dealer's rows (central scope) and can call only the dealer-portal API. The BrightBlu Admin manages
 * dealer users from OEM settings → Dealers → [dealer] → Users.
 */
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma, scopeStore } from '../src/lib/db.js';
import { createDealer, HONDA_OEM_ID, resetDb, seedPricing, userWithCookie, acceptInvite, INVITED_PASSWORD } from './helpers.js';

const app = createApp();
const PASSWORD = process.env.TEST_USER_PASSWORD!;
const U: Record<string, { id: string; cookie: string }> = {};
let aarya = '';
let other = '';
let dealerCookie: string[] = [];
let dealerUserId = '';

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  for (const role of ['ADMIN', 'MANAGER', 'OPERATIONS'] as const) U[role] = await userWithCookie(role);
  aarya = (await createDealer({ name: 'Aarya Honda', emails: ['acc@aarya.example'], state: 'Maharashtra', gstin: '27AAACA1111K1Z7' }, 'HND-PUN-01')).id;
  other = (await createDealer({ name: 'Other Honda Dealer', emails: ['acc@other.example'], state: 'Maharashtra', gstin: '27AAACO2222K1ZN' }, 'HND-OTH-01')).id;
  for (const [id, dealerId] of [['AARYA-1', aarya], ['AARYA-2', aarya], ['OTHER-1', other]] as const) {
    const r = await request(app).post('/api/v1/bookings').set('Cookie', U.OPERATIONS!.cookie).send({ bookingId: id, oemId: HONDA_OEM_ID, dealerId, chargerSku: 'JOLT-LITE' });
    expect(r.status).toBe(201);
  }
});

describe('dealer users (Admin)', () => {
  const base = () => `/api/v1/oems/${HONDA_OEM_ID}/dealers/${aarya}/users`;

  it('only the Admin invites dealer users; the user is tied to the dealer and its OEM', async () => {
    const body = { email: 'dealer.aaryahonda@test.local', name: 'Aarya Honda Accounts', phone: '9820011144', designation: 'Accounts Executive' };
    expect((await request(app).post(base()).set('Cookie', U.MANAGER!.cookie).send(body)).status).toBe(403);
    const r = await request(app).post(base()).set('Cookie', U.ADMIN!.cookie).send(body);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ role: 'DEALER_USER', orgType: 'DEALER', oemId: HONDA_OEM_ID, dealerId: aarya, active: true });
    dealerUserId = r.body.id;
    expect((await request(app).post(base()).set('Cookie', U.ADMIN!.cookie).send(body)).status).toBe(409);
    // A dealer of another OEM (or unknown) cannot be used under this OEM.
    expect((await request(app).get(`/api/v1/oems/${HONDA_OEM_ID}/dealers/00000000-0000-4000-8000-0000000000ff/users`).set('Cookie', U.ADMIN!.cookie)).status).toBe(404);
    const list = await request(app).get(base()).set('Cookie', U.ADMIN!.cookie);
    expect(list.body.items.map((u: { email: string }) => u.email)).toEqual(['dealer.aaryahonda@test.local']);
  });

  it('the dealer user signs in and gets its dealer on /auth/me', async () => {
    await acceptInvite(app, 'dealer.aaryahonda@test.local');
    const login = await request(app).post('/api/v1/auth/login').send({ email: 'dealer.aaryahonda@test.local', password: INVITED_PASSWORD });
    expect(login.status).toBe(200);
    dealerCookie = login.headers['set-cookie'] as unknown as string[];
    const me = await request(app).get('/api/v1/auth/me').set('Cookie', dealerCookie);
    expect(me.body.user).toMatchObject({ role: 'DEALER_USER', orgType: 'DEALER', dealerId: aarya, oemId: HONDA_OEM_ID });
  });
});

describe('dealer scope', () => {
  it('a dealer user can call only the dealer-portal API (staff routes are 403)', async () => {
    for (const path of ['/api/v1/bookings', '/api/v1/dashboard', '/api/v1/invoices', '/api/v1/refunds', '/api/v1/reports/collections', '/api/v1/search?q=AARYA', '/api/v1/dealer-dues']) {
      const r = await request(app).get(path).set('Cookie', dealerCookie);
      expect(r.status, path).toBe(403);
      expect(r.body.error.code).toBe('DEALER_PORTAL_ONLY');
    }
    const oems = await request(app).get('/api/v1/oems').set('Cookie', dealerCookie);
    expect(oems.body.items.map((o: { id: string }) => o.id)).toEqual([HONDA_OEM_ID]);
  });

  it('the central scope limits every query to the dealer', async () => {
    const asDealer = <T>(fn: () => PromiseLike<T>) => scopeStore.run({ oemIds: [HONDA_OEM_ID], dealerId: aarya }, async () => await fn());
    expect(await asDealer(() => prisma.booking.count())).toBe(2);
    expect(await asDealer(() => prisma.bookingStage.count())).toBe(4);
    expect(await asDealer(() => prisma.dealer.findMany({ select: { id: true } }))).toEqual([{ id: aarya }]);
    expect(await asDealer(() => prisma.booking.findFirst({ where: { oemBookingId: 'OTHER-1' } }))).toBeNull();
    expect(await asDealer(() => prisma.followUp.count())).toBe(0);
    await expect(asDealer(() => prisma.booking.updateMany({ where: { oemBookingId: 'OTHER-1' }, data: { remarks: 'x' } }))).resolves.toMatchObject({ count: 0 });
    // A dealer filter without an OEM list still matches nothing outside the dealer's OEM.
    expect(await scopeStore.run({ oemIds: null, dealerId: aarya }, async () => await prisma.booking.count())).toBe(0);
  });

  it('a deactivated dealer user cannot sign in; changes are audited', async () => {
    await request(app).patch(`/api/v1/oems/${HONDA_OEM_ID}/dealers/${aarya}/users/${dealerUserId}`).set('Cookie', U.ADMIN!.cookie).send({ active: false }).expect(200);
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', dealerCookie)).status).toBe(401);
    const login = await request(app).post('/api/v1/auth/login').send({ email: 'dealer.aaryahonda@test.local', password: INVITED_PASSWORD });
    expect(login.body.error.code).toBe('USER_INACTIVE');
    const actions = (await prisma.auditLog.findMany({ where: { entityId: dealerUserId }, select: { action: true } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['USER_CREATED', 'USER_DEACTIVATED']));
  });
});
