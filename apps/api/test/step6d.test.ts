/**
 * Step 6d: an approved refund, once sent to Razorpay, creates a Zoho sales return (when on) and a credit note
 * against the tax invoice; the refund is recorded on the credit note only after Razorpay says PROCESSED, and
 * the REFUND_PROCESSED email carries the credit note PDF (30-minute rule). Retries never duplicate.
 * (Partial refunds are parked: PARTIAL_REFUNDS_ENABLED = false, so every refund here is a full one.)
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { saveCreditNotePdf } from '../src/services/creditNotes.js';
import { getEmailSender, setEmailSender, type EmailSender, type OutgoingEmail } from '../src/services/email.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { signWebhook } from '../src/services/razorpay/index.js';
import { MockZohoClient, setZohoClient, ZohoError, type ZohoSalesDocInput } from '../src/services/zoho/index.js';
import { createDealer, HONDA_OEM_ID, resetDb, seedPricing, userWithCookie } from './helpers.js';

const app = createApp();
let ops = '';
let manager = '';
let dealerId = '';

type Mode = 'ok' | 'timeout-after-create' | 'refuse';
class SpyZoho extends MockZohoClient {
  salesReturns = 0;
  creditNotes: (ZohoSalesDocInput & { invoiceId: string })[] = [];
  nextSalesReturn: Mode = 'ok';
  nextCreditNote: Mode = 'ok';
  failPdf = false;
  override async createSalesReturn(input: Parameters<MockZohoClient['createSalesReturn']>[0]) {
    const mode = this.nextSalesReturn;
    this.nextSalesReturn = 'ok';
    if (mode === 'refuse') throw new ZohoError('Zoho: Sales returns are not allowed for service items (POST /salesreturns, code 4012)', 400, 4012, null, false);
    this.salesReturns++;
    const doc = await super.createSalesReturn(input);
    if (mode === 'timeout-after-create') throw new ZohoError('Zoho POST /salesreturns: timed out', 0, null, null, true);
    return doc;
  }
  override async createCreditNoteForInvoice(input: ZohoSalesDocInput & { invoiceId: string }) {
    this.creditNotes.push(input);
    const doc = await super.createCreditNoteForInvoice(input);
    const mode = this.nextCreditNote;
    this.nextCreditNote = 'ok';
    if (mode === 'timeout-after-create') throw new ZohoError('Zoho POST /creditnotes: timed out', 0, null, null, true);
    return doc;
  }
  override async getCreditNotePdf(id: string) {
    if (this.failPdf) throw new ZohoError('Zoho GET /creditnotes: timed out', 0, null, null, true);
    return super.getCreditNotePdf(id);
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

const webhook = (body: object) => {
  const raw = JSON.stringify(body);
  return request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', signWebhook(raw, 'test_webhook_secret')).set('X-Razorpay-Event-Id', `evt_${Math.random()}`).send(raw).expect(200);
};
const runJobs = async () => {
  for (let i = 0; i < 8; i++) await runDueJobs();
};

let n = 0;
/** A paid Survey with its tax invoice in Zoho; returns the allocation. */
async function paidSurvey() {
  const b = await request(app).post('/api/v1/bookings').set('Cookie', ops).send({ bookingId: `CN-T-${++n}`, oemId: HONDA_OEM_ID, dealerId, chargerSku: 'JOLT-LITE' });
  const r = await request(app).post(`/api/v1/bookings/${b.body.publicId}/stages/SURVEY/requests`).set('Cookie', ops).send({ channel: 'RAZORPAY_LINK' });
  const req = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: r.body.id } });
  await webhook({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: req.razorpayLinkId } }, payment: { entity: { id: `pay_cn_${n}`, amount: Number(req.amountPaise), method: 'upi', created_at: Math.floor(Date.now() / 1000) } } } });
  await runJobs();
  const a = await prisma.paymentAllocation.findFirstOrThrow({ where: { paymentRequestId: req.id }, include: { payment: true } });
  expect(await prisma.zohoDocument.count({ where: { type: 'INVOICE', paymentAllocationId: a.id, status: 'CREATED' } })).toBe(1);
  return a;
}
/** Requested by Ops, approved by a Manager → sent to Razorpay (PROCESSING). */
async function refund(a: Awaited<ReturnType<typeof paidSurvey>>) {
  const r = await request(app).post(`/api/v1/payments/${a.paymentId}/refunds`).set('Cookie', ops).send({ amountPaise: Number(a.amountPaise), reason: 'Customer cancelled', allocationId: a.id });
  expect(r.status).toBe(201);
  await request(app).post(`/api/v1/refunds/${r.body.id}/approve`).set('Cookie', manager).send({}).expect(200);
  return prisma.refund.findUniqueOrThrow({ where: { id: r.body.id } });
}
const processed = (rf: { razorpayRefundId: string | null; amountPaise: bigint }, paymentId: string, status: 'processed' | 'failed' = 'processed') =>
  webhook({ event: `refund.${status}`, payload: { refund: { entity: { id: rf.razorpayRefundId, payment_id: paymentId, amount: Number(rf.amountPaise), status } } } });
