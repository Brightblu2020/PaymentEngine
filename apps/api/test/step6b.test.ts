/**
 * Step 6b: every payment request creates a Zoho quote and a Razorpay link, emailed together.
 * Covers GST inclusive / exclusive and CGST+SGST / IGST, the paisa-exact total check, retries without
 * duplicates (Zoho timeout, Razorpay failure), cancel → quote declined, resend with the same PDF and link,
 * and requests refused while Zoho is not set up.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { getEmailSender, setEmailSender, type EmailSender, type OutgoingEmail } from '../src/services/email.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { MockRazorpayClient } from '../src/services/razorpay/mock.js';
import { setRazorpayClient } from '../src/services/razorpay/index.js';
import { MockZohoClient, setZohoClient, ZohoError, type ZohoSalesDocInput } from '../src/services/zoho/index.js';
import { createDealer, HONDA_OEM_ID, resetDb, seedPricing, userWithCookie } from './helpers.js';

const app = createApp();
let ops = '';
let mhDealer = '';
let kaDealer = '';

/** Mock Zoho that records every estimate it is asked to create; tests can make the next create misbehave. */
class SpyZoho extends MockZohoClient {
  created: (ZohoSalesDocInput & { expiryDate?: Date | null })[] = [];
  next: 'ok' | 'timeout-after-create' | 'wrong-total' = 'ok';
  override async createEstimate(input: ZohoSalesDocInput & { expiryDate?: Date | null }) {
    this.created.push(input);
    const doc = await super.createEstimate(input);
    const mode = this.next;
    this.next = 'ok';
    // Zoho created it, but the answer never reached us.
    if (mode === 'timeout-after-create') throw new ZohoError('Zoho POST /estimates: timed out', 0, null, null, true);
    if (mode === 'wrong-total') return { ...doc, totalPaise: doc.totalPaise + 1 };
    return doc;
  }
}
const zoho = new SpyZoho();

/** Razorpay mock whose next link creation can fail. */
class FlakyRazorpay extends MockRazorpayClient {
  failNext = false;
  links = 0;
  override async createPaymentLink() {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('Gateway timeout');
    }
    this.links++;
    return super.createPaymentLink();
  }
}
const rzp = new FlakyRazorpay();

const mails: OutgoingEmail[] = [];
const original = getEmailSender();
class Recorder implements EmailSender {
  async send(mail: OutgoingEmail & { messageId: string }) {
    mails.push(mail);
    return { messageId: mail.messageId };
  }
}

let n = 0;
async function booking(dealerId: string) {
  const r = await request(app).post('/api/v1/bookings').set('Cookie', ops).send({ bookingId: `QT-${++n}`, oemId: HONDA_OEM_ID, dealerId, chargerSku: 'JOLT-LITE' });
  expect(r.status).toBe(201);
  return r.body.publicId as string;
}
const send = (publicId: string, body: object = {}) => request(app).post(`/api/v1/bookings/${publicId}/stages/SURVEY/requests`).set('Cookie', ops).send({ channel: 'RAZORPAY_LINK', ...body });
const quoteOf = (requestId: string) => prisma.zohoDocument.findFirstOrThrow({ where: { type: 'QUOTE', paymentRequestId: requestId } });

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  registerAllJobHandlers();
  setZohoClient(zoho);
  setRazorpayClient(rzp);
  setEmailSender(new Recorder());
  ops = (await userWithCookie('OPERATIONS')).cookie;
  mhDealer = (await createDealer({ name: 'Pune Motors', emails: ['acc@pune.example'], gstin: '27AABCP1234F1ZU', state: 'Maharashtra' }, 'QT-MH')).id;
  kaDealer = (await createDealer({ name: 'Bengaluru Motors', emails: ['acc@blr.example'], gstin: '29AABCB1234F1Z4', state: 'Karnataka' }, 'QT-KA')).id;
});
afterAll(() => {
  setZohoClient(new MockZohoClient());
  setRazorpayClient(new MockRazorpayClient());
  setEmailSender(original);
});

