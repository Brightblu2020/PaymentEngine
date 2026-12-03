/**
 * Step 5g end to end (mock Razorpay, JSON email): the Admin sets up and unlocks Hyundai through the API,
 * adds its own dealer (same company as a Honda dealer) and an SKU, sets prices, and a Hyundai booking goes through survey and
 * kit payments, invoices under Hyundai, receipts and a refund. Honda keeps working beside it.
 */
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { financialYear } from '../src/lib/fy.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { signWebhook } from '../src/services/razorpay/index.js';
import { createDealer, EXAMPLE_SKU_ID, HONDA_OEM_ID, resetDb, seedPricing, userWithCookie, ZOHO_ITEMS } from './helpers.js';

const app = createApp();
registerAllJobHandlers();
const U: Record<string, { id: string; cookie: string }> = {};
let dealerId = ''; // Honda dealer
let hyDealerId = '';
let hy = '';
let booking = { id: '', publicId: '' };
const FY = financialYear(new Date());

const as = (who: string) => U[who]!.cookie;
const webhook = (body: object) => {
  const raw = JSON.stringify(body);
  return request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', signWebhook(raw, 'test_webhook_secret')).set('X-Razorpay-Event-Id', `evt_${Math.random().toString(36).slice(2)}`).send(raw);
};
/** Sends a link for the stage, pays it through the webhook and runs the jobs (invoice, PDF, receipt). */
async function payStage(publicId: string, stage: 'SURVEY' | 'INSTALLATION_KIT', payId: string) {
  const send = await request(app).post(`/api/v1/bookings/${publicId}/stages/${stage}/requests`).set('Cookie', as('OPS')).send({});
  expect(send.status).toBe(201);
  const req = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: send.body.id } });
  const paid = await webhook({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: req.razorpayLinkId } }, payment: { entity: { id: payId, amount: Number(req.amountPaise), method: 'upi' } } } });
  expect(paid.body.outcome).toBe('captured');
  await runDueJobs();
  await runDueJobs();
  return { req, payment: await prisma.payment.findUniqueOrThrow({ where: { razorpayPaymentId: payId }, include: { zohoDocuments: { where: { type: 'INVOICE' } } } }) };
}

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  U.ADMIN = await userWithCookie('ADMIN');
  U.MANAGER = await userWithCookie('MANAGER');
  U.OPS = await userWithCookie('OPERATIONS');
  // An existing Honda dealer (same company will also sell Hyundai).
  dealerId = (await createDealer({ name: 'Pune Auto World', emails: ['accounts@puneauto.example'], state: 'Maharashtra', gstin: '27AABCP1234F1Z5', pincode: '411001', billingAddress: '1 FC Road' }, 'HND-PUN-7')).id;
});

