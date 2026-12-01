/** Step 5c: dashboard IST split, dealer dues + follow-ups, GST & company settings. */
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { periodBlocks } from '../src/routes/dashboard.js';
import { companyStateCode, dealerStateCode, deriveFromGstin, splitGst } from '../src/services/company.js';
import { dealerDues } from '../src/services/dealerDues.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { signWebhook } from '../src/services/razorpay/index.js';
import { resetDb, seedPricing, userWithCookie, EXAMPLE_SKU_ID, HONDA_OEM_ID, bid } from './helpers.js';

const app = createApp();
registerAllJobHandlers();
const DAY = 86_400_000;

let admin = { id: '', cookie: '' };
let ops = { id: '', cookie: '' };
let accountant = { id: '', cookie: '' };
let dealerA = '';
let dealerB = '';

/** A booking with one SENT survey request created `ageDays` ago. */
async function pendingRequest(bookingId: string, dealerId: string, ageDays: number, amountPaise = 177000) {
  const createdAt = new Date(Date.now() - ageDays * DAY);
  await prisma.booking.create({
    data: { chargerSkuId: EXAMPLE_SKU_ID,
      oemId: HONDA_OEM_ID, oemBookingId: bookingId,
      dealerId,
      stages: {
        create: [
          { stage: 'SURVEY', status: 'PAUSE', amountPaise: BigInt(amountPaise), paymentRequests: { create: { channel: 'RAZORPAY_LINK', status: 'SENT', amountPaise: BigInt(amountPaise), sendCount: 1, createdAt, lastSentAt: createdAt } } },
          { stage: 'INSTALLATION_KIT', status: 'LOCKED', amountPaise: 5723000n },
        ],
      },
    },
  });
}

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  admin = await userWithCookie('ADMIN');
  ops = await userWithCookie('OPERATIONS');
  accountant = await userWithCookie('ACCOUNTANT');
  dealerA = (await prisma.dealer.create({ data: { name: 'Alpha Honda', dealerCode: 'A-1', emails: ['a@alpha.example'], state: 'Maharashtra', gstin: '27AABCA9012G1Z8' } })).id;
  dealerB = (await prisma.dealer.create({ data: { name: 'Beta Honda', dealerCode: 'B-1', emails: ['b@beta.example'], state: 'Karnataka', gstin: '29AABCD1234E1Z5' } })).id;
});

describe('dashboard today / this month (IST)', () => {
  it('puts 23:59 IST in yesterday and 00:01 IST in today; month starts on the 1st in IST', async () => {
    await pendingRequest('HND-DB-1', dealerA, 0);
    const stage = await prisma.bookingStage.findFirstOrThrow({ where: { booking: { oemBookingId: 'HND-DB-1' }, stage: 'SURVEY' } });
    const pay = (id: string, at: string) =>
      prisma.payment.create({ data: { bookingStageId: stage.id, channel: 'RAZORPAY_LINK', status: 'CAPTURED', amountPaise: 100000n, razorpayPaymentId: id, capturedAt: new Date(at) } });
    await pay('pay_may31_2359', '2030-05-31T18:29:00Z'); // 31 May 23:59 IST -> previous month
    await pay('pay_jun14_2359', '2030-06-14T18:29:00Z'); // 14 Jun 23:59 IST -> yesterday
    await pay('pay_jun15_0001', '2030-06-14T18:31:00Z'); // 15 Jun 00:01 IST -> today
    const b = await periodBlocks(new Date('2030-06-15T06:00:00Z')); // 15 Jun 11:30 IST
    expect(b.today.paymentsReceived).toEqual({ count: 1, amountPaise: 100000 });
    expect(b.thisMonth.paymentsReceived).toEqual({ count: 2, amountPaise: 200000 });
    expect(b.now.pending.count).toBe(1);
  });
});

