/**
 * Step 6e: Razorpay settlements. The T+2 expected date (cut-off, Sunday skip on/off, bank holidays), settlement
 * rules and the holiday list, fetching and matching settlements to payments and refunds, the late / missing /
 * fee flags (and when they fire), fee totals, the Settlements screen's permissions and posting fees to Zoho.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { MockRazorpayClient } from '../src/services/razorpay/mock.js';
import { setRazorpayClient, signWebhook } from '../src/services/razorpay/index.js';
import type { GatewaySettlement, GatewaySettlementItem } from '../src/services/razorpay/types.js';
import { expectedSettlementDate } from '../src/services/settlementDates.js';
import { settlementFindings } from '../src/services/settlements.js';
import { MockZohoClient, setZohoClient } from '../src/services/zoho/index.js';
import { createDealer, HONDA_OEM_ID, resetDb, seedPricing, userWithCookie } from './helpers.js';

const app = createApp();
const U: Record<string, string> = {};
let dealerId = '';
const DAY = 86_400_000;
const ist = (s: string) => new Date(`${s}+05:30`);
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const RULES = { day0CutoffTime: '23:59', sundayIsSkipDay: true, settlementCreditTime: '21:00' };

/** Razorpay mock whose settlements a test can replace (null = the normal T+2 mock). */
class StubRazorpay extends MockRazorpayClient {
  stub: { settlements: GatewaySettlement[]; items: GatewaySettlementItem[] } | null = null;
  override async listSettlements(from: Date, to: Date) {
    if (!this.stub) return super.listSettlements(from, to);
    const paymentSettlement: Record<string, string> = {};
    for (const i of this.stub.items) if (i.type === 'payment') paymentSettlement[i.entity_id] = i.settlement_id;
    return { ...this.stub, paymentSettlement };
  }
}
const rzp = new StubRazorpay();
const zoho = new MockZohoClient();

const webhook = (body: object) => {
  const raw = JSON.stringify(body);
  return request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', signWebhook(raw, 'test_webhook_secret')).set('X-Razorpay-Event-Id', `evt_${Math.random()}`).send(raw).expect(200);
};
let n = 0;
/** A Survey paid at `at` through the link webhook; returns the payment. */
async function paid(at: Date) {
  const b = await request(app).post('/api/v1/bookings').set('Cookie', U.OPS!).send({ bookingId: `ST-${++n}`, oemId: HONDA_OEM_ID, dealerId, chargerSku: 'JOLT-LITE' });
  const r = await request(app).post(`/api/v1/bookings/${b.body.publicId}/stages/SURVEY/requests`).set('Cookie', U.OPS!).send({ channel: 'RAZORPAY_LINK' });
  const req = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: r.body.id } });
  const payId = `pay_st_${n}`;
  await webhook({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: req.razorpayLinkId } }, payment: { entity: { id: payId, amount: Number(req.amountPaise), method: 'upi', created_at: Math.floor(at.getTime() / 1000) } } } });
  return prisma.payment.findUniqueOrThrow({ where: { razorpayPaymentId: payId } });
}

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  registerAllJobHandlers();
  setRazorpayClient(rzp);
  setZohoClient(zoho);
  U.ADMIN = (await userWithCookie('ADMIN')).cookie;
  U.MANAGER = (await userWithCookie('MANAGER')).cookie;
  U.ACCOUNTANT = (await userWithCookie('ACCOUNTANT')).cookie;
  U.OPS = (await userWithCookie('OPERATIONS')).cookie;
  dealerId = (await createDealer({ name: 'Pune Motors', emails: ['acc@pune.example'], gstin: '27AABCP1234F1ZU', state: 'Maharashtra' }, 'ST-MH')).id;
});
afterAll(() => {
  setRazorpayClient(new MockRazorpayClient());
  setZohoClient(new MockZohoClient());
});

