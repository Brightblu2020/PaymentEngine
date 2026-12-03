/**
 * Step 6c: on payment, a Zoho tax invoice from the request's quote and one Zoho customer payment per invoice,
 * then Zoho's PDF and the receipt in the booking's thread. Covers the IST invoice date, retries without
 * duplicates, the fallback for a request without a quote, and a Zoho total that differs.
 * (A bulk payment of 19 → 19 invoices + 19 payment entries is covered in step5iBulk.test.ts.)
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { getEmailSender, setEmailSender, type EmailSender, type OutgoingEmail } from '../src/services/email.js';
import { createTaxInvoice, recordZohoPayment } from '../src/services/invoices.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { signWebhook } from '../src/services/razorpay/index.js';
import { MockZohoClient, setZohoClient, ZohoError, type ZohoSalesDocInput } from '../src/services/zoho/index.js';
import { createDealer, HONDA_OEM_ID, resetDb, seedPricing, userWithCookie } from './helpers.js';

const app = createApp();
let ops = '';
let dealerId = '';

type Mode = 'ok' | 'timeout-after-create' | 'wrong-total';
/** Mock Zoho that records invoices and payment entries; the next create can lose its answer or change the total. */
class SpyZoho extends MockZohoClient {
  invoices: (ZohoSalesDocInput & { estimateId?: string | null })[] = [];
  payments: Parameters<MockZohoClient['createCustomerPayment']>[0][] = [];
  nextInvoice: Mode = 'ok';
  nextPayment: Mode = 'ok';
  override async createInvoiceFromEstimate(input: ZohoSalesDocInput & { estimateId?: string | null }) {
    this.invoices.push(input);
    const doc = await super.createInvoiceFromEstimate(input);
    const mode = this.nextInvoice;
    this.nextInvoice = 'ok';
    if (mode === 'timeout-after-create') throw new ZohoError('Zoho POST /invoices: timed out', 0, null, null, true);
    return mode === 'wrong-total' ? { ...doc, totalPaise: doc.totalPaise + 100 } : doc;
  }
  override async createCustomerPayment(input: Parameters<MockZohoClient['createCustomerPayment']>[0]) {
    this.payments.push(input);
    const doc = await super.createCustomerPayment(input);
    const mode = this.nextPayment;
    this.nextPayment = 'ok';
    if (mode === 'timeout-after-create') throw new ZohoError('Zoho POST /customerpayments: timed out', 0, null, null, true);
    return doc;
  }
}
const zoho = new SpyZoho();

const mails: OutgoingEmail[] = [];
const original = getEmailSender();
class Recorder implements EmailSender {
  async send(mail: OutgoingEmail & { messageId: string }) {
    mails.push(mail);
    return { messageId: mail.messageId };
  }
}

let n = 0;
/** A booking with a sent Survey request (quote + link). */
async function sentSurvey() {
  const b = await request(app).post('/api/v1/bookings').set('Cookie', ops).send({ bookingId: `INV-T-${++n}`, oemId: HONDA_OEM_ID, dealerId, chargerSku: 'JOLT-LITE' });
  const r = await request(app).post(`/api/v1/bookings/${b.body.publicId}/stages/SURVEY/requests`).set('Cookie', ops).send({ channel: 'RAZORPAY_LINK' });
  expect(r.body.status).toBe('SENT');
  return prisma.paymentRequest.findUniqueOrThrow({ where: { id: r.body.id } });
}
/** Razorpay webhook: the link was paid at `at`. Returns the allocation. */
async function pay(req: { razorpayLinkId: string | null; amountPaise: bigint }, payId: string, at = new Date()) {
  const raw = JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: req.razorpayLinkId } }, payment: { entity: { id: payId, amount: Number(req.amountPaise), method: 'upi', created_at: Math.floor(at.getTime() / 1000) } } } });
  await request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', signWebhook(raw, 'test_webhook_secret')).set('X-Razorpay-Event-Id', `evt_${payId}`).send(raw).expect(200);
  return prisma.paymentAllocation.findFirstOrThrow({ where: { payment: { razorpayPaymentId: payId } } });
}
const runJobs = async () => {
  for (let i = 0; i < 6; i++) await runDueJobs();
};
const docsOf = (allocationId: string) => prisma.zohoDocument.findMany({ where: { paymentAllocationId: allocationId }, orderBy: { createdAt: 'asc' } });

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  registerAllJobHandlers();
  setZohoClient(zoho);
  setEmailSender(new Recorder());
  ops = (await userWithCookie('OPERATIONS')).cookie;
  dealerId = (await createDealer({ name: 'Pune Motors', emails: ['acc@pune.example'], gstin: '27AABCP1234F1Z5', state: 'Maharashtra' }, 'INV-MH')).id;
});
afterAll(() => {
  setZohoClient(new MockZohoClient());
  setEmailSender(original);
});

