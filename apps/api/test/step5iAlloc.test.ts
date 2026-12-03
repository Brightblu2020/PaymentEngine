/**
 * Step 5i phase B: payment allocations. A link payment gets one allocation; a payment covering several
 * requests (the bulk-payment shape) gets one allocation per request, one invoice each, and refunds per
 * allocation that only touch that allocation's stage.
 */
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { createInvoiceForPayment, INVOICE_OF_ALLOCATION } from '../src/services/invoices.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { applyAllocation } from '../src/services/payments.js';
import { signWebhook } from '../src/services/razorpay/index.js';
import { createDealer, HONDA_OEM_ID, resetDb, seedPricing, userWithCookie } from './helpers.js';

const app = createApp();
registerAllJobHandlers();
const U: Record<string, { id: string; cookie: string }> = {};
let dealerId = '';
const webhook = (body: object) => {
  const raw = JSON.stringify(body);
  return request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', signWebhook(raw, 'test_webhook_secret')).set('X-Razorpay-Event-Id', `evt_${Math.random().toString(36).slice(2)}`).send(raw);
};
async function bookingWithSentSurvey(id: string) {
  const b = await request(app).post('/api/v1/bookings').set('Cookie', U.OPERATIONS!.cookie).send({ bookingId: id, oemId: HONDA_OEM_ID, dealerId, chargerSku: 'JOLT-LITE' });
  expect(b.status).toBe(201);
  const send = await request(app).post(`/api/v1/bookings/${b.body.publicId}/stages/SURVEY/requests`).set('Cookie', U.OPERATIONS!.cookie).send({});
  expect(send.status).toBe(201);
  return { bookingId: b.body.id as string, publicId: b.body.publicId as string, request: await prisma.paymentRequest.findUniqueOrThrow({ where: { id: send.body.id } }) };
}

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  for (const role of ['ADMIN', 'MANAGER', 'OPERATIONS'] as const) U[role] = await userWithCookie(role);
  dealerId = (await createDealer({ name: 'Alloc Motors', emails: ['acc@alloc.example'], state: 'Maharashtra', gstin: '27AABCL1234F1Z5' }, 'AL-1')).id;
});

describe('link payment', () => {
  it('gets one allocation; invoice and receipt jobs work per allocation', async () => {
    const a = await bookingWithSentSurvey('ALLOC-LINK-1');
    await webhook({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: a.request.razorpayLinkId } }, payment: { entity: { id: 'pay_alloc_link', amount: Number(a.request.amountPaise), method: 'upi' } } } });
    await runDueJobs();
    await runDueJobs();
    const pay = await prisma.payment.findUniqueOrThrow({ where: { razorpayPaymentId: 'pay_alloc_link' }, include: { allocations: { include: { zohoDocuments: INVOICE_OF_ALLOCATION } } } });
    expect(pay.allocations).toHaveLength(1);
    const alloc = pay.allocations[0]!;
    expect(alloc).toMatchObject({ paymentRequestId: a.request.id, amountPaise: a.request.amountPaise });
    expect(alloc.zohoDocuments[0]?.paymentId).toBe(pay.id);
    expect(alloc.zohoDocuments[0]?.pdfPath).toMatch(/\.pdf$/);
    expect(await prisma.job.count({ where: { type: 'CREATE_INVOICE', refId: alloc.id } })).toBe(1);
    // A job queued before Step 5i (ref = payment id) still finds the allocation, and stays idempotent.
    await createInvoiceForPayment(pay.id);
    expect(await prisma.zohoDocument.count({ where: { type: 'INVOICE', paymentId: pay.id } })).toBe(1);
  });
});

