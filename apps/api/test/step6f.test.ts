/**
 * Step 6f: the Accounts view (Zoho documents by IST day, totals, exports, the payment chain), the updated
 * reports, every Zoho reconciliation flag on seeded bad data, and Accountant vs Operations permissions.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { istRange } from '../src/routes/accounts.js';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { MockRazorpayClient } from '../src/services/razorpay/mock.js';
import { setRazorpayClient, signWebhook } from '../src/services/razorpay/index.js';
import { MockZohoClient, setZohoClient } from '../src/services/zoho/index.js';
import { createDealer, HONDA_OEM_ID, resetDb, seedPricing, userWithCookie } from './helpers.js';

const app = createApp();
const U: Record<string, string> = {};
let dealerId = '';
const DAY = 86_400_000;
const HOUR = 3_600_000;
const ist = (s: string) => new Date(`${s}+05:30`);
const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const istDay = (offset: number) => new Date(Date.now() + 330 * 60_000 - offset * DAY).toISOString().slice(0, 10);

const webhook = (body: object) => {
  const raw = JSON.stringify(body);
  return request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', signWebhook(raw, 'test_webhook_secret')).set('X-Razorpay-Event-Id', `evt_${Math.random()}`).send(raw).expect(200);
};
const runJobs = async () => {
  for (let i = 0; i < 8; i++) await runDueJobs();
};
let n = 0;
/** A sent Survey request (quote + link). */
async function sent() {
  const b = await request(app).post('/api/v1/bookings').set('Cookie', U.OPS!).send({ bookingId: `AC-${++n}`, oemId: HONDA_OEM_ID, dealerId, chargerSku: 'JOLT-LITE' });
  const r = await request(app).post(`/api/v1/bookings/${b.body.publicId}/stages/SURVEY/requests`).set('Cookie', U.OPS!).send({ channel: 'RAZORPAY_LINK' });
  return prisma.paymentRequest.findUniqueOrThrow({ where: { id: r.body.id } });
}
/** That request paid at `at`; the after-payment jobs run. Returns the payment. */
async function pay(req: { razorpayLinkId: string | null; amountPaise: bigint }, at: Date) {
  const payId = `pay_ac_${++n}`;
  await webhook({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: req.razorpayLinkId } }, payment: { entity: { id: payId, amount: Number(req.amountPaise), method: 'upi', created_at: Math.floor(at.getTime() / 1000) } } } });
  await runJobs();
  return prisma.payment.findUniqueOrThrow({ where: { razorpayPaymentId: payId }, include: { allocations: true } });
}
const docs = (range: string, extra = '', who = 'ACCOUNTANT') => request(app).get(`/api/v1/accounts/documents?range=${range}${extra}`).set('Cookie', U[who]!);

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  registerAllJobHandlers();
  setZohoClient(new MockZohoClient());
  setRazorpayClient(new MockRazorpayClient());
  for (const r of ['ADMIN', 'MANAGER', 'ACCOUNTANT'] as const) U[r] = (await userWithCookie(r)).cookie;
  U.OPS = (await userWithCookie('OPERATIONS')).cookie;
  dealerId = (await createDealer({ name: 'Pune Motors', emails: ['acc@pune.example'], gstin: '27AABCP1234F1ZU', state: 'Maharashtra' }, 'AC-MH')).id;
});
afterAll(() => {
  setZohoClient(new MockZohoClient());
  setRazorpayClient(new MockRazorpayClient());
});

