/**
 * Step 5i phase C: dealer bulk payment. 19 open requests → one Razorpay Order → on order.paid: 19
 * allocations, 19 requests PAID, 19 invoices (booking's OEM series) and 19 receipts, each in its own
 * booking thread; individual links cancelled. Plus conflicts (excess + automatic refund request), expiry,
 * one active batch per request, and refunds per allocation.
 */
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { expireBatch } from '../src/services/paymentBatches.js';
import { signWebhook } from '../src/services/razorpay/index.js';
import { createDealer, HONDA_OEM_ID, resetDb, seedPricing, userWithCookie } from './helpers.js';

const app = createApp();
registerAllJobHandlers();
const U: Record<string, { id: string; cookie: string }> = {};
let aarya = '';
let dealerCookie = '';
let otherDealerCookie = '';
const SURVEY = 177000;
type Sent = { bookingId: string; publicId: string; requestId: string; linkId: string };
const webhook = (body: object) => {
  const raw = JSON.stringify(body);
  return request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', signWebhook(raw, 'test_webhook_secret')).set('X-Razorpay-Event-Id', `evt_${Math.random().toString(36).slice(2)}`).send(raw);
};
const orderPaid = (orderId: string, payId: string, amount: number) => webhook({ event: 'order.paid', payload: { order: { entity: { id: orderId } }, payment: { entity: { id: payId, amount, order_id: orderId, method: 'upi', status: 'captured' } } } });
async function sentSurvey(id: string, dealerId = aarya): Promise<Sent> {
  const b = await request(app).post('/api/v1/bookings').set('Cookie', U.OPERATIONS!.cookie).send({ bookingId: id, oemId: HONDA_OEM_ID, dealerId, chargerSku: 'JOLT-LITE' });
  expect(b.status).toBe(201);
  const s = await request(app).post(`/api/v1/bookings/${b.body.publicId}/stages/SURVEY/requests`).set('Cookie', U.OPERATIONS!.cookie).send({});
  expect(s.status).toBe(201);
  const r = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: s.body.id } });
  return { bookingId: b.body.id, publicId: b.body.publicId, requestId: r.id, linkId: r.razorpayLinkId! };
}
const pay = (cookie: string, list: Sent[], amount = SURVEY) => request(app).post('/api/v1/dealer/payment-batches').set('Cookie', cookie).send({ items: list.map((s) => ({ requestId: s.requestId, amountPaise: amount })) });
async function dealerUser(dealerId: string, email: string) {
  const u = await prisma.user.create({ data: { email, name: email, role: 'DEALER_USER', orgType: 'DEALER', oemId: HONDA_OEM_ID, dealerId } });
  return `bb_session=${jwt.sign({ role: 'DEALER_USER' }, process.env.JWT_SECRET!, { subject: u.id, expiresIn: 600 })}`;
}

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  for (const role of ['ADMIN', 'MANAGER', 'OPERATIONS', 'ACCOUNTANT'] as const) U[role] = await userWithCookie(role);
  aarya = (await createDealer({ name: 'Aarya Honda', emails: ['acc@aarya.example'], state: 'Maharashtra', gstin: '27AAACA1111K1Z7' }, 'HND-PUN-01')).id;
  const other = (await createDealer({ name: 'Other Honda', emails: ['acc@other.example'], state: 'Maharashtra', gstin: '27AAACO2222K1ZN' }, 'HND-OTH-01')).id;
  dealerCookie = await dealerUser(aarya, 'dealer.aarya@test.local');
  otherDealerCookie = await dealerUser(other, 'dealer.other@test.local');
}, 60_000);

