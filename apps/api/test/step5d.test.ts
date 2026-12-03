/** Step 5d: one email thread per booking, cancellation + refund emails, editable subjects. */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { getEmailSender, NodemailerSender, setEmailSender, type EmailSender } from '../src/services/email.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { signWebhook } from '../src/services/razorpay/index.js';
import { resetDb, seedPricing, userWithCookie, bid, createDealer, HONDA_OEM_ID } from './helpers.js';

const app = createApp();
registerAllJobHandlers();

/** Records what nodemailer (JSON transport) actually builds: from, reply-to, threading headers. */
type Sent = { subject: string; from: { address: string }; replyTo?: unknown; inReplyTo?: string; references?: string | string[]; messageId: string };
const sent: Sent[] = [];
const original = getEmailSender();
class Recorder implements EmailSender {
  private inner = new NodemailerSender();
  async send(mail: Parameters<EmailSender['send']>[0]) {
    const info = (await this.inner.send(mail)) as { message: string };
    sent.push(JSON.parse(info.message) as Sent);
    return info;
  }
}

let ops = { id: '', cookie: '' };
let manager = { id: '', cookie: '' };
let admin = { id: '', cookie: '' };
let dealerId = '';
const B = 'HND-THREAD-1';

const webhook = (body: object) => {
  const raw = JSON.stringify(body);
  return request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', signWebhook(raw, 'test_webhook_secret')).set('X-Razorpay-Event-Id', `evt_${Math.random()}`).send(raw).expect(200);
};
const sendRequest = async (bookingId: string, stage: string, channel = 'RAZORPAY_LINK') => {
  const r = await request(app).post(`/api/v1/bookings/${bookingId}/stages/${stage}/requests`).set('Cookie', ops.cookie).send({ channel });
  expect(r.status).toBe(201);
  return prisma.paymentRequest.findUniqueOrThrow({ where: { id: r.body.id } });
};
const pay = async (req: { razorpayLinkId: string | null; amountPaise: bigint }, payId: string) => {
  const payment = { entity: { id: payId, amount: Number(req.amountPaise), method: 'upi' } };
  await webhook({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: req.razorpayLinkId } }, payment } });
  await runDueJobs();
};
const logs = async (ref: string) => prisma.emailLog.findMany({ where: { bookingId: await bid(ref), status: 'SENT' }, orderBy: { createdAt: 'asc' } });

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  setEmailSender(new Recorder());
  ops = await userWithCookie('OPERATIONS');
  manager = await userWithCookie('MANAGER');
  admin = await userWithCookie('ADMIN');
  dealerId = (await createDealer({ name: 'Thread Honda', emails: ['accounts@thread.example'], state: 'Maharashtra', gstin: '27AABCA9012G1ZZ' }, 'TH-1')).id;
  for (const id of [B, 'HND-THREAD-2']) await request(app).post('/api/v1/bookings').set('Cookie', ops.cookie).send({ chargerSku: 'JOLT-LITE', bookingId: id, dealerId }).expect(201);
});

afterAll(() => setEmailSender(original));

describe('one thread per booking', () => {
  it('survey request starts the thread; receipt and the kit request reply in it', async () => {
    const survey = await sendRequest(B, 'SURVEY');
    let b = await prisma.booking.findFirstOrThrow({ where: { oemBookingId: B } });
    const root = b.emailThreadRootMessageId!;
    expect(root).toBeTruthy();
    expect(b.emailThreadSubject).toBe(`Payment request – Booking ${B} – BrightBlu`); // placeholders render

    await pay(survey, 'pay_thread_survey');
    const kit = await sendRequest(B, 'INSTALLATION_KIT');
    void kit;
    const all = await logs(B);
    expect(all.map((l) => l.template)).toEqual(['PAYMENT_REQUEST_LINK', 'RECEIPT', 'PAYMENT_REQUEST_LINK']);
    // every later email replies to the one before it, with the "Re: <thread subject>" subject
    for (let i = 1; i < all.length; i++) {
      expect(all[i]!.inReplyTo).toBe(all[i - 1]!.messageId);
      expect(all[i]!.subject).toBe(`Re: ${b.emailThreadSubject}`);
    }
    const kitMail = sent.find((m) => m.messageId === all[2]!.messageId)!;
    const refs = Array.isArray(kitMail.references) ? kitMail.references : String(kitMail.references).split(/\s+/);
    expect(refs[0]).toBe(root); // References start with the root
    expect(refs).toContain(all[1]!.messageId);
    b = await prisma.booking.findFirstOrThrow({ where: { oemBookingId: B } });
    expect(b.emailThreadRootMessageId).toBe(root);
    expect(b.emailThreadLastMessageId).toBe(all[2]!.messageId);
  });

  it('every email is from the accounts address, and replies go back to it (Step 6a)', () => {
    expect(sent.length).toBeGreaterThan(0);
    for (const m of sent) {
      expect(m.from.address).toBe('accounts.receivable@brightblu.test');
      expect(m.replyTo).toEqual([expect.objectContaining({ address: 'accounts.receivable@brightblu.test' })]);
    }
  });
});

