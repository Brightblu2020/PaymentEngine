/**
 * Step 3 integration tests (test DB, mock Razorpay, JSON email transport).
 * Flow: request -> webhook -> stage moves -> jobs (invoice, PDF, receipt) -> refund.
 */
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { financialYear, formatInvoiceNumber, nextInvoiceNumber } from '../src/services/invoiceNumber.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { signWebhook } from '../src/services/razorpay/index.js';
import { splitGst } from '../src/services/company.js';
import { resetDb, seedPricing, userWithCookie } from './helpers.js';

const app = createApp();
registerAllJobHandlers();

const U: Record<string, { id: string; cookie: string }> = {};
const BOOKING = 'HND-P-1';
let surveyLinkId = '';
let surveyQrId = '';

const webhook = (body: object, opts: { eventId?: string; secret?: string } = {}) => {
  const raw = JSON.stringify(body);
  return request(app)
    .post('/api/v1/webhooks/razorpay')
    .set('Content-Type', 'application/json')
    .set('X-Razorpay-Signature', signWebhook(raw, opts.secret ?? 'test_webhook_secret'))
    .set('X-Razorpay-Event-Id', opts.eventId ?? `evt_${Math.random().toString(36).slice(2)}`)
    .send(raw);
};

const linkPaid = (linkId: string, payId: string, amount: number) => ({
  event: 'payment_link.paid',
  payload: { payment_link: { entity: { id: linkId } }, payment: { entity: { id: payId, amount, method: 'upi', created_at: Math.floor(Date.now() / 1000) } } },
});

const stages = async () => {
  const rows = await prisma.bookingStage.findMany({ where: { bookingId: BOOKING } });
  return { survey: rows.find((r) => r.stage === 'SURVEY')!, kit: rows.find((r) => r.stage === 'INSTALLATION_KIT')! };
};

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  for (const role of ['ADMIN', 'MANAGER', 'OPERATIONS', 'ACCOUNTANT'] as const) U[role] = await userWithCookie(role);
  U.MANAGER2 = await userWithCookie('MANAGER', 'manager2@test.local');
  const dealer = await prisma.dealer.create({ data: { name: 'Arya Honda Mumbai', dealerCode: 'P-01', emails: ['accounts@arya.example'], state: 'Maharashtra', gstin: '27AABCA9012G1Z8' } });
  const res = await request(app)
    .post('/api/v1/bookings')
    .set('Cookie', U.OPERATIONS!.cookie)
    .send({ bookingId: BOOKING, customerName: 'Neha K', phone: '9820022233', email: 'neha@example.com', address: '1 Road', city: 'Pune', state: 'Maharashtra', pincode: '411001', carModel: 'Honda Elevate EV', dealerId: dealer.id });
  expect(res.status).toBe(201);
});

