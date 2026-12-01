/**
 * Step 5h phase A: OEM-owned dealers, user org types (OEM_USER read-only; OEM_ADMIN and DEALER_USER
 * not enabled yet) and the central OEM scope on every Prisma query.
 */
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '@prisma/client';
import { createApp } from '../src/app.js';
import { prisma, scopeStore } from '../src/lib/db.js';
import { createDealer, EXAMPLE_SKU_ID, HONDA_OEM_ID, resetDb, seedPricing, userWithCookie } from './helpers.js';

const app = createApp();
const PASSWORD = 'step-5h-password';
let ops = { id: '', cookie: '' };
let hy = '';
let hondaDealerId = '';
let hyDealerId = '';
let hondaBooking = '';
let hyBooking = '';
let hyUser = '';

/** A user of another org type, with a session cookie. */
async function orgUser(role: Role, oemId: string, email: string) {
  const u = await prisma.user.create({ data: { email, name: `Test ${role}`, role, orgType: 'OEM', oemId, passwordHash: await bcrypt.hash(PASSWORD, 4) } });
  return `bb_session=${jwt.sign({ role }, process.env.JWT_SECRET!, { subject: u.id, expiresIn: 600 })}`;
}

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  ops = await userWithCookie('OPERATIONS');
  hy = (await prisma.oem.create({ data: { name: 'Hyundai', code: 'HYUNDAI', invoiceClientCode: 'HY', status: 'ACTIVE' } })).id;
  await prisma.oemPricing.create({ data: { oemId: hy, surveyAmountPaise: 236000n, kitAmountPaise: 6490000n } });
  await prisma.oemInvoiceSettings.create({ data: { oemId: hy, pattern: 'BB/{CLIENT}/{FY}/{SEQ:4}' } });
  await prisma.oemChargerSku.create({ data: { oemId: hy, chargerSkuId: EXAMPLE_SKU_ID } });
  const company = { name: 'Shared Motors', emails: ['acc@shared.example'], state: 'Maharashtra', gstin: '27AABCS1234F1Z5', pincode: '411001', billingAddress: '1 Road' };
  hondaDealerId = (await createDealer(company, 'SM-1')).id;
  hyDealerId = (await createDealer(company, 'SM-1', hy)).id; // same code and GSTIN, other OEM: allowed
  const book = async (bookingId: string, oemId: string, dealerId: string) => {
    const r = await request(app).post('/api/v1/bookings').set('Cookie', ops.cookie).send({ bookingId, oemId, dealerId, chargerSku: 'JOLT-LITE' });
    expect(r.status).toBe(201);
    return r.body.publicId as string;
  };
  hondaBooking = await book('SAME-1', HONDA_OEM_ID, hondaDealerId);
  hyBooking = await book('SAME-1', hy, hyDealerId);
  hyUser = await orgUser('OEM_USER', hy, 'oemuser.hyundai@test.local');
});

describe('OEM-owned dealers', () => {
  it('a dealer code is unique per OEM; the same GSTIN may exist under each OEM', async () => {
    expect(hyDealerId).not.toBe(hondaDealerId);
    await expect(createDealer({ name: 'Dup', emails: [] }, 'SM-1')).rejects.toMatchObject({ code: 'P2002' });
  });

  it('a booking needs a dealer of its own OEM', async () => {
    const r = await request(app).post('/api/v1/bookings').set('Cookie', ops.cookie).send({ bookingId: 'X-1', oemId: hy, dealerId: hondaDealerId, chargerSku: 'JOLT-LITE' });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('INVALID_DEALER');
  });
});

describe('OEM users', () => {
  it('see only their own OEM', async () => {
    const list = await request(app).get('/api/v1/bookings').set('Cookie', hyUser);
    expect(list.status).toBe(200);
    expect(list.body.items.map((b: { publicId: string }) => b.publicId)).toEqual([hyBooking]);
    expect((await request(app).get(`/api/v1/bookings/${hyBooking}`).set('Cookie', hyUser)).status).toBe(200);
    expect([403, 404]).toContain((await request(app).get(`/api/v1/bookings/${hondaBooking}`).set('Cookie', hyUser)).status);
    const dealers = await request(app).get('/api/v1/dealers').set('Cookie', hyUser);
    expect(dealers.body.items.map((d: { id: string }) => d.id)).toEqual([hyDealerId]);
  });

  it('are read-only (only sign-out writes) and have no admin screens', async () => {
    const w = await request(app).post('/api/v1/bookings').set('Cookie', hyUser).send({ bookingId: 'X-2', oemId: hy, dealerId: hyDealerId, chargerSku: 'JOLT-LITE' });
    expect(w.status).toBe(403);
    expect(w.body.error.code).toBe('READ_ONLY');
    expect((await request(app).get('/api/v1/reconciliation/runs').set('Cookie', hyUser)).status).toBe(403);
    const oems = await request(app).get('/api/v1/oems').set('Cookie', hyUser);
    expect(oems.body.items.map((o: { id: string }) => o.id)).toEqual([hy]); // the OEM switcher shows only their OEM
    expect((await request(app).post('/api/v1/auth/logout').set('Cookie', hyUser)).status).toBeLessThan(300);
  });

  it('OEM_ADMIN and DEALER_USER cannot sign in yet', async () => {
    for (const [role, email] of [['OEM_ADMIN', 'oemadmin@test.local'], ['DEALER_USER', 'dealer@test.local']] as const) {
      const cookie = await orgUser(role, hy, email);
      const login = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD });
      expect(login.status).toBe(403);
      expect((await request(app).get('/api/v1/auth/me').set('Cookie', cookie)).status).toBe(401);
    }
  });
});

describe('central OEM scope (Prisma extension)', () => {
  // `await` inside the store: Prisma queries are lazy and run only when awaited.
  const inHyundai = <T>(fn: () => PromiseLike<T>) => scopeStore.run({ oemIds: [hy] }, async () => await fn());

  it('filters reads on every OEM-owned table', async () => {
    expect(await prisma.booking.count()).toBe(2); // no scope outside a request
    expect(await inHyundai(() => prisma.booking.count())).toBe(1);
    expect(await inHyundai(() => prisma.bookingStage.count())).toBe(2);
    expect(await inHyundai(() => prisma.dealer.findUnique({ where: { id: hondaDealerId } }))).toBeNull();
  });

  it('blocks writes to another OEM', async () => {
    await expect(inHyundai(() => prisma.dealer.update({ where: { id: hondaDealerId }, data: { name: 'Hacked' } }))).rejects.toMatchObject({ code: 'P2025' });
    await expect(inHyundai(() => prisma.dealer.create({ data: { oemId: HONDA_OEM_ID, dealerCode: 'NEW-1', name: 'New', emails: [] } }))).rejects.toMatchObject({ code: 'OEM_FORBIDDEN' });
    expect((await prisma.dealer.findUniqueOrThrow({ where: { id: hondaDealerId } })).name).toBe('Shared Motors');
  });
});
