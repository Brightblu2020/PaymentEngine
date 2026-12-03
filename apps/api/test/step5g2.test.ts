/**
 * Step 5g phase 2: OEM admin (create, checklist, unlock, suspend, delete), dealers and SKUs per OEM,
 * per-OEM pricing and dealer upload.
 */
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { signWebhook } from '../src/services/razorpay/index.js';
import { createDealer, EXAMPLE_SKU_ID, resetDb, seedPricing, userWithCookie, ZOHO_ITEMS } from './helpers.js';

const app = createApp();
registerAllJobHandlers();
const U: Record<string, { id: string; cookie: string }> = {};
let hondaDealerId = '';
let hy = ''; // Hyundai OEM id
let hyDealerId = '';

const as = (role: string) => U[role]!.cookie;
const webhook = (body: object) => {
  const raw = JSON.stringify(body);
  return request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', signWebhook(raw, 'test_webhook_secret')).set('X-Razorpay-Event-Id', `evt_${Math.random().toString(36).slice(2)}`).send(raw);
};
const book = (bookingId: string, oemId: string, dealerId = oemId === hy ? hyDealerId : hondaDealerId) =>
  request(app).post('/api/v1/bookings').set('Cookie', as('OPERATIONS')).send({ bookingId, oemId, dealerId, chargerSku: 'JOLT-LITE' });

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  for (const role of ['ADMIN', 'MANAGER', 'OPERATIONS'] as const) U[role] = await userWithCookie(role);
  hondaDealerId = (await createDealer({ name: 'Shared Motors Pune', emails: ['acc@shared.example'], state: 'Maharashtra', gstin: '27AABCS1234F1ZR', pincode: '411001', billingAddress: '1 Road' }, 'HND-PUN-1')).id;
});