describe('expected settlement date (T+2 working days)', () => {
  const exp = (at: string, rules = RULES, holidays: string[] = []) => ymd(expectedSettlementDate(ist(at), rules, new Set(holidays)));
  // 2026-12-07 is a Monday.
  it('a weekday payment settles 2 days later', () => {
    expect(exp('2026-12-07T10:00:00')).toBe('2026-12-09');
    expect(exp('2026-12-08T18:00:00')).toBe('2026-12-10');
  });
  it('Day 2 on a bank holiday moves to the next banking day', () => {
    expect(exp('2026-12-07T10:00:00', RULES, ['2026-12-09'])).toBe('2026-12-10');
    expect(exp('2026-12-07T10:00:00', RULES, ['2026-12-09', '2026-12-10'])).toBe('2026-12-11');
    expect(exp('2026-12-10T10:00:00', RULES, ['2026-12-12'])).toBe('2026-12-14'); // Sat holiday, Sun skipped
  });
  it('Sunday as a skip day: on, Sundays are not counted; off, they are', () => {
    expect(exp('2026-12-11T10:00:00')).toBe('2026-12-14'); // Fri → Mon
    expect(exp('2026-12-12T10:00:00')).toBe('2026-12-15'); // Sat → Mon (Day 1) → Tue
    expect(exp('2026-12-12T10:00:00', { ...RULES, sundayIsSkipDay: false })).toBe('2026-12-14');
    expect(exp('2026-12-13T10:00:00', { ...RULES, sundayIsSkipDay: false })).toBe('2026-12-15'); // Sun payment, off
  });
  it('a payment after the Day-0 cut-off counts as the next day', () => {
    expect(exp('2026-12-07T23:59:30')).toBe('2026-12-09'); // not after 23:59
    expect(exp('2026-12-07T20:30:00', { ...RULES, day0CutoffTime: '20:00' })).toBe('2026-12-10');
  });
  it('is stored on the payment at capture, with the saved holidays', async () => {
    const at = new Date(Date.now() - DAY);
    const exp2 = expectedSettlementDate(at, RULES, new Set());
    await request(app).post('/api/v1/settings/bank-holidays').set('Cookie', U.ADMIN!).send({ date: ymd(exp2), name: 'Test holiday' }).expect(201);
    const p = await paid(at);
    expect(ymd(p.expectedSettlementDate!)).toBe(ymd(expectedSettlementDate(at, RULES, new Set([ymd(exp2)]))));
    expect(ymd(p.expectedSettlementDate!)).not.toBe(ymd(exp2));
    await request(app).delete(`/api/v1/settings/bank-holidays/${ymd(exp2)}`).set('Cookie', U.ADMIN!).expect(200);
  });
});

describe('settlement rules and the holiday list', () => {
  it('rules are saved versioned and audited; only settings.company may change them', async () => {
    await request(app).put('/api/v1/settings/settlements').set('Cookie', U.ADMIN!).send({ day0CutoffTime: '23:30', sundayIsSkipDay: true, settlementCreditTime: '21:00' }).expect(200);
    expect((await request(app).get('/api/v1/settings').set('Cookie', U.ADMIN!)).body.settlement).toMatchObject({ day0CutoffTime: '23:30' });
    expect(await prisma.settingsHistory.count({ where: { key: 'settlement_rules' } })).toBe(1);
    expect((await request(app).put('/api/v1/settings/settlements').set('Cookie', U.ADMIN!).send({ day0CutoffTime: '25:00', sundayIsSkipDay: true, settlementCreditTime: '21:00' })).status).toBe(400);
    expect((await request(app).put('/api/v1/settings/settlements').set('Cookie', U.MANAGER!).send(RULES)).status).toBe(403);
    await request(app).put('/api/v1/settings/settlements').set('Cookie', U.ADMIN!).send(RULES).expect(200);
  });

  it('a CSV upload saves the valid rows, renames existing dates and lists the bad ones', async () => {
    await request(app).post('/api/v1/settings/bank-holidays').set('Cookie', U.ADMIN!).send({ date: '2027-01-26', name: 'Republic' }).expect(201);
    const csv = 'date,name\n2027-01-26,Republic Day\n15-08-2027,Independence Day\n2027-02-30,Bad date\n2027-10-02,\n';
    const r = await request(app).post('/api/v1/settings/bank-holidays/upload').set('Cookie', U.ADMIN!).send({ csv });
    expect(r.body).toMatchObject({ saved: 2, added: 1, updated: 1 });
    expect(r.body.errors.map((e: { line: number }) => e.line)).toEqual([4, 5]);
    expect((await prisma.bankHoliday.findUniqueOrThrow({ where: { date: new Date('2027-01-26T00:00:00Z') } })).name).toBe('Republic Day');
    expect(await prisma.bankHoliday.count({ where: { date: new Date('2027-08-15T00:00:00Z') } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'BANK_HOLIDAYS_UPLOADED' } })).toBe(1);
  });
});