describe('bulk payment of 19 requests', () => {
  let list: Sent[] = [];
  let batch = { id: '', orderId: '', total: 0 };

  it('creates one order for the total; items are re-checked', async () => {
    list = [];
    for (let i = 1; i <= 19; i++) list.push(await sentSurvey(`AARYA-${1000 + i}`));
    expect((await pay(dealerCookie, [list[0]!], SURVEY + 1)).body.error.details.problems[0].reason).toBe('AMOUNT_CHANGED');
    expect((await pay(otherDealerCookie, [list[0]!])).body.error.details.problems[0].reason).toBe('NOT_FOUND');
    const r = await pay(dealerCookie, list);
    expect(r.status).toBe(201);
    expect(r.body.batch).toMatchObject({ status: 'CREATED', itemCount: 19, totalPaise: 19 * SURVEY, publicId: expect.stringMatching(/^BTCH-[A-Z0-9]{12}$/) });
    expect(r.body.checkout).toMatchObject({ mode: 'mock', orderId: expect.stringMatching(/^order_/), amountPaise: 19 * SURVEY, currency: 'INR' });
    batch = { id: r.body.batch.id, orderId: r.body.checkout.orderId, total: 19 * SURVEY };
    // An item can't be in two active batches.
    const again = await pay(dealerCookie, [list[3]!]);
    expect(again.status).toBe(409);
    expect(again.body.error.details.problems).toEqual([{ requestId: list[3]!.requestId, reason: 'PAYMENT_IN_PROGRESS' }]);
    // Staff and other dealers: the batch list is staff-only; another dealer cannot see it.
    expect((await request(app).get(`/api/v1/dealer/payment-batches/${batch.id}`).set('Cookie', otherDealerCookie)).status).toBe(404);
    expect((await request(app).get('/api/v1/payment-batches').set('Cookie', U.OPERATIONS!.cookie)).status).toBe(403);
    expect((await request(app).get('/api/v1/payment-batches').set('Cookie', U.ACCOUNTANT!.cookie)).body.items).toHaveLength(1);
  }, 60_000);

  it('order.paid: 19 allocations, 19 PAID requests, 19 invoices and 19 receipts in their own threads', async () => {
    const paid = await orderPaid(batch.orderId, 'pay_bulk_19', batch.total);
    expect(paid.body.outcome).toBe('batch_paid');
    // The second event for the same payment is a no-op.
    expect((await webhook({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_bulk_19', amount: batch.total, order_id: batch.orderId, status: 'captured' } } } })).body.outcome).toBe('duplicate_payment');
    for (let i = 0; i < 4; i++) await runDueJobs();

    const payment = await prisma.payment.findUniqueOrThrow({ where: { razorpayPaymentId: 'pay_bulk_19' }, include: { allocations: true, zohoDocuments: { where: { type: 'INVOICE' } } } });
    expect(payment).toMatchObject({ channel: 'RAZORPAY_ORDER', bookingStageId: null });
    expect(payment.allocations).toHaveLength(19);
    expect(payment.zohoDocuments).toHaveLength(19);
    expect(new Set(payment.zohoDocuments.map((i) => i.paymentAllocationId)).size).toBe(19); // one invoice per allocation
    expect(payment.zohoDocuments.every((i) => i.oemId === HONDA_OEM_ID && /^INV-\d{5}$/.test(i.zohoNumber ?? ''))).toBe(true);
    // Step 6c: one Zoho customer payment per invoice, each with the same Razorpay payment ID.
    const entries = await prisma.zohoDocument.findMany({ where: { type: 'CUSTOMER_PAYMENT', paymentId: payment.id } });
    expect(entries).toHaveLength(19);
    expect(new Set(entries.map((e) => e.parentDocumentId)).size).toBe(19);
    expect(entries.every((e) => e.referenceNumber === 'pay_bulk_19')).toBe(true);
    const reqs = await prisma.paymentRequest.findMany({ where: { id: { in: list.map((l) => l.requestId) } } });
    expect(reqs.every((r) => r.status === 'PAID')).toBe(true);
    const stages = await prisma.bookingStage.findMany({ where: { bookingId: { in: list.map((l) => l.bookingId) } } });
    expect(stages.filter((s) => s.stage === 'SURVEY').every((s) => s.status === 'INITIATE_SURVEY')).toBe(true);
    expect(stages.filter((s) => s.stage === 'INSTALLATION_KIT').every((s) => s.status === 'KIT_PAYMENT_PENDING')).toBe(true);
    for (const l of list) {
      const receipts = await prisma.emailLog.findMany({ where: { bookingId: l.bookingId, template: 'RECEIPT', status: 'SENT' } });
      expect(receipts).toHaveLength(1);
      expect(receipts[0]!.inReplyTo).not.toBeNull(); // a reply in the booking's own thread (the link email started it)
    }
    // Each item's own link is cancelled at Razorpay; no cancellation email.
    expect(await prisma.job.count({ where: { type: 'CANCEL_GATEWAY_REQUEST', refId: { in: list.map((l) => l.requestId) }, status: 'DONE' } })).toBe(19);
    expect(await prisma.emailLog.count({ where: { bookingId: { in: list.map((l) => l.bookingId) }, template: 'PAYMENT_CANCELLED' } })).toBe(0);
    const b = await prisma.paymentBatch.findUniqueOrThrow({ where: { id: batch.id }, include: { items: true } });
    expect(b).toMatchObject({ status: 'PAID', paymentId: payment.id });
    expect(b.items.every((i) => i.status === 'APPLIED' && i.allocationId)).toBe(true);
    const detail = await request(app).get(`/api/v1/bookings/${list[0]!.publicId}`).set('Cookie', U.OPERATIONS!.cookie);
    const surveyPay = detail.body.stages.find((s: { stage: string }) => s.stage === 'SURVEY').payments[0];
    expect(surveyPay).toMatchObject({ amountPaise: SURVEY, paymentTotalPaise: batch.total, batch: { publicId: expect.stringMatching(/^BTCH-/) } });
    expect(surveyPay.invoice.invoiceNumber).toMatch(/^INV-\d{5}$/);
  }, 60_000);

  it('a refund on one allocation is limited to that allocation', async () => {
    const payment = await prisma.payment.findUniqueOrThrow({ where: { razorpayPaymentId: 'pay_bulk_19' } });
    const alloc = await prisma.paymentAllocation.findFirstOrThrow({ where: { paymentId: payment.id, paymentRequestId: list[5]!.requestId } });
    const tooMuch = await request(app).post(`/api/v1/payments/${payment.id}/refunds`).set('Cookie', U.OPERATIONS!.cookie).send({ amountPaise: SURVEY * 2, reason: 'Customer cancelled', allocationId: alloc.id });
    expect(tooMuch.body.error.code).toBe('AMOUNT_TOO_HIGH');
    const ok = await request(app).post(`/api/v1/payments/${payment.id}/refunds`).set('Cookie', U.OPERATIONS!.cookie).send({ amountPaise: SURVEY, reason: 'Customer cancelled', allocationId: alloc.id });
    expect(ok.status).toBe(201);
  });
});

describe('conflicts and expiry', () => {
  it('an item already paid by its link becomes EXCESS with an automatic refund request', async () => {
    const a = await sentSurvey('AARYA-2001');
    const b = await sentSurvey('AARYA-2002');
    const r = await pay(dealerCookie, [a, b]);
    expect(r.status).toBe(201);
    // The dealer's accountant also paid `a` by its own link before the bulk payment captured.
    const linkPaid = await webhook({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: a.linkId } }, payment: { entity: { id: 'pay_link_a', amount: SURVEY, method: 'upi' } } } });
    expect(linkPaid.body.outcome).toBe('captured');
    const paid = await orderPaid(r.body.checkout.orderId, 'pay_bulk_conflict', 2 * SURVEY);
    expect(paid.body.outcome).toBe('batch_partially_applied');

    const batch = await prisma.paymentBatch.findUniqueOrThrow({ where: { id: r.body.batch.id }, include: { items: true, payment: { include: { allocations: true, refunds: true } } } });
    expect(batch).toMatchObject({ status: 'PARTIALLY_APPLIED', excessPaise: BigInt(SURVEY) });
    expect(batch.items.find((i) => i.paymentRequestId === a.requestId)!.status).toBe('EXCESS');
    expect(batch.payment!.allocations).toHaveLength(1);
    expect(batch.payment!.refunds).toHaveLength(1);
    expect(batch.payment!.refunds[0]).toMatchObject({ status: 'REQUESTED', allocationId: null, amountPaise: BigInt(SURVEY), reason: expect.stringContaining('Already paid via link') });
    const staff = await request(app).get(`/api/v1/payment-batches/${batch.publicId}`).set('Cookie', U.MANAGER!.cookie);
    expect(staff.body.items.map((i: { status: string }) => i.status).sort()).toEqual(['APPLIED', 'EXCESS']);
    expect((await request(app).get('/api/v1/dashboard').set('Cookie', U.ADMIN!.cookie)).body.now.bulkExcessNotRefunded).toEqual({ count: 1, amountPaise: SURVEY });

    // The excess refund goes through normal approval; when processed, the dashboard flag clears.
    const refund = batch.payment!.refunds[0]!;
    await request(app).post(`/api/v1/refunds/${refund.id}/approve`).set('Cookie', U.MANAGER!.cookie).send({}).expect(200);
    const sentRefund = await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    const done = await webhook({ event: 'refund.processed', payload: { refund: { entity: { id: sentRefund.razorpayRefundId, payment_id: 'pay_bulk_conflict', amount: SURVEY, status: 'processed' } } } });
    expect(done.body.outcome).toBe('refund_processed');
    expect((await request(app).get('/api/v1/dashboard').set('Cookie', U.ADMIN!.cookie)).body.now.bulkExcessNotRefunded).toEqual({ count: 0, amountPaise: 0 });
  });

  it('an unpaid batch expires after 30 minutes and frees its items', async () => {
    const c = await sentSurvey('AARYA-3001');
    const r = await pay(dealerCookie, [c]);
    expect((await pay(dealerCookie, [c])).status).toBe(409);
    await prisma.paymentBatch.update({ where: { id: r.body.batch.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expireBatch(r.body.batch.id);
    const expired = await prisma.paymentBatch.findUniqueOrThrow({ where: { id: r.body.batch.id }, include: { items: true } });
    expect(expired.status).toBe('EXPIRED');
    expect(expired.items[0]!.status).toBe('RELEASED');
    const again = await pay(dealerCookie, [c]);
    expect(again.status).toBe(201);
    // Mock mode: the portal's "simulate" stands in for Checkout + webhook.
    const sim = await request(app).post(`/api/v1/dealer/payment-batches/${again.body.batch.id}/simulate`).set('Cookie', dealerCookie).send({ outcome: 'success' });
    expect(sim.body.outcome).toBe('batch_paid');
    expect((await request(app).get(`/api/v1/dealer/payment-batches/${again.body.batch.id}`).set('Cookie', dealerCookie)).body.status).toBe('PAID');
  });
});