describe('one payment for several requests', () => {
  let paymentId = '';
  let first: Awaited<ReturnType<typeof bookingWithSentSurvey>>;
  let second: Awaited<ReturnType<typeof bookingWithSentSurvey>>;

  it('applies one allocation per request: stages move on, one invoice each', async () => {
    first = await bookingWithSentSurvey('ALLOC-BULK-1');
    second = await bookingWithSentSurvey('ALLOC-BULK-2');
    const total = first.request.amountPaise + second.request.amountPaise;
    paymentId = await prisma.$transaction(async (tx) => {
      const p = await tx.payment.create({ data: { channel: 'RAZORPAY_LINK', status: 'CAPTURED', amountPaise: total, razorpayPaymentId: 'pay_alloc_bulk', capturedAt: new Date() } });
      for (const r of [first.request, second.request]) expect(await applyAllocation(tx, { paymentId: p.id, requestId: r.id, amountPaise: r.amountPaise, capturedAt: new Date() })).toBe('applied');
      return p.id;
    });
    await runDueJobs();
    await runDueJobs();
    const stages = await prisma.bookingStage.findMany({ where: { bookingId: { in: [first.bookingId, second.bookingId] } }, orderBy: [{ bookingId: 'asc' }, { stage: 'asc' }] });
    expect(stages.filter((s) => s.stage === 'SURVEY').every((s) => s.status === 'INITIATE_SURVEY')).toBe(true);
    expect(stages.filter((s) => s.stage === 'INSTALLATION_KIT').every((s) => s.status === 'KIT_PAYMENT_PENDING')).toBe(true);
    const invoices = await prisma.zohoDocument.findMany({ where: { type: 'INVOICE', paymentId }, orderBy: { createdAt: 'asc' } });
    expect(invoices).toHaveLength(2);
    expect(new Set(invoices.map((i) => i.paymentAllocationId)).size).toBe(2);
    expect(invoices.map((i) => Number(i.amountPaise)).sort((x, y) => x - y)).toEqual([Number(first.request.amountPaise), Number(second.request.amountPaise)].sort((x, y) => x - y));
    // Each receipt goes in its own booking's thread.
    for (const b of [first, second]) expect(await prisma.emailLog.count({ where: { bookingId: b.bookingId, template: 'RECEIPT', status: 'SENT' } })).toBe(1);
  });

  it('a refund needs the allocation and is limited to it; processing touches only that stage', async () => {
    const amount = Number(first.request.amountPaise);
    const noAlloc = await request(app).post(`/api/v1/payments/${paymentId}/refunds`).set('Cookie', U.OPERATIONS!.cookie).send({ amountPaise: amount, reason: 'Customer cancelled' });
    expect(noAlloc.status).toBe(422);
    expect(noAlloc.body.error.code).toBe('ALLOCATION_REQUIRED');
    const alloc = await prisma.paymentAllocation.findFirstOrThrow({ where: { paymentId, paymentRequestId: first.request.id } });
    const tooMuch = await request(app).post(`/api/v1/payments/${paymentId}/refunds`).set('Cookie', U.OPERATIONS!.cookie).send({ amountPaise: amount * 2, reason: 'Customer cancelled', allocationId: alloc.id });
    expect(tooMuch.body.error.code).toBe('AMOUNT_TOO_HIGH');
    const bal = await request(app).get(`/api/v1/payments/${paymentId}/refundable?allocationId=${alloc.id}`).set('Cookie', U.OPERATIONS!.cookie);
    expect(bal.body.balancePaise).toBe(amount);

    const r = await request(app).post(`/api/v1/payments/${paymentId}/refunds`).set('Cookie', U.OPERATIONS!.cookie).send({ amountPaise: amount, reason: 'Customer cancelled', allocationId: alloc.id });
    expect(r.status).toBe(201);
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: r.body.id } })).allocationId).toBe(alloc.id);
    await request(app).post(`/api/v1/refunds/${r.body.id}/approve`).set('Cookie', U.MANAGER!.cookie).send({}).expect(200);
    const refund = await prisma.refund.findUniqueOrThrow({ where: { id: r.body.id } });
    const done = await webhook({ event: 'refund.processed', payload: { refund: { entity: { id: refund.razorpayRefundId, payment_id: 'pay_alloc_bulk', amount, status: 'processed' } } } });
    expect(done.body.outcome).toBe('refund_processed');

    expect((await prisma.paymentAllocation.findUniqueOrThrow({ where: { id: alloc.id } })).amountRefundedPaise).toBe(BigInt(amount));
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe('PARTIALLY_REFUNDED');
    const firstStages = await prisma.bookingStage.findMany({ where: { bookingId: first.bookingId }, orderBy: { stage: 'asc' } });
    expect(firstStages.map((s) => s.status)).toEqual(['PAUSE', 'LOCKED']); // survey refunded, kit locked again
    const secondSurvey = await prisma.bookingStage.findFirstOrThrow({ where: { bookingId: second.bookingId, stage: 'SURVEY' } });
    expect(secondSurvey.status).toBe('INITIATE_SURVEY'); // the other request in the same payment is untouched
    // The second allocation can still be refunded on its own (a second partial refund on the same payment).
    const alloc2 = await prisma.paymentAllocation.findFirstOrThrow({ where: { paymentId, paymentRequestId: second.request.id } });
    const r2 = await request(app).post(`/api/v1/payments/${paymentId}/refunds`).set('Cookie', U.OPERATIONS!.cookie).send({ amountPaise: Number(second.request.amountPaise), reason: 'Dealer asked', allocationId: alloc2.id });
    expect(r2.status).toBe(201);
  });
});