describe('date filters (IST)', () => {
  it('Today / Yesterday / Day before follow the IST calendar day', () => {
    const before = ist('2026-12-07T23:59:00').getTime(); // 18:29 UTC
    const after = ist('2026-12-08T00:01:00').getTime(); // 18:31 UTC
    expect(istRange({ range: 'TODAY' }, before)).toEqual({ from: '2026-12-07', to: '2026-12-07' });
    expect(istRange({ range: 'TODAY' }, after)).toEqual({ from: '2026-12-08', to: '2026-12-08' });
    expect(istRange({ range: 'YESTERDAY' }, after)).toEqual({ from: '2026-12-07', to: '2026-12-07' });
    expect(istRange({ range: 'DAY_BEFORE' }, after)).toEqual({ from: '2026-12-06', to: '2026-12-06' });
    expect(istRange({ range: 'CUSTOM', from: '2026-12-01', to: '2026-12-07' })).toEqual({ from: '2026-12-01', to: '2026-12-07' });
  });

  it('a tax invoice paid at 23:59 IST yesterday is in Yesterday; one paid at 00:01 IST today is in Today', async () => {
    const late = await pay(await sent(), ist(`${istDay(1)}T23:59:00`));
    const early = await pay(await sent(), ist(`${istToday()}T00:01:00`));
    const ids = (r: { body: { items: { razorpayPaymentId: string }[] } }) => r.body.items.map((i) => i.razorpayPaymentId);
    const y = await docs('YESTERDAY');
    const t = await docs('TODAY');
    expect(ids(y)).toContain(late.razorpayPaymentId);
    expect(ids(y)).not.toContain(early.razorpayPaymentId);
    expect(ids(t)).toContain(early.razorpayPaymentId);
    expect(ids(t)).not.toContain(late.razorpayPaymentId);
    expect(t.body.items[0]).toMatchObject({ type: 'INVOICE', dealer: { name: 'Pune Motors', gstin: '27AABCP1234F1ZU' }, stage: 'SURVEY', hasPdf: true, settlement: { status: 'PENDING' } });
    expect((await docs('CUSTOM', '&from=2026-12-08&to=2026-12-01')).status).toBe(400);
  });

  it('totals equal the sum of the rows, and the CSV ends with the same totals (audited)', async () => {
    const r = await docs('CUSTOM', `&from=${istDay(2)}&to=${istToday()}`);
    const items = r.body.items as { taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; totalPaise: number }[];
    const sum = (k: keyof (typeof items)[number]) => items.reduce((s, i) => s + i[k], 0);
    expect(r.body.totals).toMatchObject({ count: items.length, taxablePaise: sum('taxablePaise'), cgstPaise: sum('cgstPaise'), sgstPaise: sum('sgstPaise'), igstPaise: sum('igstPaise'), totalPaise: sum('totalPaise') });
    const csv = await request(app).get(`/api/v1/accounts/documents/export.csv?range=CUSTOM&from=${istDay(2)}&to=${istToday()}`).set('Cookie', U.ACCOUNTANT!);
    expect(csv.status).toBe(200);
    const last = (csv.text as string).trim().split('\r\n').at(-1)!.split(',');
    expect(last[0]).toBe('TOTAL');
    expect(last[11]).toBe((sum('totalPaise') / 100).toFixed(2));
    expect(await prisma.auditLog.count({ where: { action: 'ACCOUNTS_EXPORTED' } })).toBe(1);
  });
});