describe('payment requests', () => {
  it('refuses a kit request while the survey is unpaid (409 LOCKED)', async () => {
    const res = await request(app).post(`/api/v1/bookings/${BOOKING}/stages/INSTALLATION_KIT/requests`).set('Cookie', U.OPERATIONS!.cookie).send({ channel: 'RAZORPAY_LINK' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('LOCKED');
  });

  it('Accountant gets 403 on write routes', async () => {
    const c = U.ACCOUNTANT!.cookie;
    expect((await request(app).post(`/api/v1/bookings/${BOOKING}/stages/SURVEY/requests`).set('Cookie', c).send({ channel: 'RAZORPAY_LINK' })).status).toBe(403);
    expect((await request(app).post('/api/v1/refunds/00000000-0000-0000-0000-000000000000/approve').set('Cookie', c).send({})).status).toBe(403);
    expect((await request(app).post('/api/v1/payments/00000000-0000-0000-0000-000000000000/refunds').set('Cookie', c).send({ amountPaise: 1, reason: 'xxxxx' })).status).toBe(403);
    expect((await request(app).get('/api/v1/invoices').set('Cookie', c)).status).toBe(200);
  });

  it('sends a survey link and a survey QR, saving the GST snapshot and starting an email thread', async () => {
    const link = await request(app).post(`/api/v1/bookings/${BOOKING}/stages/SURVEY/requests`).set('Cookie', U.OPERATIONS!.cookie).send({ channel: 'RAZORPAY_LINK' });
    expect(link.status).toBe(201);
    expect(link.body.emailError).toBeNull();
    const qr = await request(app).post(`/api/v1/bookings/${BOOKING}/stages/SURVEY/requests`).set('Cookie', U.OPERATIONS!.cookie).send({ channel: 'RAZORPAY_QR', gst_mode: 'EXCLUSIVE' });
    expect(qr.status).toBe(201);

    const l = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: link.body.id } });
    expect(l).toMatchObject({ status: 'SENT', referenceId: `${BOOKING}-SURVEY-1`, gstMode: 'INCLUSIVE', sendCount: 1 });
    expect(Number(l.amountPaise)).toBe(177000);
    expect(Number(l.taxablePaise)).toBe(150000);
    expect(l.razorpayLinkId).toMatch(/^plink_/);
    expect(l.emailMessageId).toMatch(/^<.+@brightblu\.test>$/);
    surveyLinkId = l.razorpayLinkId!;

    const q = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: qr.body.id } });
    expect(q.razorpayQrId).toMatch(/^qr_/);
    expect(q.qrImagePath).toBe(`qr/${q.id}.png`);
    expect(Number(q.amountPaise)).toBe(208860); // EXCLUSIVE: 1,770 + 18% = 2,088.60
    surveyQrId = q.razorpayQrId!;

    const audits = await prisma.auditLog.findMany({ where: { entityType: 'payment_request' }, select: { action: true } });
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(['PAYMENT_REQUEST_CREATED', 'PAYMENT_REQUEST_SENT']));
  });

  it('allows only one open request per channel per stage', async () => {
    const res = await request(app).post(`/api/v1/bookings/${BOOKING}/stages/SURVEY/requests`).set('Cookie', U.OPERATIONS!.cookie).send({ channel: 'RAZORPAY_LINK' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('OPEN_REQUEST_EXISTS');
  });

  it('resends in the same thread', async () => {
    const r = await prisma.paymentRequest.findFirstOrThrow({ where: { razorpayLinkId: surveyLinkId } });
    const res = await request(app).post(`/api/v1/payment-requests/${r.id}/resend`).set('Cookie', U.OPERATIONS!.cookie);
    expect(res.status).toBe(200);
    // One thread per booking: the resend replies to the booking's previous email.
    const [last, prev] = await prisma.emailLog.findMany({ where: { bookingId: BOOKING }, orderBy: { createdAt: 'desc' }, take: 2 });
    expect(last!.inReplyTo).toBe(prev!.messageId);
    expect(last!.subject.startsWith('Re: ')).toBe(true);
  });
});