describe('one payment → one tax invoice + one Zoho payment entry', () => {
  it('the invoice repeats the quote, the payment is recorded against it, and the receipt carries Zoho PDF in the thread', async () => {
    const req = await sentSurvey();
    const quote = await prisma.zohoDocument.findFirstOrThrow({ where: { type: 'QUOTE', paymentRequestId: req.id } });
    const quoteInput = (await zoho.findEstimateByReference(req.publicId))!;
    mails.length = 0;
    const a = await pay(req, 'pay_single_1');
    await runJobs();

    const docs = await docsOf(a.id);
    const inv = docs.find((d) => d.type === 'INVOICE')!;
    const entry = docs.find((d) => d.type === 'CUSTOMER_PAYMENT')!;
    expect(docs.map((d) => d.type).sort()).toEqual(['CUSTOMER_PAYMENT', 'INVOICE']);
    expect(inv).toMatchObject({ status: 'CREATED', parentDocumentId: quote.id, referenceNumber: req.publicId, amountPaise: a.amountPaise, cgstPaise: 13500n, sgstPaise: 13500n, igstPaise: 0n, lastError: null });
    expect(inv.zohoNumber).toMatch(/^INV-\d{5}$/);
    expect(inv.pdfPath).toBe(`zoho/invoice/${inv.pdfPath!.split('/')[2]}/${inv.zohoNumber}.pdf`);

    const sent = zoho.invoices.at(-1)!;
    expect(sent).toMatchObject({ estimateId: quote.zohoId, referenceNumber: req.publicId, isInclusiveTax: true, lines: [{ itemId: 'mock-item-survey', taxId: 'mock-tax-gst18', ratePaise: 177000 }] });
    expect(quoteInput.totalPaise).toBe(Number(inv.amountPaise));

    expect(entry).toMatchObject({ status: 'CREATED', parentDocumentId: inv.id, referenceNumber: 'pay_single_1', amountPaise: a.amountPaise });
    expect(zoho.payments.at(-1)).toMatchObject({ invoiceId: inv.zohoId, amountPaise: Number(a.amountPaise), paymentMode: 'Razorpay', referenceNumber: 'pay_single_1' });
    expect((await prisma.zohoDocument.findUniqueOrThrow({ where: { id: quote.id } })).zohoStatus).toBe('accepted');

    const receipt = mails.find((m) => m.template === 'RECEIPT')!;
    expect(receipt.attachments?.map((x) => x.filename)).toEqual([`${inv.zohoNumber}.pdf`]);
    expect(receipt.inReplyTo).toBeTruthy(); // a reply in the booking's thread
    expect(await prisma.auditLog.count({ where: { action: { in: ['INVOICE_CREATED_IN_ZOHO', 'ZOHO_PAYMENT_RECORDED', 'INVOICE_PDF_SAVED'] }, entityId: { in: [inv.id, entry.id] } } })).toBe(3);
  });
});

