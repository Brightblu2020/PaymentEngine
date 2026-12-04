/** Mobile commissioning app: app key, device headers, booking lookup, config, rate limit. */
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { resetDb, seedPricing, EXAMPLE_SKU_ID, HONDA_OEM_ID, bid, createDealer } from './helpers.js';

const app = createApp();
const KEY = process.env.MOBILE_APP_KEY!;
const DEVICE = randomUUID();
const headers = (over: Record<string, string | undefined> = {}) => {
  const h: Record<string, string | undefined> = {
    'X-App-Key': KEY,
    'X-Device-Id': DEVICE,
    'X-App-Version': '1.0.0',
    'X-Engineer-Name': 'Ravi Kumar',
    'X-Engineer-Mobile': '9876543210',
    ...over,
  };
  return Object.fromEntries(Object.entries(h).filter(([, v]) => v !== undefined)) as Record<string, string>;
};
const get = (path: string, h = headers()) => request(app).get(`/api/v1/mobile/commissioning${path}`).set(h);

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  const dealer = await createDealer({ name: 'Mobile Honda', emails: ['accounts@mobile.example'], gstin: '27AABCA9012G1ZZ' }, 'MB-1');
  const paidAt = new Date('2026-11-20T10:00:00Z');
  await prisma.booking.create({
    data: { chargerSkuId: EXAMPLE_SKU_ID,
      oemId: HONDA_OEM_ID, oemBookingId: 'HND-2026-0001',
      customerName: 'Asha Rao',
      phone: '9123456789',
      email: 'asha@example.com',
      address: '12, MG Road',
      city: 'Bengaluru',
      state: 'Karnataka',
      pincode: '560001',
      carModel: 'Honda Elevate EV',
      dealerId: dealer.id,
      stages: {
        create: [
          { stage: 'SURVEY', status: 'INITIATE_SURVEY', amountPaise: 177000n, paidAt },
          { stage: 'INSTALLATION_KIT', status: 'INITIATE_INSTALLATION', amountPaise: 5723000n, paidAt },
        ],
      },
    },
  });
  const paidStages = { create: [
    { stage: 'SURVEY' as const, status: 'INITIATE_SURVEY' as const, amountPaise: 177000n, paidAt },
    { stage: 'INSTALLATION_KIT' as const, status: 'INITIATE_INSTALLATION' as const, amountPaise: 5723000n, paidAt },
  ] };
  // Tata Power case with the kit paid but the site marked NG, and a cancelled case with the kit paid.
  await prisma.booking.create({
    data: { chargerSkuId: EXAMPLE_SKU_ID, oemId: HONDA_OEM_ID, oemBookingId: 'HND-2026-0003', dealerId: dealer.id, caseId: 'TP-Case.77',
      expectedDeliveryDate: new Date('2026-12-20T00:00:00Z'), siteReadinessStatus: 'NG', siteReadinessAt: new Date('2026-12-03T08:41:00Z'), siteReadinessComments: 'Meter board not ready',
      stages: paidStages },
  });
  await prisma.booking.create({
    data: { chargerSkuId: EXAMPLE_SKU_ID, oemId: HONDA_OEM_ID, oemBookingId: 'HND-2026-0004', dealerId: dealer.id, caseId: 'TP-CASE-78', status: 'CANCELLED', cancelledAt: new Date(), cancelReason: 'Customer cancelled', stages: paidStages },
  });
  await prisma.booking.create({
    data: { chargerSkuId: EXAMPLE_SKU_ID,
      oemId: HONDA_OEM_ID, oemBookingId: 'HND-2026-0002',
      dealerId: dealer.id,
      stages: { create: [{ stage: 'SURVEY', status: 'PAUSE', amountPaise: 177000n }, { stage: 'INSTALLATION_KIT', status: 'LOCKED', amountPaise: 5723000n }] },
    },
  });
});