describe('OEM setup and unlock', () => {
  it('only an Admin creates an OEM; it starts as DRAFT', async () => {
    expect((await request(app).post('/api/v1/oems').set('Cookie', as('MANAGER')).send({ name: 'Hyundai', code: 'HYUNDAI', invoiceClientCode: 'HY' })).status).toBe(403);
    const r = await request(app).post('/api/v1/oems').set('Cookie', as('ADMIN')).send({ name: 'Hyundai', code: 'hyundai', invoiceClientCode: 'hy' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ code: 'HYUNDAI', invoiceClientCode: 'HY', status: 'DRAFT', publicId: expect.stringMatching(/^oem_/) });
    hy = r.body.id;
    expect((await request(app).post('/api/v1/oems').set('Cookie', as('ADMIN')).send({ name: 'Other', code: 'OTHER', invoiceClientCode: 'HD' })).status).toBe(409); // HD is Honda's
    // A DRAFT OEM takes no bookings.
    const b = await book('HY-0', hy, hondaDealerId);
    expect(b.status).toBe(422);
  });

  it('unlock is blocked until the checklist passes', async () => {
    const blocked = await request(app).post(`/api/v1/oems/${hy}/unlock`).set('Cookie', as('ADMIN'));
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('CHECKLIST_INCOMPLETE');
    expect(blocked.body.error.details.checklist.filter((i: { ok: boolean }) => !i.ok).map((i: { key: string }) => i.key)).toEqual(['pricing', 'dealer', 'sku']);

    await request(app).put(`/api/v1/oems/${hy}/pricing`).set('Cookie', as('ADMIN')).send({ surveyAmountPaise: 200000, kitAmountPaise: 6000000, gstMode: 'INCLUSIVE', ...ZOHO_ITEMS }).expect(200);
    // Dealers are OEM-owned: the same company (same GSTIN) gets its own Hyundai dealer row.
    const dealer = { name: 'Shared Motors Pune', gstin: '27AABCS1234F1ZR', emails: ['acc@shared.example'], billingAddress: '1 Road', state: 'Maharashtra', pincode: '411001' };
    const dealersBefore = await prisma.dealer.count();
    const add = await request(app).post('/api/v1/dealer-master').set('Cookie', as('ADMIN')).send({ ...dealer, oemId: hy, dealerCode: 'hy-pun-1' });
    expect(add.status).toBe(201);
    hyDealerId = add.body.id;
    // Payment requests need the dealer's Zoho contact (Step 6a).
    expect((await request(app).post(`/api/v1/oems/${hy}/dealers/zoho-sync`).set('Cookie', as('ADMIN')).send({ dealerIds: [hyDealerId] })).body).toMatchObject({ synced: 1 });
    expect(hyDealerId).not.toBe(hondaDealerId);
    expect(await prisma.dealer.count()).toBe(dealersBefore + 1);
    const dup = await request(app).post('/api/v1/dealer-master').set('Cookie', as('ADMIN')).send({ ...dealer, oemId: hy, dealerCode: 'HY-PUN-1' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('DUPLICATE_DEALER_CODE');
    await request(app).post(`/api/v1/oems/${hy}/charger-skus`).set('Cookie', as('ADMIN')).send({ chargerSkuIds: [EXAMPLE_SKU_ID] }).expect(201);

    const ok = await request(app).post(`/api/v1/oems/${hy}/unlock`).set('Cookie', as('ADMIN'));
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('ACTIVE');
    const actions = (await prisma.auditLog.findMany({ where: { entityType: { in: ['oem', 'dealer', 'oem_charger_sku'] } }, select: { action: true } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['OEM_CREATED', 'OEM_PRICING_UPDATED', 'DEALER_CREATED', 'OEM_SKU_LINKED', 'OEM_UNLOCKED']));
  });

  it('the dealer dropdown is filtered by OEM and shows that OEM\'s code', async () => {
    const own = await createDealer({ name: 'Only Honda Motors', emails: ['x@only.example'] }, 'HND-ONLY-1');
    const hyList = await request(app).get(`/api/v1/dealers?oemId=${hy}`).set('Cookie', as('OPERATIONS'));
    expect(hyList.body.items.map((d: { dealerCode: string }) => d.dealerCode)).toEqual(['HY-PUN-1']);
    expect((await book('HY-X', hy, own.id)).body.error.code).toBe('INVALID_DEALER');
  });
});

describe('bookings, prices and invoices per OEM', () => {
  let paidLinkId = '';

  it('uses the OEM\'s own prices', async () => {
    const r = await book('HY-1', hy);
    expect(r.status).toBe(201);
    const survey = await prisma.bookingStage.findFirstOrThrow({ where: { bookingId: r.body.id, stage: 'SURVEY' } });
    expect(Number(survey.amountPaise)).toBe(200000);
    const send = await request(app).post(`/api/v1/bookings/${r.body.publicId}/stages/SURVEY/requests`).set('Cookie', as('OPERATIONS')).send({});
    expect(send.status).toBe(201);
    const req = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: send.body.id } });
    expect(Number(req.amountPaise)).toBe(200000);
    paidLinkId = req.razorpayLinkId!;
    expect((await book('HY-2', hy)).status).toBe(201);
  });

  it('a suspended OEM blocks new bookings and requests, but its open link still completes (invoice under that OEM)', async () => {
    const detail = await request(app).get(`/api/v1/oems/${hy}`).set('Cookie', as('ADMIN'));
    expect(detail.body.counts.openRequests).toBe(1);
    expect((await request(app).post(`/api/v1/oems/${hy}/suspend`).set('Cookie', as('ADMIN')).send({})).status).toBe(400); // needs confirm
    await request(app).post(`/api/v1/oems/${hy}/suspend`).set('Cookie', as('ADMIN')).send({ confirm: true }).expect(200);

    expect((await book('HY-3', hy)).body.error.code).toBe('OEM_NOT_ACTIVE');
    const blocked = await request(app).post('/api/v1/bookings/HY-2/stages/SURVEY/requests').set('Cookie', as('OPERATIONS')).send({});
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('OEM_NOT_ACTIVE');

    const paid = await webhook({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: paidLinkId } }, payment: { entity: { id: 'pay_hy_1', amount: 200000, method: 'upi' } } } });
    expect(paid.body.outcome).toBe('captured');
    await runDueJobs();
    const inv = await prisma.zohoDocument.findFirstOrThrow({ where: { type: 'INVOICE', payment: { razorpayPaymentId: 'pay_hy_1' } } });
    expect(inv.zohoNumber).toMatch(/^INV-\d{5}$/);
    expect(inv.oemId).toBe(hy);
  });

  it('an OEM with bookings cannot be deleted; an empty one can', async () => {
    const del = await request(app).delete(`/api/v1/oems/${hy}`).set('Cookie', as('ADMIN'));
    expect(del.status).toBe(409);
    expect(del.body.error.code).toBe('OEM_IN_USE');
    const empty = await request(app).post('/api/v1/oems').set('Cookie', as('ADMIN')).send({ name: 'Temp', code: 'TEMP', invoiceClientCode: 'TMP' });
    const t = await request(app).post('/api/v1/dealer-master').set('Cookie', as('ADMIN')).send({ oemId: empty.body.id, dealerCode: 'T-1', name: 'Temp Dealer', gstin: '27AABCS1234F1ZR', emails: ['t@temp.example'], billingAddress: '1 Road', state: 'Maharashtra' });
    expect(t.status).toBe(201);
    await request(app).delete(`/api/v1/oems/${empty.body.id}`).set('Cookie', as('ADMIN')).expect(200);
    expect(await prisma.dealer.count({ where: { id: t.body.id } })).toBe(0); // its own dealers go with it
    expect(await prisma.dealer.count({ where: { id: hondaDealerId } })).toBe(1); // other OEMs' dealers stay
  });
});