describe('webhooks', () => {
  it('rejects an invalid signature', async () => {
    const res = await webhook(linkPaid(surveyLinkId, 'pay_bad', 177000), { secret: 'wrong' });
    expect(res.status).toBe(400);
    expect(await prisma.payment.count()).toBe(0);
    expect(await prisma.webhookEvent.count({ where: { signatureValid: false } })).toBe(1);
  });

  it('paid: moves statuses, cancels the other request (first payment wins) and queues jobs', async () => {
    const res = await webhook(linkPaid(surveyLinkId, 'pay_survey1', 177000), { eventId: 'evt_paid_1' });
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('captured');

    const { survey, kit } = await stages();
    expect(survey.status).toBe('INITIATE_SURVEY');
    expect(survey.paidAt).not.toBeNull();
    expect(kit.status).toBe('KIT_PAYMENT_PENDING');

    expect((await prisma.paymentRequest.findFirstOrThrow({ where: { razorpayLinkId: surveyLinkId } })).status).toBe('PAID');
    const qr = await prisma.paymentRequest.findFirstOrThrow({ where: { razorpayQrId: surveyQrId } });
    expect(qr).toMatchObject({ status: 'CANCELLED', cancelReason: 'OTHER_REQUEST_PAID' });

    const jobs = (await prisma.job.findMany({ select: { type: true } })).map((j) => j.type);
    expect(jobs).toEqual(expect.arrayContaining(['CREATE_INVOICE', 'SEND_RECEIPT', 'CANCEL_GATEWAY_REQUEST']));
  });

  it('ignores a duplicate event ID', async () => {
    const res = await webhook(linkPaid(surveyLinkId, 'pay_survey1', 177000), { eventId: 'evt_paid_1' });
    expect(res.status).toBe(200);
    expect(res.body.duplicate).toBe(true);
    expect(await prisma.payment.count({ where: { status: 'CAPTURED' } })).toBe(1);
  });

  it('jobs create the invoice, the PDF and a same-thread receipt with the PDF', async () => {
    await runDueJobs();
    const inv = await prisma.invoice.findFirstOrThrow();
    const fy = financialYear(new Date());
    expect(inv.invoiceNumber).toBe(formatInvoiceNumber(fy, 1));
    expect(inv.invoiceNumber.length).toBeLessThanOrEqual(16);
    expect(inv).toMatchObject({ status: 'PENDING', zohoInvoiceId: null });
    expect(Number(inv.cgstPaise) + Number(inv.sgstPaise)).toBe(27000); // dealer in our state
    expect(Number(inv.igstPaise)).toBe(0);
    expect(inv.pdfPath).toMatch(/\.pdf$/);

    const receipt = await prisma.emailLog.findFirstOrThrow({ where: { template: 'RECEIPT' } });
    const before = await prisma.emailLog.findFirstOrThrow({ where: { bookingId: BOOKING, createdAt: { lt: receipt.createdAt } }, orderBy: { createdAt: 'desc' } });
    expect(receipt.inReplyTo).toBe(before.messageId);
    expect(receipt.attachments).toEqual([expect.objectContaining({ contentType: 'application/pdf' })]);

    const dl = await request(app).get(`/api/v1/invoices/${inv.id}/pdf`).set('Cookie', U.ACCOUNTANT!.cookie);
    expect(dl.status).toBe(200);
    expect(dl.headers['content-type']).toContain('application/pdf');
  });

  it('payment.failed records the attempt and emails a same-thread notice', async () => {
    const kitReq = await request(app).post(`/api/v1/bookings/${BOOKING}/stages/INSTALLATION_KIT/requests`).set('Cookie', U.OPERATIONS!.cookie).send({ channel: 'RAZORPAY_QR' });
    expect(kitReq.status).toBe(201);
    const res = await webhook({
      event: 'payment.failed',
      payload: { payment: { entity: { id: 'pay_fail1', amount: 5723000, error_code: 'BAD_REQUEST_ERROR', error_description: 'Bank declined', notes: { payment_request_id: kitReq.body.id } } } },
    });
    expect(res.status).toBe(200);
    await runDueJobs();
    const failed = await prisma.payment.findUniqueOrThrow({ where: { razorpayPaymentId: 'pay_fail1' } });
    expect(failed).toMatchObject({ status: 'FAILED', errorReason: 'Bank declined' });
    const notice = await prisma.emailLog.findFirstOrThrow({ where: { template: 'PAYMENT_FAILED' } });
    expect(notice.inReplyTo).not.toBeNull();

    const detail = await request(app).get(`/api/v1/bookings/${BOOKING}`).set('Cookie', U.OPERATIONS!.cookie);
    expect(detail.body.stages[1].lastFailure).toMatchObject({ reason: 'Bank declined' });
  });

  it('qr_code.closed while unpaid queues a reissue that joins the same thread', async () => {
    const old = await prisma.paymentRequest.findFirstOrThrow({ where: { bookingStage: { bookingId: BOOKING, stage: 'INSTALLATION_KIT' }, status: 'SENT' } });
    const res = await webhook({ event: 'qr_code.closed', payload: { qr_code: { entity: { id: old.razorpayQrId, close_reason: 'on_demand' } } } });
    expect(res.body.outcome).toBe('reissue_queued');
    await runDueJobs();
    const fresh = await prisma.paymentRequest.findFirstOrThrow({ where: { bookingStage: { bookingId: BOOKING, stage: 'INSTALLATION_KIT' }, status: 'SENT' } });
    expect(fresh.id).not.toBe(old.id);
    expect(fresh.reissueCount).toBe(1);
    expect(fresh.emailMessageId).toBe(old.emailMessageId);
  });
});