const docs = (refundId: string) => prisma.zohoDocument.findMany({ where: { refundId }, orderBy: { createdAt: 'asc' } });
const type = (all: Awaited<ReturnType<typeof docs>>, t: string) => all.find((d) => d.type === t);

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  registerAllJobHandlers();
  setZohoClient(zoho);
  setEmailSender(new Recorder());
  ops = (await userWithCookie('OPERATIONS')).cookie;
  manager = (await userWithCookie('MANAGER')).cookie;
  dealerId = (await createDealer({ name: 'Pune Motors', emails: ['acc@pune.example'], gstin: '27AABCP1234F1ZU', state: 'Maharashtra' }, 'CN-MH')).id;
});
afterAll(() => {
  setZohoClient(new MockZohoClient());
  setEmailSender(original);
});

describe('full refund', () => {
  it('initiation creates the sales return and credit note; PROCESSED records the refund and emails the credit note PDF', async () => {
    const a = await paidSurvey();
    const inv = (await prisma.zohoDocument.findFirstOrThrow({ where: { type: 'INVOICE', paymentAllocationId: a.id } }))!;
    const rf = await refund(a);
    expect(rf.status).toBe('PROCESSING');
    await runJobs();

    let all = await docs(rf.id);
    const sr = type(all, 'SALES_RETURN')!;
    const cn = type(all, 'CREDIT_NOTE')!;
    expect(sr).toMatchObject({ status: 'CREATED', amountPaise: a.amountPaise, parentDocumentId: inv.id });
    expect(cn).toMatchObject({ status: 'CREATED', amountPaise: a.amountPaise, parentDocumentId: inv.id, referenceNumber: rf.publicId, cgstPaise: inv.cgstPaise, sgstPaise: inv.sgstPaise });
    expect(cn.zohoNumber).toMatch(/^CN-\d{5}$/);
    expect(cn.pdfPath).toMatch(/^zoho\/credit_note\/\d{2}-\d{2}\/CN-\d{5}\.pdf$/);
    expect(zoho.creditNotes.at(-1)).toMatchObject({ invoiceId: inv.zohoId, referenceNumber: rf.publicId, lines: [{ itemId: 'mock-item-survey', taxId: 'mock-tax-gst18', ratePaise: Number(a.amountPaise) }] });
    expect(type(all, 'CREDIT_NOTE_REFUND')).toBeUndefined(); // not before Razorpay says PROCESSED

    mails.length = 0;
    await processed(rf, a.payment.razorpayPaymentId);
    await runJobs();
    all = await docs(rf.id);
    const entry = type(all, 'CREDIT_NOTE_REFUND')!;
    const done = await prisma.refund.findUniqueOrThrow({ where: { id: rf.id } });
    expect(entry).toMatchObject({ status: 'CREATED', parentDocumentId: cn.id, referenceNumber: done.razorpayRefundId, amountPaise: a.amountPaise });
    const mail = mails.find((m) => m.template === 'REFUND_PROCESSED')!;
    expect(mail.attachments?.map((x) => x.filename)).toEqual([`${cn.zohoNumber}.pdf`]);
    expect(mail.inReplyTo).toBeTruthy();
    expect(mails.filter((m) => m.template === 'REFUND_PROCESSED')).toHaveLength(1);
  });
});

