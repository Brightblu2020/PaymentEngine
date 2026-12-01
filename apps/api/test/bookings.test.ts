/**
 * Integration tests against the dedicated test database (TEST_DATABASE_URL, name must end in _test).
 * Prepare it once with: npm run db:test:prepare -w apps/api
 * Every run wipes the test database first.
 */
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { gstBreakdown } from '../src/services/gst.js';
import { canRequestPayment } from '../src/services/interlock.js';
import { resetDb, bid } from './helpers.js';

const app = createApp();
const cookies: Record<string, string> = {};
let dealerId = '';
let inactiveDealerId = '';

const validBooking = (bookingId: string) => ({
  chargerSku: 'JOLT-LITE',
  bookingId,
  customerName: 'Asha Menon',
  phone: '+91 98450 12345',
  email: 'asha@example.com',
  address: '12, MG Road',
  city: 'Bengaluru',
  state: 'Karnataka',
  pincode: '560001',
  carModel: 'Honda Elevate EV',
  dealerId,
});

beforeAll(async () => {

  await resetDb();

  for (const role of ['ADMIN', 'OPERATIONS', 'ACCOUNTANT'] as const) {
    const u = await prisma.user.create({ data: { email: `${role.toLowerCase()}@test.local`, name: `Test ${role}`, role } });
    cookies[role] = `bb_session=${jwt.sign({ role }, process.env.JWT_SECRET!, { subject: u.id, expiresIn: 600 })}`;
  }
  dealerId = (await prisma.dealer.create({ data: { name: 'Test Honda', dealerCode: 'T-01', emails: [] } })).id;
  inactiveDealerId = (await prisma.dealer.create({ data: { name: 'Closed Honda', dealerCode: 'T-02', emails: [], active: false } })).id;
  await prisma.setting.createMany({
    data: [
      { key: 'survey_amount_paise', value: 177000 },
      { key: 'kit_amount_paise', value: 5723000 },
      { key: 'gst_rate', value: 18 },
      { key: 'gst_mode', value: 'INCLUSIVE' },
    ],
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('POST /api/v1/bookings', () => {
  it('creates both stages: SURVEY = PAUSE and KIT = LOCKED, with amounts from settings, and audits it', async () => {
    const res = await request(app).post('/api/v1/bookings').set('Cookie', cookies.OPERATIONS!).send(validBooking('hnd-t-1001'));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ oemBookingId: 'HND-T-1001', publicId: expect.stringMatching(/^BK-\d{2}-\d{6}$/) });

    const stages = await prisma.bookingStage.findMany({ where: { booking: { oemBookingId: 'HND-T-1001' } } });
    const survey = stages.find((s) => s.stage === 'SURVEY')!;
    const kit = stages.find((s) => s.stage === 'INSTALLATION_KIT')!;
    expect(survey.status).toBe('PAUSE');
    expect(kit.status).toBe('LOCKED');
    expect(Number(survey.amountPaise)).toBe(177000);
    expect(Number(kit.amountPaise)).toBe(5723000);
    expect(Number(kit.gstRate)).toBe(18);
    expect(kit.gstMode).toBe('INCLUSIVE');

    const booking = await prisma.booking.findFirstOrThrow({ where: { oemBookingId: 'HND-T-1001' } });
    expect(booking.phone).toBe('9845012345');

    const actions = (await prisma.auditLog.findMany({ select: { action: true } })).map((a) => a.action);
    expect(actions.filter((a) => a === 'BOOKING_CREATED')).toHaveLength(1);
    expect(actions.filter((a) => a === 'STAGE_CREATED')).toHaveLength(2);
  });

  it('returns 409 DUPLICATE_BOOKING with the existing booking ID', async () => {
    const res = await request(app).post('/api/v1/bookings').set('Cookie', cookies.ADMIN!).send(validBooking('HND-T-1001'));
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'DUPLICATE_BOOKING', details: { existingBookingId: 'HND-T-1001' } });
  });

  it('rejects a bad phone, a bad pincode and an inactive dealer', async () => {
    const bad = await request(app)
      .post('/api/v1/bookings')
      .set('Cookie', cookies.ADMIN!)
      .send({ ...validBooking('HND-T-2001'), phone: '12345', pincode: '5600' });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.error.details)).toEqual(expect.arrayContaining(['phone', 'pincode']));

    const inactive = await request(app)
      .post('/api/v1/bookings')
      .set('Cookie', cookies.ADMIN!)
      .send({ ...validBooking('HND-T-2002'), dealerId: inactiveDealerId });
    expect(inactive.status).toBe(422);
    expect(await prisma.booking.count({ where: { oemBookingId: 'HND-T-2002' } })).toBe(0);
  });
});