describe('Hyundai, end to end', () => {
  it('the Admin creates, sets up and unlocks Hyundai', async () => {
    const created = await request(app).post('/api/v1/oems').set('Cookie', as('ADMIN')).send({ name: 'Hyundai', code: 'HYUNDAI', invoiceClientCode: 'HY', supportContact: 'hyundai@brightblu.test' });
    expect(created.status).toBe(201);
    hy = created.body.id;
    const d = await request(app).post('/api/v1/dealer-master').set('Cookie', as('ADMIN')).send({ oemId: hy, dealerCode: 'HYN-PUN-1', name: 'Pune Auto World', emails: ['accounts@puneauto.example'], state: 'Maharashtra', gstin: '27AABCP1234F1Z5', pincode: '411001', billingAddress: '1 FC Road' });
    expect(d.status).toBe(201);
    hyDealerId = d.body.id;
    // Payment requests need the dealer's Zoho contact (Step 6a): "Sync with Zoho" in OEM settings → Dealers.
    const sync = await request(app).post(`/api/v1/oems/${hy}/dealers/zoho-sync`).set('Cookie', as('ADMIN')).send({});
    expect(sync.body).toMatchObject({ total: 1, synced: 1, failed: 0 });
    await request(app).post(`/api/v1/oems/${hy}/charger-skus`).set('Cookie', as('ADMIN')).send({ chargerSkuIds: [EXAMPLE_SKU_ID] }).expect(201);
    await request(app).put(`/api/v1/oems/${hy}/pricing`).set('Cookie', as('ADMIN')).send({ surveyAmountPaise: 236000, kitAmountPaise: 6490000, gstMode: 'INCLUSIVE', ...ZOHO_ITEMS }).expect(200);
    const unlocked = await request(app).post(`/api/v1/oems/${hy}/unlock`).set('Cookie', as('ADMIN'));
    expect(unlocked.body.status).toBe('ACTIVE');
    expect(await prisma.dealer.count()).toBe(2); // one dealer row per OEM, same GSTIN
  });

  it('a Hyundai booking uses Hyundai\'s dealer code and prices', async () => {
    const r = await request(app).post('/api/v1/bookings').set('Cookie', as('OPS')).send({ bookingId: 'HY-2026-0001', oemId: hy, dealerId: hyDealerId, chargerSku: 'JOLT-LITE', customerName: 'Asha Patil' });
    expect(r.status).toBe(201);
    booking = { id: r.body.id, publicId: r.body.publicId };
    const d = await request(app).get(`/api/v1/bookings/${booking.publicId}`).set('Cookie', as('OPS'));
    expect(d.body.oem).toMatchObject({ name: 'Hyundai', status: 'ACTIVE' });
    expect(d.body.dealer.dealerCode).toBe('HYN-PUN-1');
    expect(d.body.stages.map((s: { amountPaise: number }) => s.amountPaise)).toEqual([236000, 6490000]);
  });

  it('survey and kit payments create Hyundai invoices and same-thread receipts', async () => {
    const survey = await payStage(booking.publicId, 'SURVEY', 'pay_hy_survey');
    expect(survey.req.referenceId).toBe(`${booking.publicId}-SURVEY-1`);
    expect(survey.payment.zohoDocuments).toHaveLength(1);
    expect(survey.payment.zohoDocuments[0]).toMatchObject({ oemId: hy, zohoNumber: expect.stringMatching(/^INV-\d{5}$/) });
    const kit = await payStage(booking.publicId, 'INSTALLATION_KIT', 'pay_hy_kit');
    expect(kit.payment.zohoDocuments).toHaveLength(1);
    expect(kit.payment.zohoDocuments[0]).toMatchObject({ oemId: hy, zohoNumber: expect.stringMatching(/^INV-\d{5}$/) });
    expect(kit.payment.zohoDocuments[0]?.pdfPath).toMatch(new RegExp(`^zoho/invoice/${FY}/.+\\.pdf$`));

    const stages = await prisma.bookingStage.findMany({ where: { bookingId: booking.id }, orderBy: { stage: 'asc' } });
    expect(stages.map((s) => s.status)).toEqual(['INITIATE_SURVEY', 'INITIATE_INSTALLATION']);
    const receipts = await prisma.emailLog.findMany({ where: { bookingId: booking.id, template: 'RECEIPT', status: 'SENT' } });
    expect(receipts).toHaveLength(2);
    // One thread per booking: every Hyundai email is a reply in it.
    const thread = await prisma.emailLog.findMany({ where: { bookingId: booking.id, status: 'SENT' }, orderBy: { createdAt: 'asc' } });
    expect(thread.slice(1).every((m) => !!m.inReplyTo)).toBe(true);
  });

  it('a kit refund is requested, approved and processed (Hyundai stays separate from Honda)', async () => {
    const kitPay = await prisma.payment.findUniqueOrThrow({ where: { razorpayPaymentId: 'pay_hy_kit' } });
    const req = await request(app).post(`/api/v1/payments/${kitPay.id}/refunds`).set('Cookie', as('OPS')).send({ amountPaise: 6490000, reason: 'Customer cancelled the installation' });
    expect(req.status).toBe(201);
    const ok = await request(app).post(`/api/v1/refunds/${req.body.id}/approve`).set('Cookie', as('MANAGER')).send({});
    expect(ok.body.status).toBe('PROCESSING');
    const refund = await prisma.refund.findUniqueOrThrow({ where: { id: req.body.id } });
    const done = await webhook({ event: 'refund.processed', payload: { refund: { entity: { id: refund.razorpayRefundId, payment_id: 'pay_hy_kit', amount: 6490000, status: 'processed' } } } });
    expect(done.body.outcome).toBe('refund_processed');
    await runDueJobs();
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: kitPay.id } })).status).toBe('REFUNDED');
    expect(await prisma.emailLog.count({ where: { bookingId: booking.id, template: 'REFUND_PROCESSED', status: 'SENT' } })).toBe(1);
  });

  it('Honda keeps its own invoices beside Hyundai', async () => {
    const r = await request(app).post('/api/v1/bookings').set('Cookie', as('OPS')).send({ bookingId: 'HY-2026-0001', oemId: HONDA_OEM_ID, dealerId, chargerSku: 'JOLT-LITE' });
    expect(r.status).toBe(201); // same OEM booking ID, different OEM
    const hd = await payStage(r.body.publicId, 'SURVEY', 'pay_hd_survey');
    expect(hd.payment.zohoDocuments[0]).toMatchObject({ oemId: HONDA_OEM_ID, zohoNumber: expect.stringMatching(/^INV-\d{5}$/) });
    expect(Number(hd.req.amountPaise)).toBe(177000); // Honda's price
    // One invoice per paid allocation, each under its own OEM.
    expect(await prisma.zohoDocument.count({ where: { type: 'INVOICE', oemId: HONDA_OEM_ID } })).toBe(1);
    expect(await prisma.zohoDocument.count({ where: { type: 'INVOICE', oemId: hy } })).toBe(2);
  });
});