describe('mobile app auth', () => {
  it('missing X-App-Key -> 401 INVALID_APP_KEY', async () => {
    const r = await get('/config', headers({ 'X-App-Key': undefined }));
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('INVALID_APP_KEY');
  });
  it('wrong X-App-Key -> 401 INVALID_APP_KEY', async () => {
    const r = await get('/bookings/HND-2026-0001', headers({ 'X-App-Key': `${KEY}x` }));
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('INVALID_APP_KEY');
  });
  it.each([
    ['X-Device-Id', undefined],
    ['X-Device-Id', 'not-a-uuid'],
    ['X-App-Version', undefined],
    ['X-Engineer-Name', undefined],
    ['X-Engineer-Mobile', undefined],
    ['X-Engineer-Mobile', '5876543210'],
    ['X-Engineer-Mobile', '98765'],
  ])('%s = %s -> 400 INVALID_DEVICE_HEADERS', async (name, value) => {
    const r = await get('/config', headers({ [name]: value }));
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('INVALID_DEVICE_HEADERS');
  });
});

describe('GET /bookings/:bookingId', () => {
  it('returns the slim shape (lowercase ID accepted) with READY, and no phone/email/money', async () => {
    const r = await get('/bookings/hnd-2026-0001');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      bookingId: 'HND-2026-0001',
      dealerName: 'Mobile Honda',
      carModel: 'Honda Elevate EV',
      customer: { name: 'Asha Rao', address: '12, MG Road', city: 'Bengaluru', state: 'Karnataka', pincode: '560001' },
      caseId: null,
      expectedDeliveryDate: null,
      siteReadiness: null,
      kitPaidAt: '2026-11-20T10:00:00.000Z',
      readiness: 'READY',
      existingCommissioning: null,
    });
    const text = JSON.stringify(r.body);
    for (const leak of ['9123456789', 'asha@example.com', 'phone', 'email', 'gstin', 'amount', 'Paise', 'invoice', 'refund', 'payment']) {
      expect(text.toLowerCase()).not.toContain(leak.toLowerCase());
    }
  });
  it('survey unpaid -> SURVEY_PENDING', async () => {
    const r = await get('/bookings/HND-2026-0002');
    expect(r.status).toBe(200);
    expect(r.body.readiness).toBe('SURVEY_PENDING');
    expect(r.body.kitPaidAt).toBeNull();
  });
  it('DRAFT from another device -> IN_PROGRESS_ELSEWHERE with existingCommissioning', async () => {
    const c = await prisma.commissioning.create({
      data: { clientId: randomUUID(), bookingId: await bid('HND-2026-0001'), engineerName: 'Other Engineer', engineerMobile: '9000000000', deviceId: randomUUID(), appVersion: '1.0.0' },
    });
    const r = await get('/bookings/HND-2026-0001');
    expect(r.body.readiness).toBe('IN_PROGRESS_ELSEWHERE');
    expect(r.body.existingCommissioning).toEqual({ id: c.id, status: 'DRAFT', startedAt: (c.startedAt ?? c.createdAt).toISOString(), completedAt: null, engineerName: 'Other Engineer', reportNumber: null });
    // A second active commissioning on the same booking is blocked by the partial unique index.
    await expect(
      prisma.commissioning.create({ data: { clientId: randomUUID(), bookingId: await bid('HND-2026-0001'), engineerName: 'X', engineerMobile: '9000000001', deviceId: DEVICE, appVersion: '1.0.0' } }),
    ).rejects.toThrow();
    await prisma.commissioning.update({ where: { id: c.id }, data: { status: 'CANCELLED' } });
  });
  it('finds a booking by its Tata Power case ID (any letter case) and shows case, delivery date and NG -> SITE_NOT_READY', async () => {
    const r = await get('/bookings/tp-case.77');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      bookingId: 'HND-2026-0003',
      caseId: 'TP-Case.77',
      expectedDeliveryDate: '2026-12-20',
      siteReadiness: { status: 'NG', at: '2026-12-03T08:41:00.000Z', comments: 'Meter board not ready' },
      readiness: 'SITE_NOT_READY',
    });
    const s = await request(app).post('/api/v1/mobile/commissioning').set(headers()).send({ bookingId: 'TP-CASE.77', clientId: randomUUID() });
    expect(s.status).toBe(409);
    expect(s.body.error.details.readiness).toBe('SITE_NOT_READY');
  });

  it('cancelled booking -> BOOKING_CANCELLED and cannot be started', async () => {
    const r = await get('/bookings/TP-CASE-78');
    expect(r.body).toMatchObject({ bookingId: 'HND-2026-0004', readiness: 'BOOKING_CANCELLED' });
    const s = await request(app).post('/api/v1/mobile/commissioning').set(headers()).send({ bookingId: 'HND-2026-0004', clientId: randomUUID() });
    expect(s.status).toBe(409);
    expect(s.body.error.details.readiness).toBe('BOOKING_CANCELLED');
  });

  it('HND-2026-0001, Hnd-2026-0001 and " hnd-2026-0001 " find the same booking (lookup and start)', async () => {
    const ids = [];
    for (const typed of ['HND-2026-0001', 'Hnd-2026-0001', ' hnd-2026-0001 ']) {
      const r = await get(`/bookings/${encodeURIComponent(typed)}`);
      expect(r.status).toBe(200);
      ids.push(r.body.bookingId);
    }
    expect(new Set(ids)).toEqual(new Set(['HND-2026-0001']));
    // Start finds the same booking too.
    const start = await request(app).post('/api/v1/mobile/commissioning').set(headers()).send({ bookingId: ' Hnd-2026-0001 ', clientId: randomUUID() });
    expect(start.status).toBe(201);
    expect((await prisma.commissioning.findUniqueOrThrow({ where: { id: start.body.id } })).bookingId).toBe(await bid('HND-2026-0001'));
  });

  it('unknown booking -> 404 BOOKING_NOT_FOUND', async () => {
    const r = await get('/bookings/HND-NOPE-9999');
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe('BOOKING_NOT_FOUND');
  });
  it('bad format -> 400 INVALID_BOOKING_ID', async () => {
    const r = await get('/bookings/HND%20BAD!');
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('INVALID_BOOKING_ID');
  });
  it('31st lookup in 10 min from one device -> 429 RATE_LIMITED', async () => {
    const h = headers({ 'X-Device-Id': randomUUID() });
    for (let i = 0; i < 30; i++) expect((await get('/bookings/HND-NOPE-1', h)).status).toBe(404);
    const r = await get('/bookings/HND-NOPE-1', h);
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe('RATE_LIMITED');
    // Another device is not affected.
    expect((await get('/bookings/HND-NOPE-1', headers({ 'X-Device-Id': randomUUID() }))).status).toBe(404);
  });
});

describe('GET /config', () => {
  it('returns defaults when the setting row is missing', async () => {
    const r = await get('/config');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ minAppVersion: '1.0.0', voltageRange: { min: 207, max: 253 }, neLimitV: 2, photoRules: { maxBytes: 2097152 } });
    expect(r.body.skus.map((s: { code: string }) => s.code)).toEqual(['DB03SBB', 'JH07SBB-W-E', 'JH11SBB-W-E']);
  });
  it('returns the saved setting', async () => {
    await prisma.setting.create({
      data: { key: 'commissioning_config', value: { minAppVersion: '1.2.0', voltageRange: { min: 200, max: 250 }, neLimitV: 1.5, skus: [{ code: 'JH07SBB-W-E', label: 'JH07', models: ['JOLTHOME7'] }], photoRules: { maxBytes: 1000000 } } },
    });
    const r = await get('/config');
    expect(r.body.minAppVersion).toBe('1.2.0');
    expect(r.body.skus).toHaveLength(1);
  });
});