describe('dealer dues', () => {
  it('totals match the open requests and land in the right ageing buckets', async () => {
    await pendingRequest('HND-AGE-3', dealerB, 3, 100000);
    await pendingRequest('HND-AGE-10', dealerB, 10, 200000);
    await pendingRequest('HND-AGE-20', dealerB, 20, 300000);
    await pendingRequest('HND-AGE-40', dealerB, 40, 400000);
    const r = await dealerDues({ page: 1, dealerId: dealerB });
    const row = r.items[0]!;
    expect(row).toMatchObject({ openRequests: 4, surveyPendingPaise: 1000000, kitPendingPaise: 0, totalPendingPaise: 1000000, oldestPendingDays: 40 });
    expect([row.age0to7Paise, row.age8to15Paise, row.age16to30Paise, row.age30plusPaise]).toEqual([100000, 200000, 300000, 400000]);

    const all = await dealerDues({ page: 1 });
    const sumOpen = await prisma.paymentRequest.aggregate({ where: { status: 'SENT' }, _sum: { amountPaise: true } });
    expect(all.totals.totalPendingPaise).toBe(Number(sumOpen._sum.amountPaise));
    expect(all.items[0]!.dealerId).toBe(dealerB); // highest pending first

    const bucket = await request(app).get('/api/v1/dealer-dues?ageing=30%2B').set('Cookie', ops.cookie);
    expect(bucket.body.items.map((i: { dealerId: string }) => i.dealerId)).toEqual([dealerB]);
  });

  it('a resend auto-logs a RESEND follow-up (with audit)', async () => {
    // Needs a real (mock-gateway) request so the resend can email.
    await request(app).post('/api/v1/bookings').set('Cookie', ops.cookie).send({ chargerSku: 'JOLT-LITE', bookingId: 'HND-RS-1', dealerId: dealerA }).expect(201);
    const sent = await request(app).post('/api/v1/bookings/HND-RS-1/stages/SURVEY/requests').set('Cookie', ops.cookie).send({ channel: 'RAZORPAY_LINK' });
    await request(app).post(`/api/v1/payment-requests/${sent.body.id}/resend`).set('Cookie', ops.cookie).expect(200);
    const f = await prisma.followUp.findFirstOrThrow({ where: { paymentRequestId: sent.body.id } });
    expect(f).toMatchObject({ type: 'RESEND', dealerId: dealerA, bookingId: await bid('HND-RS-1') });
    expect(await prisma.auditLog.count({ where: { action: 'FOLLOW_UP_LOGGED', entityId: f.id } })).toBe(1);
  });

  it('logs a manual follow-up; Accountant gets 403 on POST but can export the report', async () => {
    const ok = await request(app).post('/api/v1/follow-ups').set('Cookie', ops.cookie).send({ dealerId: dealerB, type: 'CALL', note: 'Called accounts team', nextFollowUpDate: '2030-01-01' });
    expect(ok.status).toBe(201);
    expect((await request(app).post('/api/v1/follow-ups').set('Cookie', accountant.cookie).send({ dealerId: dealerB, type: 'CALL', note: 'x x x' })).status).toBe(403);
    expect((await request(app).post('/api/v1/follow-ups').set('Cookie', ops.cookie).send({ dealerId: dealerB, type: 'RESEND', note: 'manual resend' })).status).toBe(400);

    const csv = await request(app).get('/api/v1/reports/dues/export.csv').set('Cookie', accountant.cookie);
    expect(csv.status).toBe(200);
    expect(csv.text).toMatch(/Beta Honda/);
    expect((await request(app).get('/api/v1/dealer-dues').set('Cookie', accountant.cookie)).status).toBe(403);

    const detail = await request(app).get(`/api/v1/dealers/${dealerB}/dues`).set('Cookie', ops.cookie);
    expect(detail.body.pending).toHaveLength(4);
    expect(detail.body.followUps[0]).toMatchObject({ type: 'CALL', nextFollowUpDate: '2030-01-01' });
  });
});

