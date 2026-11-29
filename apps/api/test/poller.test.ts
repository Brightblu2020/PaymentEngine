/** Missed-webhook poller: picks up captured payments and closed QRs straight from Razorpay. */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { pollOpenRequests } from '../src/services/poller.js';
import { setRazorpayClient } from '../src/services/razorpay/index.js';
import { MockRazorpayClient } from '../src/services/razorpay/mock.js';
import type { GatewayPayment } from '../src/services/razorpay/types.js';
import { resetDb, seedPricing, userWithCookie } from './helpers.js';

const app = createApp();
registerAllJobHandlers();

/** Mock client whose fetch results the test controls. */
class ScriptedClient extends MockRazorpayClient {
  links = new Map<string, { status: string; payments: GatewayPayment[] }>();
  qrs = new Map<string, { status: string; closeReason: string | null; payments: GatewayPayment[] }>();
  override async fetchLink(id: string) {
    return this.links.get(id) ?? { status: 'created', payments: [] };
  }
  override async fetchQr(id: string) {
    return this.qrs.get(id) ?? { status: 'active', closeReason: null, payments: [] };
  }
}
const client = new ScriptedClient();

let ops = { id: '', cookie: '' };
let admin = { id: '', cookie: '' };
let accountant = { id: '', cookie: '' };

beforeAll(async () => {
  setRazorpayClient(client);
  await resetDb();
  await seedPricing();
  ops = await userWithCookie('OPERATIONS');
  admin = await userWithCookie('ADMIN');
  accountant = await userWithCookie('ACCOUNTANT');
  const dealer = await prisma.dealer.create({ data: { name: 'Poll Honda', dealerCode: 'PL-1', emails: ['a@poll.example'], state: 'Karnataka' } });
  for (const id of ['HND-POLL-1', 'HND-POLL-2']) {
    await request(app)
      .post('/api/v1/bookings')
      .set('Cookie', ops.cookie)
      .send({ bookingId: id, customerName: 'Poll Test', phone: '9845011122', email: 'p@example.com', address: '1 Rd', city: 'Bengaluru', state: 'Karnataka', pincode: '560001', carModel: 'Honda e:Ny1', dealerId: dealer.id })
      .expect(201);
  }
});

afterAll(() => setRazorpayClient(new MockRazorpayClient()));

describe('pollOpenRequests', () => {
  it('captures a paid link that never sent a webhook, once', async () => {
    const res = await request(app).post('/api/v1/bookings/HND-POLL-1/stages/SURVEY/requests').set('Cookie', ops.cookie).send({ channel: 'RAZORPAY_LINK' });
    expect(res.status).toBe(201);
    const r = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: res.body.id } });
    client.links.set(r.razorpayLinkId!, { status: 'paid', payments: [{ id: 'pay_polled1', amount: 177000, status: 'captured', method: 'netbanking', created_at: Math.floor(Date.now() / 1000) }] });

    const first = await pollOpenRequests();
    expect(first).toMatchObject({ captured: 1, errors: [] });
    const survey = await prisma.bookingStage.findUniqueOrThrow({ where: { bookingId_stage: { bookingId: 'HND-POLL-1', stage: 'SURVEY' } } });
    expect(survey.status).toBe('INITIATE_SURVEY');
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'PAYMENT_CAPTURED' } });
    expect(audit.after).toMatchObject({ source: 'poller' });

    // The request is PAID now, so a second run does not even look at it.
    const second = await pollOpenRequests();
    expect(second.captured).toBe(0);
    expect(await prisma.payment.count({ where: { razorpayPaymentId: 'pay_polled1' } })).toBe(1);
  });

  it('queues a QR re-issue when Razorpay closed it unpaid', async () => {
    const res = await request(app).post('/api/v1/bookings/HND-POLL-2/stages/SURVEY/requests').set('Cookie', ops.cookie).send({ channel: 'RAZORPAY_QR' });
    const r = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: res.body.id } });
    client.qrs.set(r.razorpayQrId!, { status: 'closed', closeReason: 'on_demand', payments: [] });
    const result = await pollOpenRequests();
    expect(result.qrClosed).toBe(1);
    expect(await prisma.job.count({ where: { type: 'REISSUE_QR', refId: r.id } })).toBe(1);
  });

  it('manual trigger: Admin allowed, Accountant 403', async () => {
    expect((await request(app).post('/api/v1/razorpay/poll').set('Cookie', accountant.cookie)).status).toBe(403);
    const ok = await request(app).post('/api/v1/razorpay/poll').set('Cookie', admin.cookie);
    expect(ok.status).toBe(200);
    expect(ok.body).toHaveProperty('checked');
  });
});