describe('payment chain', () => {
  it('shows quote → tax invoice → payment entry → sales return → credit note → refund entry, and the settlement', async () => {
    const p = await pay(await sent(), new Date());
    const a = p.allocations[0]!;
    const rf = await request(app).post(`/api/v1/payments/${p.id}/refunds`).set('Cookie', U.OPS!).send({ amountPaise: Number(a.amountPaise), reason: 'Customer cancelled', allocationId: a.id });
    await request(app).post(`/api/v1/refunds/${rf.body.id}/approve`).set('Cookie', U.MANAGER!).send({}).expect(200);
    await runJobs();
    const refund = await prisma.refund.findUniqueOrThrow({ where: { id: rf.body.id } });
    await webhook({ event: 'refund.processed', payload: { refund: { entity: { id: refund.razorpayRefundId, payment_id: p.razorpayPaymentId, amount: Number(refund.amountPaise), status: 'processed' } } } });
    await runJobs();

    const c = await request(app).get(`/api/v1/accounts/payments/${p.id}/chain`).set('Cookie', U.ACCOUNTANT!);
    expect(c.status).toBe(200);
    const al = c.body.allocations[0];
    expect(al.quote).toMatchObject({ type: 'QUOTE', status: 'CREATED', number: expect.stringMatching(/^QT-/) });
    expect(al.invoice).toMatchObject({ type: 'INVOICE', status: 'CREATED', number: expect.stringMatching(/^INV-/), hasPdf: true });
    expect(al.paymentEntry).toMatchObject({ type: 'CUSTOMER_PAYMENT', status: 'CREATED' });
    expect(al.refunds[0]).toMatchObject({ status: 'PROCESSED', salesReturn: { status: 'CREATED' }, creditNote: { status: 'CREATED', hasPdf: true }, refundEntry: { status: 'CREATED' } });
    expect(c.body.settlement).toMatchObject({ status: 'PENDING', expectedDate: expect.any(String) });
    // Credit notes tab lists it.
    expect((await docs('TODAY', '&tab=CREDIT_NOTES')).body.items.some((d: { razorpayRefundId: string }) => d.razorpayRefundId === refund.razorpayRefundId)).toBe(true);
  });
});

describe('reports on Zoho documents', () => {
  it('collections show single/batch and the tax invoice; the refunds register shows the credit note', async () => {
    const col = await request(app).get(`/api/v1/reports/collections?from=${istDay(2)}&to=${istToday()}`).set('Cookie', U.ACCOUNTANT!);
    expect(col.status).toBe(200);
    expect(col.body.rows.some((r: { kind: string; invoice: string | null }) => r.kind === 'Single' && /^INV-/.test(r.invoice ?? ''))).toBe(true);
    const ref = await request(app).get(`/api/v1/reports/refunds?from=${istDay(2)}&to=${istToday()}`).set('Cookie', U.ADMIN!);
    expect(ref.body.rows.some((r: { creditNote: string | null }) => /^CN-/.test(r.creditNote ?? ''))).toBe(true);
  });
});