describe('fetch and match', () => {
  it('settlements and their lines are matched to payments and refunds, and fees add up', async () => {
    const p = await paid(new Date(Date.now() - 6 * DAY)); // its T+2 date is in the past
    const r = await request(app).post('/api/v1/settlements/fetch').set('Cookie', U.MANAGER!);
    expect(r.status).toBe(200);
    expect(r.body.settlements).toBeGreaterThan(0);

    const fresh = await prisma.payment.findUniqueOrThrow({ where: { id: p.id } });
    expect(fresh.settlementId).toMatch(/^setl_mock/);
    const s = await prisma.razorpaySettlement.findUniqueOrThrow({ where: { id: fresh.settlementId! }, include: { items: true } });
    const line = s.items.find((i) => i.paymentId === p.id)!;
    expect(line).toMatchObject({ type: 'PAYMENT', entityId: p.razorpayPaymentId, amountPaise: p.amountPaise });
    expect(line.feePaise).toBe(BigInt(Math.round(Number(p.amountPaise) * 0.02)));
    expect(s.feesPaise).toBe(s.items.reduce((n, i) => n + i.feePaise, 0n));
    expect(s.taxPaise).toBe(s.items.reduce((n, i) => n + i.taxPaise, 0n));
    expect(s.grossPaise).toBe(s.amountPaise + s.feesPaise + s.taxPaise);
    expect(ymd(s.expectedDate!)).toBe(ymd(fresh.expectedSettlementDate!));
    expect(await prisma.auditLog.count({ where: { action: 'SETTLEMENTS_FETCHED' } })).toBe(1);

    // The screen: On time, with the payment's booking and dealer in the detail.
    const list = await request(app).get('/api/v1/settlements').set('Cookie', U.ACCOUNTANT!);
    expect(list.body.items.find((x: { id: string }) => x.id === s.id)).toMatchObject({ timing: 'ON_TIME', netPaise: Number(s.amountPaise) });
    const detail = await request(app).get(`/api/v1/settlements/${s.id}`).set('Cookie', U.ACCOUNTANT!);
    expect(detail.body.items.find((i: { entityId: string }) => i.entityId === p.razorpayPaymentId).payment.covers[0]).toMatchObject({ dealer: 'Pune Motors', invoiceNumber: null });
  });

  it('Accountant views but cannot fetch; Operations sees nothing', async () => {
    expect((await request(app).post('/api/v1/settlements/fetch').set('Cookie', U.ACCOUNTANT!)).status).toBe(403);
    expect((await request(app).get('/api/v1/settlements').set('Cookie', U.OPS!)).status).toBe(403);
  });
});