describe('roles', () => {
  it('gives the Accountant 403 on /bookings and /dealers', async () => {
    expect((await request(app).get('/api/v1/bookings').set('Cookie', cookies.ACCOUNTANT!)).status).toBe(403);
    expect((await request(app).get('/api/v1/dealers').set('Cookie', cookies.ACCOUNTANT!)).status).toBe(403);
    expect((await request(app).post('/api/v1/bookings').set('Cookie', cookies.ACCOUNTANT!).send(validBooking('HND-T-3001'))).status).toBe(403);
  });
});

describe('canRequestPayment', () => {
  it('refuses the kit while the survey is unpaid and allows it once paid', async () => {
    expect(await canRequestPayment(await bid('HND-T-1001'), 'SURVEY')).toMatchObject({ allowed: true });
    expect(await canRequestPayment(await bid('HND-T-1001'), 'INSTALLATION_KIT')).toMatchObject({ allowed: false, reason: 'SURVEY_NOT_PAID' });

    const paidAt = new Date();
    await prisma.$transaction([
      prisma.bookingStage.update({ where: { bookingId_stage: { bookingId: await bid('HND-T-1001'), stage: 'SURVEY' } }, data: { status: 'INITIATE_SURVEY', paidAt } }),
      prisma.bookingStage.update({
        where: { bookingId_stage: { bookingId: await bid('HND-T-1001'), stage: 'INSTALLATION_KIT' } },
        data: { status: 'KIT_PAYMENT_PENDING', unlockedAt: paidAt },
      }),
    ]);

    expect(await canRequestPayment(await bid('HND-T-1001'), 'INSTALLATION_KIT')).toMatchObject({ allowed: true });
    expect(await canRequestPayment(await bid('HND-T-1001'), 'SURVEY')).toMatchObject({ allowed: false, reason: 'ALREADY_PAID' });
    expect(await canRequestPayment('NOPE', 'SURVEY')).toMatchObject({ allowed: false, reason: 'BOOKING_NOT_FOUND' });
  });
});

describe('GET + PATCH /api/v1/bookings/:id', () => {
  it('returns the detail with GST breakdown and a timeline, and audits edits with before/after', async () => {
    const patch = await request(app).patch('/api/v1/bookings/HND-T-1001').set('Cookie', cookies.OPERATIONS!).send({ city: 'Mysuru' });
    expect(patch.status).toBe(200);

    const blocked = await request(app).patch('/api/v1/bookings/HND-T-1001').set('Cookie', cookies.OPERATIONS!).send({ bookingId: 'X' });
    expect(blocked.status).toBe(400);

    const res = await request(app).get('/api/v1/bookings/hnd-t-1001').set('Cookie', cookies.OPERATIONS!);
    expect(res.status).toBe(200);
    expect(res.body.booking.city).toBe('Mysuru');
    expect(res.body.stages[0].gst).toEqual({ mode: 'INCLUSIVE', ratePercent: 18, totalPaise: 177000, taxablePaise: 150000, gstPaise: 27000 });
    expect(res.body.timeline[0]).toMatchObject({ type: 'BOOKING_UPDATED', detail: { before: { city: 'Bengaluru' }, after: { city: 'Mysuru' } } });
  });

  it('lists with search and stage filters', async () => {
    const res = await request(app).get('/api/v1/bookings?q=asha&kitStatus=KIT_PAYMENT_PENDING').set('Cookie', cookies.OPERATIONS!);
    expect(res.status).toBe(200);
    expect(res.body.items.map((i: { oemBookingId: string }) => i.oemBookingId)).toEqual(['HND-T-1001']);
    const none = await request(app).get('/api/v1/bookings?kitStatus=LOCKED').set('Cookie', cookies.OPERATIONS!);
    expect(none.body.total).toBe(0);
  });
});

describe('gstBreakdown', () => {
  it('splits INCLUSIVE amounts: ₹1,180 = ₹1,000 + ₹180 GST', () => {
    expect(gstBreakdown(118000, 18, 'INCLUSIVE')).toMatchObject({ totalPaise: 118000, taxablePaise: 100000, gstPaise: 18000 });
  });
  it('adds GST on top for EXCLUSIVE: ₹1,000 -> ₹1,180', () => {
    expect(gstBreakdown(100000, 18, 'EXCLUSIVE')).toMatchObject({ totalPaise: 118000, taxablePaise: 100000, gstPaise: 18000 });
  });
  it('keeps total = taxable + GST when rounding', () => {
    const b = gstBreakdown(99999, 18, 'INCLUSIVE');
    expect(b.taxablePaise + b.gstPaise).toBe(99999);
  });
});
