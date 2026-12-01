/**
 * Step 5g phase 1: uuid booking keys, public_id, oem_booking_id unique per OEM, invoice series per OEM.
 */
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { financialYear, nextInvoiceNumber } from '../src/services/invoiceNumber.js';
import { HONDA_OEM_ID, resetDb, seedPricing, userWithCookie, createDealer, EXAMPLE_SKU_ID } from './helpers.js';

const app = createApp();
let ops = { id: '', cookie: '' };
let dealerId = '';
let hyundaiId = '';
let hyDealerId = '';

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  ops = await userWithCookie('OPERATIONS');
  dealerId = (await createDealer({ name: 'Multi Motors Pune', emails: ['acc@multi.example'], state: 'Maharashtra', gstin: '27AABCM1234F1Z5' }, 'G-01')).id;
  hyundaiId = (await prisma.oem.create({ data: { name: 'Hyundai', code: 'HYUNDAI', invoiceClientCode: 'HY', status: 'DRAFT' } })).id;
  await prisma.oemInvoiceSettings.create({ data: { oemId: hyundaiId, pattern: '{BRAND}/{CLIENT}/{FY}/{SEQ:4}' } });
  // Dealers are OEM-owned: the same company is a separate Hyundai dealer row (same GSTIN is allowed).
  hyDealerId = (await createDealer({ name: 'Multi Motors Pune', emails: ['hy@multi.example'], state: 'Maharashtra', gstin: '27AABCM1234F1Z5' }, 'HY-G-01', hyundaiId)).id;
  await prisma.oemPricing.create({ data: { oemId: hyundaiId, surveyAmountPaise: 236000n, kitAmountPaise: 6490000n } });
  await prisma.oemChargerSku.create({ data: { oemId: hyundaiId, chargerSkuId: EXAMPLE_SKU_ID } });
});

const create = (bookingId: string, oemId?: string) =>
  request(app).post('/api/v1/bookings').set('Cookie', ops.cookie).send({ bookingId, dealerId: oemId === hyundaiId ? hyDealerId : dealerId, chargerSku: 'JOLT-LITE', ...(oemId ? { oemId } : {}) });

describe('booking identifiers', () => {
  it('defaults to the only ACTIVE OEM and returns a BK- public id', async () => {
    const r = await create('SAME-1');
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ oemBookingId: 'SAME-1', publicId: expect.stringMatching(/^BK-\d{2}-\d{6}$/) });
    const b = await prisma.booking.findUniqueOrThrow({ where: { id: r.body.id } });
    expect(b.oemId).toBe(HONDA_OEM_ID);
  });

  it('the same OEM booking ID works for two OEMs; a duplicate within one OEM gets 409', async () => {
    const dup = await create('same-1');
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('DUPLICATE_BOOKING');
    await prisma.oem.update({ where: { id: hyundaiId }, data: { status: 'ACTIVE' } });
    const other = await create('SAME-1', hyundaiId);
    await prisma.oem.update({ where: { id: hyundaiId }, data: { status: 'DRAFT' } });
    expect(other.status).toBe(201);
    expect(other.body.publicId).not.toBe(dup.body.error.details.existingPublicId);
    expect(await prisma.booking.count({ where: { oemBookingId: 'SAME-1' } })).toBe(2);
  });

  it('an OEM booking ID used by two OEMs is ambiguous; the public id always works', async () => {
    const amb = await request(app).get('/api/v1/bookings/SAME-1').set('Cookie', ops.cookie);
    expect(amb.status).toBe(409);
    expect(amb.body.error.code).toBe('AMBIGUOUS_BOOKING_ID');
    expect(amb.body.error.details.candidates).toHaveLength(2);
    const pub = amb.body.error.details.candidates[0].publicId as string;
    const ok = await request(app).get(`/api/v1/bookings/${pub}`).set('Cookie', ops.cookie);
    expect(ok.status).toBe(200);
    expect(ok.body.booking).toMatchObject({ publicId: pub, oemBookingId: 'SAME-1' });
  });

  it('with two ACTIVE OEMs the OEM must be chosen', async () => {
    await prisma.oem.update({ where: { id: hyundaiId }, data: { status: 'ACTIVE' } });
    const r = await create('NO-OEM-1');
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('OEM_REQUIRED');
    await prisma.oem.update({ where: { id: hyundaiId }, data: { status: 'DRAFT' } });
  });
});

describe('invoice series per OEM', () => {
  it('Honda and Hyundai have independent, gap-free counters', async () => {
    const at = new Date('2026-06-01T00:00:00Z');
    const fy = financialYear(at);
    await prisma.invoiceCounter.create({ data: { oemId: HONDA_OEM_ID, fy, lastSeq: 8 } }); // Honda's series continues
    const [hd, hy1] = await Promise.all([
      prisma.$transaction((tx) => nextInvoiceNumber(tx, at, HONDA_OEM_ID)),
      prisma.$transaction((tx) => nextInvoiceNumber(tx, at, hyundaiId)),
    ]);
    expect(hd.invoiceNumber).toBe(`BB/HD/${fy}/0009`);
    expect(hy1.invoiceNumber).toBe(`BB/HY/${fy}/0001`);
    const more = await Promise.all(Array.from({ length: 6 }, (_, i) => prisma.$transaction((tx) => nextInvoiceNumber(tx, at, i % 2 ? HONDA_OEM_ID : hyundaiId))));
    expect(more.filter((r) => r.invoiceNumber.startsWith('BB/HY')).map((r) => r.seq).sort()).toEqual([2, 3, 4]);
    expect(more.filter((r) => r.invoiceNumber.startsWith('BB/HD')).map((r) => r.seq).sort()).toEqual([10, 11, 12]);
  });
});

describe('audit actor type', () => {
  it('new audit rows get USER or SYSTEM from the trigger', async () => {
    const user = await prisma.auditLog.findFirstOrThrow({ where: { action: 'BOOKING_CREATED' } });
    expect(user.actorType).toBe('USER');
    const sys = await prisma.auditLog.create({ data: { action: 'TEST_SYSTEM', entityType: 'test' } });
    expect(sys.actorType).toBe('SYSTEM');
  });
});