describe('late, missing and fee flags', () => {
  it('a payment past its expected date in no settlement is late; with a settlement that day but without it, missing', async () => {
    const late = await paid(new Date(Date.now() - 6 * DAY));
    const missing = await paid(new Date(Date.now() - 6 * DAY));
    const day = ymd(missing.expectedSettlementDate!);
    rzp.stub = {
      settlements: [{ id: 'setl_other', amount: 1000, fees: 20, tax: 4, utr: 'UTR1', status: 'processed', created_at: Math.floor(Date.parse(`${day}T14:00:00Z`) / 1000) }],
      items: [{ settlement_id: 'setl_other', entity_id: 'pay_someone_else', type: 'payment', amount: 1024, fee: 20, tax: 4 }],
    };
    // The late payment's day (the day before) has no settlement at all.
    await prisma.payment.update({ where: { id: late.id }, data: { expectedSettlementDate: new Date(Date.parse(`${day}T00:00:00Z`) - DAY) } });
    await request(app).post('/api/v1/settlements/fetch').set('Cookie', U.ADMIN!).expect(200);
    rzp.stub = null;
    const items = await prisma.reconciliationItem.findMany({ where: { razorpayId: { in: [late.razorpayPaymentId, missing.razorpayPaymentId] } } });
    const kind = (id: string) => items.find((i) => i.razorpayId === id)?.kind;
    expect(kind(late.razorpayPaymentId)).toBe('SETTLEMENT_LATE');
    expect(kind(missing.razorpayPaymentId)).toBe('SETTLEMENT_MISSING_PAYMENT');
    expect((await prisma.settlementItem.findFirstOrThrow({ where: { entityId: 'pay_someone_else' } })).paymentId).toBeNull(); // not in our records
  });

  it("today's expected settlements are late only after the credit time + 15 min (IST)", async () => {
    const p = await paid(new Date(Date.now() - 2 * DAY));
    const today = ymd(new Date(Date.now() + 330 * 60_000));
    await prisma.payment.update({ where: { id: p.id }, data: { settlementId: null, expectedSettlementDate: new Date(`${today}T00:00:00Z`) } });
    const since = new Date(Date.now() - 10 * DAY);
    const at = (hhmm: string) => ist(`${today}T${hhmm}:00`).getTime();
    expect((await settlementFindings(since, at('21:10'))).some((f) => f.razorpayId === p.razorpayPaymentId)).toBe(false);
    expect((await settlementFindings(since, at('21:16'))).find((f) => f.razorpayId === p.razorpayPaymentId)?.kind).toBe('SETTLEMENT_LATE');
  });

  it('a fee in the settlement line that differs from the payment is flagged', async () => {
    const p = await paid(new Date(Date.now() - 6 * DAY));
    await request(app).post('/api/v1/settlements/fetch').set('Cookie', U.ADMIN!).expect(200);
    await prisma.payment.update({ where: { id: p.id }, data: { feePaise: 1n, taxPaise: 1n } });
    const f = (await settlementFindings(new Date(Date.now() - 10 * DAY))).find((x) => x.razorpayId === p.razorpayPaymentId);
    expect(f).toMatchObject({ kind: 'SETTLEMENT_FEE_MISMATCH', expected: { feePaise: 1, taxPaise: 1 } });
  });
});

describe('Razorpay fees to Zoho', () => {
  it('when on, each new settlement posts its fees + GST as one Zoho expense, once', async () => {
    await prisma.setting.update({
      where: { key: 'accounting_rules' },
      data: { value: { zohoTaxIntraId: 'mock-tax-gst18', zohoTaxInterId: 'mock-tax-igst18', postRazorpayFeesToZoho: true, zohoFeeExpenseAccountId: 'acc-fees', zohoFeePaidThroughAccountId: 'acc-rzp' } },
    });
    rzp.stub = {
      settlements: [{ id: 'setl_fees_1', amount: 97_640, fees: 2_000, tax: 360, utr: 'UTRFEES', status: 'processed', created_at: Math.floor((Date.now() - DAY) / 1000) }],
      items: [{ settlement_id: 'setl_fees_1', entity_id: 'pay_fee_x', type: 'payment', amount: 100_000, fee: 2_000, tax: 360 }],
    };
    await request(app).post('/api/v1/settlements/fetch').set('Cookie', U.ADMIN!).expect(200);
    await runDueJobs();
    const s = await prisma.razorpaySettlement.findUniqueOrThrow({ where: { id: 'setl_fees_1' } });
    expect(s.zohoExpenseId).toBeTruthy();
    expect((await zoho.findExpenseByReference('setl_fees_1'))?.totalPaise).toBe(2_360);
    // Fetching again creates no second expense (the settlement is not new any more).
    await request(app).post('/api/v1/settlements/fetch').set('Cookie', U.ADMIN!).expect(200);
    await runDueJobs();
    rzp.stub = null;
    expect(await prisma.auditLog.count({ where: { action: 'SETTLEMENT_FEES_POSTED', entityId: 'setl_fees_1' } })).toBe(1);
  });
});