describe('reconciliation flags on seeded bad data', () => {
  it('every Zoho flag fires', async () => {
    const twoHoursAgo = new Date(Date.now() - 2 * HOUR);
    // Payment without tax invoice: its invoice failed in Zoho.
    const p1 = await pay(await sent(), twoHoursAgo);
    await prisma.zohoDocument.updateMany({ where: { paymentId: p1.id, type: 'INVOICE' }, data: { status: 'FAILED', zohoId: null, lastError: 'Tax invoice: Zoho refused' } });
    // Zoho payment entry missing: the invoice is there, its entry is not.
    const p2 = await pay(await sent(), twoHoursAgo);
    await prisma.zohoDocument.deleteMany({ where: { paymentId: p2.id, type: 'CUSTOMER_PAYMENT' } });
    // Quote or link failed: a request stuck at the link for over an hour.
    const stuck = await sent();
    await prisma.paymentRequest.update({ where: { id: stuck.id }, data: { status: 'FAILED_LINK', lastError: 'Razorpay: down', createdAt: twoHoursAgo } });
    // Link without its quote (a request of the quote flow).
    const noQuote = await sent();
    await prisma.zohoDocument.deleteMany({ where: { paymentRequestId: noQuote.id, type: 'QUOTE' } });
    // Zoho total differs on a quote.
    const badQuote = await sent();
    await prisma.zohoDocument.updateMany({ where: { paymentRequestId: badQuote.id, type: 'QUOTE' }, data: { status: 'FAILED', lastError: 'Zoho quote QT-1 total 1 paise differs from the request 2 paise' } });
    // Refund processed without a credit note; and a credit note left by a refund that failed at Razorpay.
    const p3 = await pay(await sent(), twoHoursAgo);
    const p4 = await pay(await sent(), twoHoursAgo);
    const refundOf = async (p: typeof p3) => {
      const a = p.allocations[0]!;
      const r = await request(app).post(`/api/v1/payments/${p.id}/refunds`).set('Cookie', U.OPS!).send({ amountPaise: Number(a.amountPaise), reason: 'Customer cancelled', allocationId: a.id });
      await request(app).post(`/api/v1/refunds/${r.body.id}/approve`).set('Cookie', U.MANAGER!).send({}).expect(200);
      await runJobs();
      return prisma.refund.findUniqueOrThrow({ where: { id: r.body.id } });
    };
    const r3 = await refundOf(p3);
    await prisma.zohoDocument.deleteMany({ where: { refundId: r3.id } });
    await prisma.refund.update({ where: { id: r3.id }, data: { status: 'PROCESSED', processedAt: twoHoursAgo } });
    const r4 = await refundOf(p4);
    await prisma.refund.update({ where: { id: r4.id }, data: { status: 'FAILED' } });

    const run = await request(app).post('/api/v1/reconciliation/run').set('Cookie', U.MANAGER!).send({ from: new Date(Date.now() - DAY).toISOString(), to: new Date(Date.now() + HOUR).toISOString() });
    expect(run.status).toBe(201);
    const items = await prisma.reconciliationItem.findMany({ where: { runId: run.body.id } });
    const has = (kind: string, razorpayId: string | null) => items.some((i) => i.kind === kind && i.razorpayId === razorpayId);
    expect(has('INVOICE_MISSING', p1.razorpayPaymentId)).toBe(true);
    expect(has('ZOHO_PAYMENT_MISSING', p2.razorpayPaymentId)).toBe(true);
    expect(has('QUOTE_LINK_FAILED', stuck.referenceId)).toBe(true);
    expect(has('QUOTE_LINK_FAILED', noQuote.referenceId)).toBe(true);
    expect(items.some((i) => i.kind === 'ZOHO_TOTAL_MISMATCH' && (i.actual as { error?: string }).error?.includes('differs'))).toBe(true);
    expect(has('REFUND_WITHOUT_CREDIT_NOTE', r3.razorpayRefundId)).toBe(true);
    expect(has('CREDIT_NOTE_WITHOUT_REFUND', r4.razorpayRefundId)).toBe(true);

    // The Accounts screen shows the open flags; each is resolved with a note in Reconciliation.
    const open = (await docs('TODAY')).body.openFlags.map((f: { kind: string }) => f.kind);
    expect(open).toEqual(expect.arrayContaining(['INVOICE_MISSING', 'QUOTE_LINK_FAILED', 'CREDIT_NOTE_WITHOUT_REFUND']));
    const item = items.find((i) => i.kind === 'QUOTE_LINK_FAILED')!;
    expect((await request(app).post(`/api/v1/reconciliation/items/${item.id}/resolve`).set('Cookie', U.MANAGER!).send({ note: 'Link created again by hand' })).status).toBe(200);
  });
});

describe('permissions', () => {
  it('Accountant views and exports; Operations has no Accounts view', async () => {
    expect((await docs('TODAY')).status).toBe(200);
    expect((await request(app).get('/api/v1/accounts/documents/export.pdf?range=TODAY').set('Cookie', U.ACCOUNTANT!)).status).toBe(200);
    expect((await docs('TODAY', '', 'OPS')).status).toBe(403);
    expect((await request(app).get('/api/v1/accounts/documents/export.csv?range=TODAY').set('Cookie', U.OPS!)).status).toBe(403);
    const anyPayment = await prisma.payment.findFirstOrThrow();
    expect((await request(app).get(`/api/v1/accounts/payments/${anyPayment.id}/chain`).set('Cookie', U.OPS!)).status).toBe(403);
    const me = await request(app).get('/api/v1/auth/me').set('Cookie', U.ACCOUNTANT!);
    expect(me.body.permissions).toEqual(expect.arrayContaining(['accounts.view', 'accounts.export', 'settlements.view']));
    expect(me.body.permissions).not.toContain('settlements.fetch');
  });
});
