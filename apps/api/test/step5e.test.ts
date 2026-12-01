/**
 * Step 5e: charger SKU on bookings, link-only payments, Admin self-approval of refunds.
 */
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { invoiceLineDescription } from '../src/services/invoices.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { signWebhook } from '../src/services/razorpay/index.js';
import { EXAMPLE_SKU_ID, resetDb, seedPricing, userWithCookie, bid, createDealer, HONDA_OEM_ID } from './helpers.js';

const app = createApp();
registerAllJobHandlers();

const U: Record<string, { id: string; cookie: string }> = {};
const SKU_FIELDS = { chargerType: 'JOLTHOME', warrantyPeriodDays: 365, connectors: [{ standard: 'Type 2', type: 'Socket' }] };
let dealerId = '';

const webhook = (body: object) => {
  const raw = JSON.stringify(body);
  return request(app)
    .post('/api/v1/webhooks/razorpay')
    .set('Content-Type', 'application/json')
    .set('X-Razorpay-Signature', signWebhook(raw, 'test_webhook_secret'))
    .set('X-Razorpay-Event-Id', `evt_${Math.random().toString(36).slice(2)}`)
    .send(raw);
};
const createBooking = (bookingId: string, extra: Record<string, unknown> = {}) =>
  request(app).post('/api/v1/bookings').set('Cookie', U.OPERATIONS!.cookie).send({ bookingId, dealerId, ...extra });

/** Sends a link for the stage and pays it through the webhook. Returns the payment id. */
async function payStage(bookingId: string, stage: 'SURVEY' | 'INSTALLATION_KIT', payId: string) {
  const r = await request(app).post(`/api/v1/bookings/${bookingId}/stages/${stage}/requests`).set('Cookie', U.OPERATIONS!.cookie).send({});
  expect(r.status).toBe(201);
  const req = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: r.body.id } });
  expect(req.channel).toBe('RAZORPAY_LINK');
  const paid = await webhook({
    event: 'payment_link.paid',
    payload: { payment_link: { entity: { id: req.razorpayLinkId } }, payment: { entity: { id: payId, amount: Number(req.amountPaise), method: 'upi' } } },
  });
  expect(paid.body.outcome).toBe('captured');
  await runDueJobs();
  return (await prisma.payment.findUniqueOrThrow({ where: { razorpayPaymentId: payId } })).id;
}

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  for (const role of ['ADMIN', 'MANAGER', 'OPERATIONS', 'ACCOUNTANT'] as const) U[role] = await userWithCookie(role);
  U.ADMIN2 = await userWithCookie('ADMIN', 'admin2@test.local');
  dealerId = (await createDealer({ name: 'Sky Honda Pune', emails: ['acc@sky.example'], state: 'Maharashtra', gstin: '27AABCS1234F1Z5' }, 'E-01')).id;
});

describe('charger SKU master', () => {
  it('Admin adds, edits and deactivates SKUs (audited); others cannot change them', async () => {
    const add = await request(app).post('/api/v1/charger-skus').set('Cookie', U.ADMIN!.cookie).send({ skuCode: 'jh07sbb-w-e', modelName: 'Jolt Home 7 kW Wi-Fi', ...SKU_FIELDS });
    expect(add.status).toBe(201);
    expect(add.body).toMatchObject({ skuCode: 'JH07SBB-W-E', warrantyPeriodDays: 365, active: true });
    expect((await request(app).post('/api/v1/charger-skus').set('Cookie', U.ADMIN!.cookie).send({ skuCode: 'JH07SBB-W-E', modelName: 'Dup', ...SKU_FIELDS })).status).toBe(409);
    for (const role of ['MANAGER', 'OPERATIONS', 'ACCOUNTANT']) {
      expect((await request(app).post('/api/v1/charger-skus').set('Cookie', U[role]!.cookie).send({ skuCode: 'X1', name: 'X' })).status).toBe(403);
      expect((await request(app).patch(`/api/v1/charger-skus/${add.body.id}`).set('Cookie', U[role]!.cookie).send({ active: false })).status).toBe(403);
    }
    await request(app).patch(`/api/v1/charger-skus/${add.body.id}`).set('Cookie', U.ADMIN!.cookie).send({ modelName: 'Jolt Home 7 kW, Wi-Fi' }).expect(200);
    await request(app).patch(`/api/v1/charger-skus/${add.body.id}`).set('Cookie', U.ADMIN!.cookie).send({ active: false }).expect(200);
    const actions = (await prisma.auditLog.findMany({ where: { entityType: 'charger_sku', entityId: add.body.id }, orderBy: { createdAt: 'asc' } })).map((a) => a.action);
    expect(actions).toEqual(['CHARGER_SKU_CREATED', 'CHARGER_SKU_UPDATED', 'CHARGER_SKU_DEACTIVATED']);

    const active = await request(app).get('/api/v1/charger-skus?active=true').set('Cookie', U.OPERATIONS!.cookie);
    expect(active.body.items.map((s: { skuCode: string }) => s.skuCode)).toEqual(['JOLT-LITE']);
  });
});