describe('cancellation emails', () => {
  it('a manual cancel emails the dealer in the thread (reason only when ticked)', async () => {
    const kit = await prisma.paymentRequest.findFirstOrThrow({ where: { bookingStage: { booking: { oemBookingId: B }, stage: 'INSTALLATION_KIT' }, status: 'SENT' } });
    await request(app).post(`/api/v1/payment-requests/${kit.id}/cancel`).set('Cookie', ops.cookie).send({ reason: 'Wrong amount quoted', includeReasonInEmail: true }).expect(200);
    await runDueJobs();
    const last = (await logs(B)).at(-1)!;
    expect(last.template).toBe('PAYMENT_CANCELLED');
    const mail = sent.find((m) => m.messageId === last.messageId) as Sent & { text?: string };
    expect(mail.text).toMatch(/no longer valid/);
    expect(mail.text).toMatch(/Wrong amount quoted/);
  });

  it('paying a link sends no cancellation email', async () => {
    const link = await sendRequest('HND-THREAD-2', 'SURVEY', 'RAZORPAY_LINK');
    await pay(link, 'pay_thread2_survey');
    expect((await logs('HND-THREAD-2')).map((l) => l.template)).not.toContain('PAYMENT_CANCELLED');
  });
});

describe('refund emails', () => {
  it('PROCESSED emails the dealer in the thread; REJECTED sends nothing', async () => {
    const p2 = await prisma.payment.findUniqueOrThrow({ where: { razorpayPaymentId: 'pay_thread2_survey' } });
    const rej = await request(app).post(`/api/v1/payments/${p2.id}/refunds`).set('Cookie', ops.cookie).send({ amountPaise: 177000, reason: 'Duplicate request by dealer' });
    await request(app).post(`/api/v1/refunds/${rej.body.id}/reject`).set('Cookie', manager.cookie).send({}).expect(200);
    await runDueJobs();
    expect((await logs('HND-THREAD-2')).map((l) => l.template)).not.toContain('REFUND_PROCESSED');

    const p1 = await prisma.payment.findUniqueOrThrow({ where: { razorpayPaymentId: 'pay_thread_survey' } });
    const ok = await request(app).post(`/api/v1/payments/${p1.id}/refunds`).set('Cookie', ops.cookie).send({ amountPaise: 177000, reason: 'Customer cancelled the survey' });
    await request(app).post(`/api/v1/refunds/${ok.body.id}/approve`).set('Cookie', manager.cookie).send({}).expect(200);
    const r = await prisma.refund.findUniqueOrThrow({ where: { id: ok.body.id } });
    await webhook({ event: 'refund.processed', payload: { refund: { entity: { id: r.razorpayRefundId, payment_id: 'pay_thread_survey', amount: 177000, status: 'processed' } } } });
    await runDueJobs();
    const last = (await logs(B)).at(-1)!;
    expect(last.template).toBe('REFUND_PROCESSED');
    const mail = sent.find((m) => m.messageId === last.messageId) as Sent & { text?: string };
    expect(mail.text).toContain(r.razorpayRefundId!);
    expect(mail.text).toMatch(/full refund of ₹1,770/);
  });
});

describe('editable subjects', () => {
  it('a custom in-thread subject without "Keep in thread" is sent as written, with a warning logged', async () => {
    const res = await request(app)
      .put(`/api/v1/oems/${HONDA_OEM_ID}/email`)
      .set('Cookie', admin.cookie)
      .send({ senderName: null, showLogo: false, templates: { PAYMENT_FAILED: { subject: 'Payment failed – {booking_id}', body: 'Payment failed: {reason}', keepInThread: false } } });
    expect(res.status).toBe(200);
    const bad = await request(app)
      .put(`/api/v1/oems/${HONDA_OEM_ID}/email`)
      .set('Cookie', admin.cookie)
      .send({ senderName: null, showLogo: false, templates: { RECEIPT: { subject: 'Receipt {nope}', body: 'x', keepInThread: true } } });
    expect(bad.status).toBe(422);
    expect(bad.body.error.details.problems.RECEIPT).toEqual(['{nope}']);

    const req = await sendRequest('HND-THREAD-2', 'INSTALLATION_KIT');
    await webhook({ event: 'payment.failed', payload: { payment: { entity: { id: 'pay_thread2_fail', amount: Number(req.amountPaise), error_description: 'Bank declined', notes: { payment_request_id: req.id } } } } });
    await runDueJobs();
    const failed = (await logs('HND-THREAD-2')).at(-1)!;
    expect(failed.template).toBe('PAYMENT_FAILED');
    expect(failed.subject).toBe('Payment failed – HND-THREAD-2');
    expect(failed.warning).toMatch(/new conversation/);
    expect(failed.inReplyTo).not.toBeNull(); // still threaded by headers
  });
});