describe('GST & company settings', () => {
  it('validates the GSTIN and derives PAN and state', () => {
    expect(deriveFromGstin('29ABCDE1234F1Z5')).toEqual({ pan: 'ABCDE1234F', stateCode: '29', stateName: 'Karnataka' });
    expect(deriveFromGstin('29ABCDE1234F1Z')).toBeNull(); // 14 characters
    expect(deriveFromGstin('99ABCDE1234F1Z5')).toBeNull(); // not a state code
    expect(dealerStateCode({ gstin: '07AABCR5678F1Z2', state: 'Maharashtra' })).toBe('07'); // GSTIN wins over the state field
    expect(dealerStateCode({ gstin: null, state: 'Karnataka' })).toBe('29');
  });

  it('company details save with derived PAN/state; bad GSTIN or SAC is rejected; non-admin 403', async () => {
    const bad = await request(app).put('/api/v1/settings/company').set('Cookie', admin.cookie).send({ legalName: 'BrightBlu Charging Pvt Ltd', gstin: '29BAD', address: '1 MG Road', city: 'Bengaluru', pincode: '560001', email: 'a@b.in', phone: '9845000000' });
    expect(bad.status).toBe(400);
    const ok = await request(app).put('/api/v1/settings/company').set('Cookie', admin.cookie).send({ legalName: 'BrightBlu Charging Pvt Ltd', gstin: '29abcde1234f1z5', address: '1 MG Road', city: 'Bengaluru', pincode: '560001', email: 'a@b.in', phone: '9845000000' });
    expect(ok.status).toBe(200);
    expect(ok.body.company).toMatchObject({ gstin: '29ABCDE1234F1Z5', pan: 'ABCDE1234F', stateCode: '29', stateName: 'Karnataka' });
    expect(await prisma.settingsHistory.count({ where: { key: 'company' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'SETTINGS_UPDATED', entityId: 'company' } })).toBe(1);

    const gstBad = await request(app).put('/api/v1/settings/gst').set('Cookie', admin.cookie).send({ gstRate: 18, gstMode: 'INCLUSIVE', sac: { SURVEY: 'abc', INSTALLATION_KIT: '998719' }, lineDescription: { SURVEY: 'Site survey', INSTALLATION_KIT: 'Install kit' }, einvoicingApplicable: false });
    expect(gstBad.status).toBe(400);
    const gstOk = await request(app).put('/api/v1/settings/gst').set('Cookie', admin.cookie).send({ gstRate: 18, gstMode: 'INCLUSIVE', sac: { SURVEY: '998719', INSTALLATION_KIT: '998719' }, lineDescription: { SURVEY: 'Site survey', INSTALLATION_KIT: 'Install kit' }, einvoicingApplicable: true });
    expect(gstOk.status).toBe(200);
    expect((await request(app).put('/api/v1/settings/gst').set('Cookie', ops.cookie).send({})).status).toBe(403);
  });

  it('CGST/SGST vs IGST uses the company state from settings', async () => {
    expect(await companyStateCode()).toBe('29'); // set by the previous test (Karnataka)
    expect(splitGst(27000, dealerStateCode({ gstin: '29AABCD1234E1Z5', state: null }), '29')).toEqual({ cgstPaise: 13500, sgstPaise: 13500, igstPaise: 0 });

    // End to end: a Maharashtra dealer is now inter-state -> IGST on the invoice.
    await request(app).post('/api/v1/bookings').set('Cookie', ops.cookie).send({ chargerSku: 'JOLT-LITE', bookingId: 'HND-GST-1', dealerId: dealerA }).expect(201);
    const r = await request(app).post('/api/v1/bookings/HND-GST-1/stages/SURVEY/requests').set('Cookie', ops.cookie).send({ channel: 'RAZORPAY_LINK' });
    const req = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: r.body.id } });
    const raw = JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: req.razorpayLinkId } }, payment: { entity: { id: 'pay_gst1', amount: 177000 } } } });
    await request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', signWebhook(raw, 'test_webhook_secret')).set('X-Razorpay-Event-Id', 'evt_gst1').send(raw).expect(200);
    await runDueJobs();
    const inv = await prisma.invoice.findFirstOrThrow({ where: { payment: { razorpayPaymentId: 'pay_gst1' } } });
    expect([Number(inv.cgstPaise), Number(inv.sgstPaise), Number(inv.igstPaise)]).toEqual([0, 0, 27000]);
  });
});