describe('dealer upload per OEM', () => {
  const HEADER = 'dealer_code,dealer_name,gstin,emails,phone,billing_address,city,state,pincode';
  const csv = `${HEADER}\nKIA-PUN-1,Shared Motors Pune,27AABCS1234F1ZR,acc@shared.example,,1 Road,Pune,Maharashtra,411001\nKIA-NEW-1,New Kia Dealer,29AABCD1234E1Z4,n@new.example,,2 Road,Bengaluru,Karnataka,560001`;
  const upload = (oemId: string, path: 'preview' | 'commit') =>
    request(app).post(`/api/v1/dealer-master/import/${path}`).set('Cookie', as('ADMIN')).send({ oemId, fileName: 'kia.csv', contentBase64: Buffer.from(csv).toString('base64'), deactivateMissing: false });

  it('adds every row as that OEM\'s own dealer, even when another OEM has the same GSTIN', async () => {
    const kia = (await request(app).post('/api/v1/oems').set('Cookie', as('ADMIN')).send({ name: 'Kia', code: 'KIA', invoiceClientCode: 'KI' })).body.id as string;
    const p = await upload(kia, 'preview');
    expect(p.body.summary).toMatchObject({ add: 2, rejected: 0 });
    const before = await prisma.dealer.count();
    const c = await upload(kia, 'commit');
    expect(c.body).toMatchObject({ added: 2 });
    expect(await prisma.dealer.count()).toBe(before + 2);
    const sameGstin = await prisma.dealer.findMany({ where: { gstin: '27AABCS1234F1ZR' }, select: { dealerCode: true } });
    expect(sameGstin.map((d) => d.dealerCode).sort()).toEqual(['HND-PUN-1', 'HY-PUN-1', 'KIA-PUN-1']);
    const again = await upload(kia, 'preview');
    expect(again.body.summary).toMatchObject({ add: 0, unchanged: 2 });
    const imp = await prisma.dealerImport.findFirstOrThrow({ where: { oemId: kia } });
    expect(imp).toMatchObject({ added: 2 });
  });
});