describe('quote + link, emailed together', () => {
  it('GST inclusive, dealer in our state: CGST + SGST quote, matching link, one email with the PDF and the link', async () => {
    const b = await booking(mhDealer);
    mails.length = 0;
    const r = await send(b);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'SENT', error: null });

    const est = zoho.created.at(-1)!;
    expect(est).toMatchObject({ isInclusiveTax: true, placeOfSupply: 'MH', lines: [{ itemId: 'mock-item-survey', taxId: 'mock-tax-gst18', ratePaise: 177000, quantity: 1 }] });
    const req = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: r.body.id } });
    expect(est.referenceNumber).toBe(req.publicId);
    expect(req).toMatchObject({ status: 'SENT', lastError: null });
    expect(req.razorpayLinkId).toBeTruthy();

    const q = await quoteOf(req.id);
    expect(q).toMatchObject({ status: 'CREATED', zohoStatus: 'sent', amountPaise: 177000n, taxablePaise: 150000n, cgstPaise: 13500n, sgstPaise: 13500n, igstPaise: 0n, referenceNumber: req.publicId });
    expect(q.zohoNumber).toMatch(/^QT-\d{5}$/);
    expect(q.pdfPath).toMatch(/^zoho\/quote\/\d{2}-\d{2}\/QT-\d{5}\.pdf$/);

    expect(mails).toHaveLength(1);
    expect(mails[0]!.attachments?.map((a) => a.filename)).toEqual([`${q.zohoNumber}.pdf`]);
    expect(mails[0]!.attachments![0]!.content.subarray(0, 5).toString()).toBe('%PDF-');
    expect(mails[0]!.html).toContain(req.shortUrl!);
    expect(await prisma.auditLog.count({ where: { action: 'QUOTE_CREATED', entityId: q.id } })).toBe(1);
  });

  it('GST exclusive, dealer in another state: IGST quote on the taxable rate, totals still match', async () => {
    const b = await booking(kaDealer);
    const r = await send(b, { gst_mode: 'EXCLUSIVE' });
    expect(r.body.status).toBe('SENT');
    const req = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: r.body.id } });
    const est = zoho.created.at(-1)!;
    expect(est).toMatchObject({ isInclusiveTax: false, placeOfSupply: 'KA', lines: [{ taxId: 'mock-tax-igst18', ratePaise: Number(req.taxablePaise) }] });
    const q = await quoteOf(req.id);
    expect(q.amountPaise).toBe(req.amountPaise);
    expect(q).toMatchObject({ cgstPaise: 0n, sgstPaise: 0n, igstPaise: req.gstPaise });
  });
});

describe('never a link for an amount Zoho does not agree with', () => {
  it('a total mismatch fails the quote: no link, no email, the stage stays blocked until cancel', async () => {
    const b = await booking(mhDealer);
    mails.length = 0;
    const linksBefore = rzp.links;
    zoho.next = 'wrong-total';
    const r = await send(b);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'FAILED_QUOTE', error: expect.stringMatching(/differs from the request/) });
    const req = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: r.body.id } });
    expect(req).toMatchObject({ status: 'FAILED_QUOTE', razorpayLinkId: null, shortUrl: null });
    expect(rzp.links).toBe(linksBefore);
    expect(mails).toHaveLength(0);
    expect((await quoteOf(req.id)).status).toBe('FAILED');
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'QUOTE_FAILED', entityId: req.id } });
    expect(audit.after).toMatchObject({ code: 'QUOTE_AMOUNT_MISMATCH' });

    expect((await send(b)).body.error.code).toBe('OPEN_REQUEST_EXISTS');
    const resend = await request(app).post(`/api/v1/payment-requests/${req.id}/resend`).set('Cookie', ops);
    expect(resend.body.error.code).toBe('USE_RETRY');
    await request(app).post(`/api/v1/payment-requests/${req.id}/cancel`).set('Cookie', ops).send({ reason: 'Wrong amount in Zoho' }).expect(200);
    expect(mails).toHaveLength(0); // never emailed, so no cancellation email either
  });
});