describe('charger SKU on bookings', () => {
  it('is required on create', async () => {
    const res = await createBooking('HND-SKU-0');
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error.details)).toContain('chargerSku');
  });

  it('accepts the sku_code (any case) or the id', async () => {
    expect((await createBooking('HND-SKU-1', { chargerSku: 'jolt-lite' })).status).toBe(201);
    expect((await createBooking('HND-SKU-2', { chargerSku: EXAMPLE_SKU_ID })).status).toBe(201);
    const b = await prisma.booking.findFirstOrThrow({ where: { oemBookingId: 'HND-SKU-1' } });
    expect(b.chargerSkuId).toBe(EXAMPLE_SKU_ID);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'BOOKING_CREATED', entityId: await bid('HND-SKU-1') } });
    expect(audit.after).toMatchObject({ chargerSkuCode: 'JOLT-LITE' });
  });

  it('rejects an unknown SKU (422 UNKNOWN_SKU) and an inactive SKU (422 INACTIVE_SKU)', async () => {
    const unknown = await createBooking('HND-SKU-3', { chargerSku: 'NOPE-1' });
    expect(unknown.status).toBe(422);
    expect(unknown.body.error.code).toBe('UNKNOWN_SKU');
    const inactive = await createBooking('HND-SKU-3', { chargerSku: 'JH07SBB-W-E' });
    expect(inactive.status).toBe(422);
    expect(inactive.body.error.code).toBe('INACTIVE_SKU');
    expect(await prisma.booking.count({ where: { oemBookingId: 'HND-SKU-3' } })).toBe(0);
  });

  it('edit changes the SKU (audited); list filter and search find it', async () => {
    const other = await request(app).post('/api/v1/charger-skus').set('Cookie', U.ADMIN!.cookie).send({ skuCode: 'JH11SBB-W-E', modelName: 'Jolt Home 11 kW', ...SKU_FIELDS });
    await prisma.oemChargerSku.create({ data: { oemId: HONDA_OEM_ID, chargerSkuId: other.body.id } }); // enabled for Honda
    await request(app).patch('/api/v1/bookings/HND-SKU-2').set('Cookie', U.OPERATIONS!.cookie).send({ chargerSku: 'JH11SBB-W-E' }).expect(200);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'BOOKING_UPDATED', entityId: await bid('HND-SKU-2') } });
    expect(audit).toMatchObject({ before: { chargerSku: 'JOLT-LITE' }, after: { chargerSku: 'JH11SBB-W-E' } });

    const list = await request(app).get(`/api/v1/bookings?skuId=${other.body.id}`).set('Cookie', U.OPERATIONS!.cookie);
    expect(list.body.items.map((b: { oemBookingId: string }) => b.oemBookingId)).toEqual(['HND-SKU-2']);
    expect(list.body.items[0].chargerSku).toMatchObject({ modelCode: 'JH11SBB-W-E' });

    const search = await request(app).get('/api/v1/search?q=JH11SBB').set('Cookie', U.OPERATIONS!.cookie);
    expect(search.body.groups.find((g: { key: string }) => g.key === 'bookings').items.map((i: { title: string }) => i.title)).toEqual(['HND-SKU-2']);

    const detail = await request(app).get('/api/v1/bookings/HND-SKU-2').set('Cookie', U.OPERATIONS!.cookie);
    expect(detail.body.booking.chargerSku).toMatchObject({ modelCode: 'JH11SBB-W-E', modelName: 'Jolt Home 11 kW' });
  });

  it('the Installation Kit invoice line names the SKU; the Survey line does not', async () => {
    expect(invoiceLineDescription('INSTALLATION_KIT', 'Installation kit', 'Jolt Home 11 kW')).toBe('Installation kit - Jolt Home 11 kW');
    expect(invoiceLineDescription('SURVEY', 'Site survey', 'Jolt Home 11 kW')).toBe('Site survey');
  });
});