describe('sales return setting and Zoho refusals', () => {
  it('with the setting OFF for the OEM and stage, only a credit note is created', async () => {
    await prisma.setting.update({ where: { key: 'accounting_rules' }, data: { value: { zohoTaxIntraId: 'mock-tax-gst18', zohoTaxInterId: 'mock-tax-igst18', salesReturnOnRefund: { [HONDA_OEM_ID]: { SURVEY: false } } } } });
    const a = await paidSurvey();
    const rf = await refund(a);
    await runJobs();
    const all = await docs(rf.id);
    expect(all.map((d) => d.type)).toEqual(['CREDIT_NOTE']);
    await prisma.setting.update({ where: { key: 'accounting_rules' }, data: { value: { zohoTaxIntraId: 'mock-tax-gst18', zohoTaxInterId: 'mock-tax-igst18' } } });
  });

  it('a sales return Zoho refuses is SKIPPED with the reason, and the credit note is still created', async () => {
    const a = await paidSurvey();
    zoho.nextSalesReturn = 'refuse';
    const rf = await refund(a);
    await runJobs();
    const all = await docs(rf.id);
    expect(type(all, 'SALES_RETURN')).toMatchObject({ status: 'SKIPPED', zohoId: null, lastError: expect.stringMatching(/Zoho refused the sales return/) });
    expect(type(all, 'CREDIT_NOTE')).toMatchObject({ status: 'CREATED' });
  });
});

describe('refund failed at Razorpay', () => {
  it('records no refund entry on the credit note', async () => {
    const a = await paidSurvey();
    const rf = await refund(a);
    await runJobs();
    await processed(rf, a.payment.razorpayPaymentId, 'failed');
    await runJobs();
    const all = await docs(rf.id);
    expect(type(all, 'CREDIT_NOTE')?.status).toBe('CREATED');
    expect(type(all, 'CREDIT_NOTE_REFUND')).toBeUndefined();
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: rf.id } })).status).toBe('FAILED');
  });
});

describe('retries never duplicate', () => {
  it('timeouts after Zoho created the sales return and the credit note: the retries find them by reference', async () => {
    const a = await paidSurvey();
    zoho.nextSalesReturn = 'timeout-after-create';
    const srBefore = zoho.salesReturns;
    const rf = await refund(a);
    await runJobs(); // the sales return job fails and backs off
    expect(await docs(rf.id)).toHaveLength(0);

    zoho.nextCreditNote = 'timeout-after-create';
    const cnBefore = zoho.creditNotes.length;
    await request(app).post(`/api/v1/refunds/${rf.id}/zoho-retry`).set('Cookie', manager).expect(200);
    await runJobs(); // sales return found; the credit note is created but its answer is lost
    await request(app).post(`/api/v1/refunds/${rf.id}/zoho-retry`).set('Cookie', manager).expect(200);
    await runJobs();

    const all = await docs(rf.id);
    expect(all.map((d) => `${d.type}:${d.status}`).sort()).toEqual(['CREDIT_NOTE:CREATED', 'SALES_RETURN:CREATED']);
    expect(zoho.salesReturns).toBe(srBefore + 1);
    expect(zoho.creditNotes.length).toBe(cnBefore + 1);
    expect(await prisma.auditLog.count({ where: { action: 'REFUND_DOCUMENTS_RETRIED', entityId: rf.id } })).toBe(2);
  });
});

describe('the refund email waits for the credit note PDF (30-minute rule)', () => {
  it('waits, then goes without the PDF after 30 minutes, and the PDF follows in a second reply', async () => {
    const a = await paidSurvey();
    zoho.failPdf = true;
    const rf = await refund(a);
    await runJobs();
    const cn = type(await docs(rf.id), 'CREDIT_NOTE')!;
    expect(cn.pdfPath).toBeNull();

    mails.length = 0;
    await processed(rf, a.payment.razorpayPaymentId);
    await runJobs();
    expect(mails.filter((m) => m.template === 'REFUND_PROCESSED')).toHaveLength(0); // still waiting

    // 30 minutes later: the fallback job sends it without the PDF.
    await prisma.refund.update({ where: { id: rf.id }, data: { processedAt: new Date(Date.now() - 31 * 60_000) } });
    await prisma.job.create({ data: { type: 'SEND_REFUND_PROCESSED', refId: rf.id, nextRunAt: new Date() } });
    await runJobs();
    const first = mails.filter((m) => m.template === 'REFUND_PROCESSED');
    expect(first).toHaveLength(1);
    expect(first[0]!.attachments ?? []).toHaveLength(0);

    // The PDF arrives: a second reply carries it; nothing more after that.
    zoho.failPdf = false;
    await saveCreditNotePdf(cn.id);
    await runJobs();
    await saveCreditNotePdf(cn.id);
    await runJobs();
    const all = mails.filter((m) => m.template === 'REFUND_PROCESSED');
    expect(all).toHaveLength(2);
    expect(all[1]!.attachments?.map((x) => x.filename)).toEqual([`${cn.zohoNumber}.pdf`]);
    expect(all[1]!.text).toContain('credit note');
  });
});