describe('retries never duplicate', () => {
  it('a Zoho timeout after the quote was created: Retry finds it by reference instead of creating a second one', async () => {
    const b = await booking(mhDealer);
    zoho.next = 'timeout-after-create';
    const created = zoho.created.length;
    const r = await send(b);
    expect(r.body.status).toBe('FAILED_QUOTE');
    expect(await prisma.zohoDocument.count({ where: { type: 'QUOTE', paymentRequestId: r.body.id } })).toBe(0);

    const retry = await request(app).post(`/api/v1/payment-requests/${r.body.id}/retry`).set('Cookie', ops);
    expect(retry.body).toMatchObject({ status: 'SENT', error: null });
    expect(zoho.created.length).toBe(created + 1); // one estimate in Zoho, not two
    expect(await prisma.zohoDocument.count({ where: { type: 'QUOTE', paymentRequestId: r.body.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'PAYMENT_REQUEST_RETRIED', entityId: r.body.id } })).toBe(1);
  });

  it('a Razorpay failure keeps the quote; Retry creates only the link', async () => {
    const b = await booking(mhDealer);
    rzp.failNext = true;
    const created = zoho.created.length;
    const r = await send(b);
    expect(r.body).toMatchObject({ status: 'FAILED_LINK', error: expect.stringMatching(/Razorpay/) });
    expect((await quoteOf(r.body.id)).status).toBe('CREATED');

    mails.length = 0;
    const retry = await request(app).post(`/api/v1/payment-requests/${r.body.id}/retry`).set('Cookie', ops);
    expect(retry.body.status).toBe('SENT');
    expect(zoho.created.length).toBe(created + 1);
    expect(mails).toHaveLength(1);
    expect((await prisma.paymentRequest.findUniqueOrThrow({ where: { id: r.body.id } })).razorpayLinkId).toBeTruthy();
    // Nothing left to retry.
    expect((await request(app).post(`/api/v1/payment-requests/${r.body.id}/retry`).set('Cookie', ops)).body.error.code).toBe('NOTHING_TO_RETRY');
  });

  it('the safety-net job does nothing once the request was sent', async () => {
    const jobs = await prisma.job.findMany({ where: { type: 'CREATE_QUOTE_AND_LINK' } });
    expect(jobs.length).toBeGreaterThan(0);
    expect(jobs.every((j) => j.nextRunAt.getTime() > Date.now() + 5 * 60_000)).toBe(true);
  });
});

describe('cancel and resend', () => {
  it('resend sends the same quote PDF and link in the booking thread; cancel declines the quote in Zoho', async () => {
    const b = await booking(mhDealer);
    const r = await send(b);
    const req = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: r.body.id } });
    const q = await quoteOf(req.id);

    await request(app).post(`/api/v1/payment-requests/${req.id}/resend`).set('Cookie', ops).expect(200);
    const again = mails.at(-1)!;
    expect(again.attachments?.map((a) => a.filename)).toEqual([`${q.zohoNumber}.pdf`]);
    expect(again.html).toContain(req.shortUrl!);
    expect(again.inReplyTo).toBeTruthy();
    expect(again.references?.length).toBeGreaterThan(0);

    await request(app).post(`/api/v1/payment-requests/${req.id}/cancel`).set('Cookie', ops).send({ reason: 'Dealer asked to cancel' }).expect(200);
    await runDueJobs();
    expect((await zoho.getEstimate(q.zohoId!)).status).toBe('declined');
    expect(await quoteOf(req.id)).toMatchObject({ zohoStatus: 'declined' });
    expect(await prisma.auditLog.count({ where: { action: 'QUOTE_DECLINED', entityId: q.id } })).toBe(1);
    expect(mails.at(-1)!.template).toBe('PAYMENT_CANCELLED');
  });
});

describe('refused while Zoho is not set up', () => {
  it('needs the stage item and the tax mapping; the preview says why', async () => {
    const b = await booking(mhDealer);
    await prisma.oemPricing.update({ where: { oemId: HONDA_OEM_ID }, data: { surveyZohoItemId: null } });
    const preview = await request(app).get(`/api/v1/bookings/${b}/stages/SURVEY/requests/preview?channel=RAZORPAY_LINK`).set('Cookie', ops);
    expect(preview.body).toMatchObject({ allowed: false, reason: expect.stringMatching(/No Zoho item for Site Survey/) });
    const r = await send(b);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('ZOHO_NOT_CONFIGURED');
    await prisma.oemPricing.update({ where: { oemId: HONDA_OEM_ID }, data: { surveyZohoItemId: 'mock-item-survey' } });

    await prisma.setting.update({ where: { key: 'accounting_rules' }, data: { value: { zohoTaxIntraId: null, zohoTaxInterId: 'mock-tax-igst18' } } });
    expect((await send(b)).body.error).toMatchObject({ code: 'ZOHO_NOT_CONFIGURED', message: expect.stringMatching(/CGST \+ SGST/) });
    await prisma.setting.update({ where: { key: 'accounting_rules' }, data: { value: { zohoTaxIntraId: 'mock-tax-gst18', zohoTaxInterId: 'mock-tax-igst18' } } });
    expect((await send(b)).body.status).toBe('SENT');
  });
});