describe('invoice date = payment date in IST', () => {
  it('23:59 IST stays on that day; 00:01 IST is the next day', async () => {
    const late = await pay(await sentSurvey(), 'pay_2359', new Date('2026-12-04T18:29:00Z')); // 23:59 IST, 4 Dec
    const early = await pay(await sentSurvey(), 'pay_0001', new Date('2026-12-04T18:31:00Z')); // 00:01 IST, 5 Dec
    await runJobs();
    const date = async (allocationId: string) => (await docsOf(allocationId)).find((d) => d.type === 'INVOICE')!.documentDate!.toISOString().slice(0, 10);
    expect(await date(late.id)).toBe('2026-12-04');
    expect(await date(early.id)).toBe('2026-12-05');
  });
});

describe('retries never duplicate', () => {
  it('a timeout after Zoho created the invoice: the retry finds it by reference', async () => {
    const req = await sentSurvey();
    zoho.nextInvoice = 'timeout-after-create';
    const a = await pay(req, 'pay_retry_inv');
    await runJobs(); // first attempt fails; the job backs off
    let inv = (await docsOf(a.id)).find((d) => d.type === 'INVOICE')!;
    expect(inv).toMatchObject({ status: 'PENDING', zohoId: null, lastError: expect.stringMatching(/timed out/) });

    const before = zoho.invoices.length;
    await createTaxInvoice(a.id); // what the job runner does on its retry
    await runJobs();
    inv = (await docsOf(a.id)).find((d) => d.type === 'INVOICE')!;
    expect(inv).toMatchObject({ status: 'CREATED', lastError: null });
    expect(zoho.invoices.length).toBe(before); // found by reference, not created again
    expect((await zoho.findInvoiceByReference(req.publicId))!.id).toBe(inv.zohoId);
  });

  it('a timeout after Zoho recorded the payment: the retry finds the entry by reference and invoice', async () => {
    const req = await sentSurvey();
    zoho.nextPayment = 'timeout-after-create';
    const a = await pay(req, 'pay_retry_entry');
    await runJobs();
    expect((await docsOf(a.id)).filter((d) => d.type === 'CUSTOMER_PAYMENT')).toHaveLength(0);
    const before = zoho.payments.length;
    await recordZohoPayment(a.id);
    await runJobs();
    expect((await docsOf(a.id)).filter((d) => d.type === 'CUSTOMER_PAYMENT')).toHaveLength(1);
    expect(zoho.payments.length).toBe(before);
    // Running the steps again changes nothing.
    await createTaxInvoice(a.id);
    await recordZohoPayment(a.id);
    await runJobs();
    expect(await prisma.zohoDocument.count({ where: { paymentAllocationId: a.id } })).toBe(2);
  });
});

describe('a request without a quote (sent before Step 6b)', () => {
  it('gets the same tax invoice built from its own data, with no parent', async () => {
    const req = await sentSurvey();
    await prisma.zohoDocument.deleteMany({ where: { type: 'QUOTE', paymentRequestId: req.id } });
    const a = await pay(req, 'pay_no_quote');
    await runJobs();
    const inv = (await docsOf(a.id)).find((d) => d.type === 'INVOICE')!;
    expect(inv).toMatchObject({ status: 'CREATED', parentDocumentId: null, amountPaise: a.amountPaise });
    expect(zoho.invoices.at(-1)).toMatchObject({ estimateId: null, referenceNumber: req.publicId });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'INVOICE_CREATED_IN_ZOHO', entityId: inv.id } });
    expect(audit.after).toMatchObject({ fromQuote: false });
  });
});

describe('Zoho total differs from the payment', () => {
  it('the invoice is FAILED with the reason, no payment entry is recorded, and the mismatch is audited', async () => {
    const req = await sentSurvey();
    zoho.nextInvoice = 'wrong-total';
    const a = await pay(req, 'pay_mismatch');
    await runJobs();
    const docs = await docsOf(a.id);
    const inv = docs.find((d) => d.type === 'INVOICE')!;
    expect(inv).toMatchObject({ status: 'FAILED', lastError: expect.stringMatching(/differs from the payment/) });
    expect(docs.some((d) => d.type === 'CUSTOMER_PAYMENT')).toBe(false);
    expect(await prisma.auditLog.count({ where: { action: 'INVOICE_AMOUNT_MISMATCH', entityId: inv.id } })).toBe(1);
  });
});