describe('refunds', () => {
  let paymentId = '';
  let refundId = '';

  it('rejects more than the unrefunded balance and a missing reason', async () => {
    paymentId = (await prisma.payment.findUniqueOrThrow({ where: { razorpayPaymentId: 'pay_survey1' } })).id;
    const tooMuch = await request(app).post(`/api/v1/payments/${paymentId}/refunds`).set('Cookie', U.OPERATIONS!.cookie).send({ amountPaise: 177001, reason: 'Customer cancelled' });
    expect(tooMuch.status).toBe(422);
    const noReason = await request(app).post(`/api/v1/payments/${paymentId}/refunds`).set('Cookie', U.OPERATIONS!.cookie).send({ amountPaise: 1000 });
    expect(noReason.status).toBe(400);
  });

  it('only a Manager approves, and never their own request', async () => {
    const own = await request(app).post(`/api/v1/payments/${paymentId}/refunds`).set('Cookie', U.MANAGER!.cookie).send({ amountPaise: 177000, reason: 'Manager test request' });
    expect(own.status).toBe(201);
    const self = await request(app).post(`/api/v1/refunds/${own.body.id}/approve`).set('Cookie', U.MANAGER!.cookie).send({});
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('SELF_APPROVAL');
    await request(app).post(`/api/v1/refunds/${own.body.id}/reject`).set('Cookie', U.MANAGER2!.cookie).send({ note: 'not needed' }).expect(200);

    const ops = await request(app).post(`/api/v1/payments/${paymentId}/refunds`).set('Cookie', U.OPERATIONS!.cookie).send({ amountPaise: 177000, reason: 'Customer cancelled the survey' });
    expect(ops.status).toBe(201);
    refundId = ops.body.id;
    expect((await request(app).post(`/api/v1/refunds/${refundId}/approve`).set('Cookie', U.ADMIN!.cookie).send({})).status).toBe(403);
    expect((await request(app).post(`/api/v1/refunds/${refundId}/approve`).set('Cookie', U.OPERATIONS!.cookie).send({})).status).toBe(403);
    const ok = await request(app).post(`/api/v1/refunds/${refundId}/approve`).set('Cookie', U.MANAGER!.cookie).send({});
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('PROCESSING');
  });

  it('a full survey refund (kit unpaid) locks the kit again and cancels the open kit request', async () => {
    const r = await prisma.refund.findUniqueOrThrow({ where: { id: refundId } });
    const res = await webhook({ event: 'refund.processed', payload: { refund: { entity: { id: r.razorpayRefundId, payment_id: 'pay_survey1', amount: 177000, status: 'processed' } } } });
    expect(res.body.outcome).toBe('refund_processed');
    const { survey, kit } = await stages();
    expect(survey.status).toBe('PAUSE');
    expect(kit.status).toBe('LOCKED');
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe('REFUNDED');
    expect(await prisma.paymentRequest.count({ where: { bookingStageId: kit.id, status: { in: ['CREATED', 'SENT'] } } })).toBe(0);
  });
});

describe('invoice numbering', () => {
  it('uses the April-March financial year in IST', () => {
    expect(financialYear(new Date('2026-11-27T10:00:00Z'))).toBe('26-27');
    expect(financialYear(new Date('2027-03-31T18:29:59Z'))).toBe('26-27'); // 23:59:59 IST on 31 Mar
    expect(financialYear(new Date('2027-03-31T18:30:00Z'))).toBe('27-28'); // 00:00 IST on 1 Apr
    expect(formatInvoiceNumber('26-27', 1)).toBe('BB/HD/26-27/0001');
  });

  it('starts at 0001 per FY, increases by one, and stays gap-free under concurrency', async () => {
    const at = new Date('2030-06-01T00:00:00Z'); // FY 30-31, unused elsewhere
    const first = await prisma.$transaction((tx) => nextInvoiceNumber(tx, at));
    expect(first.invoiceNumber).toBe('BB/HD/30-31/0001');

    // A rolled-back transaction must not burn a number.
    await prisma.$transaction(async (tx) => {
      await nextInvoiceNumber(tx, at);
      throw new Error('rollback');
    }).catch(() => undefined);

    const results = await Promise.all(Array.from({ length: 8 }, () => prisma.$transaction((tx) => nextInvoiceNumber(tx, at))));
    expect(results.map((r) => r.seq).sort((a, b) => a - b)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);

    const next = await prisma.$transaction((tx) => nextInvoiceNumber(tx, new Date('2031-04-01T00:00:00Z')));
    expect(next.invoiceNumber).toBe('BB/HD/31-32/0001');
  });

  it('splits GST into CGST+SGST in our state, IGST otherwise', () => {
    expect(splitGst(27001, '27', '27')).toEqual({ cgstPaise: 13500, sgstPaise: 13501, igstPaise: 0 });
    expect(splitGst(27000, '29', '27')).toEqual({ cgstPaise: 0, sgstPaise: 0, igstPaise: 27000 });
  });
});