describe('refund approval', () => {
  let paymentId = '';

  it('an Admin approves their own request: allowed and flagged', async () => {
    paymentId = await payStage('HND-SKU-1', 'SURVEY', 'pay_5e_1');
    const own = await request(app).post(`/api/v1/payments/${paymentId}/refunds`).set('Cookie', U.ADMIN!.cookie).send({ amountPaise: 177000, reason: 'Admin test refund' });
    expect(own.status).toBe(201);

    // "Awaiting my approval": the Admin sees their own request, another Admin does not.
    const mine = await request(app).get('/api/v1/refunds?tab=awaiting').set('Cookie', U.ADMIN!.cookie);
    expect(mine.body.items.map((r: { id: string }) => r.id)).toEqual([own.body.id]);
    expect(mine.body.items[0].canDecide).toBe(true);
    expect((await request(app).get('/api/v1/refunds?tab=awaiting').set('Cookie', U.ADMIN2!.cookie)).body.items).toHaveLength(0);
    expect((await request(app).post(`/api/v1/refunds/${own.body.id}/approve`).set('Cookie', U.ADMIN2!.cookie).send({})).status).toBe(403);

    const ok = await request(app).post(`/api/v1/refunds/${own.body.id}/approve`).set('Cookie', U.ADMIN!.cookie).send({});
    expect(ok.status).toBe(200);
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: own.body.id } })).selfApproved).toBe(true);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'REFUND_APPROVED', entityId: own.body.id } });
    expect(audit.after).toMatchObject({ selfApproved: true });

    const detail = await request(app).get('/api/v1/bookings/HND-SKU-1').set('Cookie', U.ADMIN!.cookie);
    expect(detail.body.stages[0].payments[0].refunds[0]).toMatchObject({ selfApproved: true, canDecide: false });
  });

  it('a Manager still cannot approve their own; Ops and Accountant get 403', async () => {
    const p2 = await payStage('HND-SKU-2', 'SURVEY', 'pay_5e_2');
    const own = await request(app).post(`/api/v1/payments/${p2}/refunds`).set('Cookie', U.MANAGER!.cookie).send({ amountPaise: 177000, reason: 'Manager test refund' });
    const self = await request(app).post(`/api/v1/refunds/${own.body.id}/approve`).set('Cookie', U.MANAGER!.cookie).send({});
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('SELF_APPROVAL');
    // An Admin cannot decide someone else's request either.
    expect((await request(app).post(`/api/v1/refunds/${own.body.id}/approve`).set('Cookie', U.ADMIN!.cookie).send({})).status).toBe(403);
    for (const role of ['OPERATIONS', 'ACCOUNTANT']) {
      expect((await request(app).post(`/api/v1/refunds/${own.body.id}/approve`).set('Cookie', U[role]!.cookie).send({})).status).toBe(403);
      expect((await request(app).post(`/api/v1/refunds/${own.body.id}/reject`).set('Cookie', U[role]!.cookie).send({})).status).toBe(403);
    }
    // Rejecting their own request is blocked too.
    expect((await request(app).post(`/api/v1/refunds/${own.body.id}/reject`).set('Cookie', U.MANAGER!.cookie).send({})).status).toBe(403);
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: own.body.id } })).status).toBe('REQUESTED');
  });
});
