/** Step 5b: optional customer details, dealer master import, global search, refund from booking. */
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { signWebhook } from '../src/services/razorpay/index.js';
import { resetDb, seedPricing, userWithCookie, EXAMPLE_SKU_ID, HONDA_OEM_ID, bid, createDealer } from './helpers.js';

const app = createApp();
registerAllJobHandlers();

let admin = { id: '', cookie: '' };
let manager = { id: '', cookie: '' };
let ops = { id: '', cookie: '' };
let accountant = { id: '', cookie: '' };
let dealerId = '';

const HEADER = 'dealer_code,dealer_name,gstin,emails,phone,billing_address,city,state,pincode';
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const upload = (path: 'preview' | 'commit', csv: string, deactivateMissing = false) =>
  request(app).post(`/api/v1/dealer-master/import/${path}`).set('Cookie', admin.cookie).send({ oemId: HONDA_OEM_ID, fileName: 'dealers.csv', contentBase64: b64(csv), deactivateMissing });

const webhook = (body: object) => {
  const raw = JSON.stringify(body);
  return request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', signWebhook(raw, 'test_webhook_secret')).set('X-Razorpay-Event-Id', `evt_${Math.random()}`).send(raw);
};

/** Creates a booking with only ID + dealer, sends a survey link and pays it through a webhook. */
async function paidSurvey(bookingId: string) {
  await request(app).post('/api/v1/bookings').set('Cookie', ops.cookie).send({ chargerSku: 'JOLT-LITE', bookingId, dealerId }).expect(201);
  const r = await request(app).post(`/api/v1/bookings/${bookingId}/stages/SURVEY/requests`).set('Cookie', ops.cookie).send({ channel: 'RAZORPAY_LINK' });
  const req = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: r.body.id } });
  await webhook({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: req.razorpayLinkId } }, payment: { entity: { id: `pay_${bookingId}`, amount: 177000, method: 'upi' } } } });
  await runDueJobs();
  return prisma.payment.findUniqueOrThrow({ where: { razorpayPaymentId: `pay_${bookingId}` } });
}

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  admin = await userWithCookie('ADMIN');
  manager = await userWithCookie('MANAGER');
  ops = await userWithCookie('OPERATIONS');
  accountant = await userWithCookie('ACCOUNTANT');
  dealerId = (await createDealer({ name: 'Base Honda', emails: ['a@base.example'], state: 'Karnataka', gstin: '29ABCDE1234F1Z5' }, 'BASE-1')).id;
});

describe('optional customer details', () => {
  it('creates a booking with only Booking ID and dealer, marked incomplete', async () => {
    const res = await request(app).post('/api/v1/bookings').set('Cookie', ops.cookie).send({ chargerSku: 'JOLT-LITE', bookingId: 'HND-MIN-1', dealerId, customerName: '', phone: '' });
    expect(res.status).toBe(201);
    const b = await prisma.booking.findFirstOrThrow({ where: { oemBookingId: 'HND-MIN-1' } });
    expect(b).toMatchObject({ customerName: null, phone: null, oemId: '00000000-0000-4000-8000-000000000001' });
    const list = await request(app).get('/api/v1/bookings?details=incomplete').set('Cookie', ops.cookie);
    expect(list.body.items.map((i: { oemBookingId: string }) => i.oemBookingId)).toContain('HND-MIN-1');
    expect(list.body.items[0].detailsComplete).toBe(false);
  });

  it('still validates optional fields when they are filled', async () => {
    const res = await request(app).post('/api/v1/bookings').set('Cookie', ops.cookie).send({ chargerSku: 'JOLT-LITE', bookingId: 'HND-MIN-2', dealerId, phone: '12345', email: 'nope', pincode: '12' });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error.details)).toEqual(expect.arrayContaining(['phone', 'email', 'pincode']));
  });

  it('adding details later is audited with before/after', async () => {
    await request(app).patch('/api/v1/bookings/HND-MIN-1').set('Cookie', ops.cookie).send({ customerName: 'Later Name', phone: '9845012345' }).expect(200);
    const a = await prisma.auditLog.findFirstOrThrow({ where: { action: 'BOOKING_UPDATED', entityId: await bid('HND-MIN-1') } });
    expect(a.before).toEqual({ customerName: null, phone: null });
    expect(a.after).toEqual({ customerName: 'Later Name', phone: '9845012345' });
  });
});

describe('dealer master import', () => {
  const good = `${HEADER}\nHND-A-1,Alpha Honda,27AABCA9012G1Z8,a@alpha.in; b@alpha.in,9820000001,1 Road,Mumbai,Maharashtra,400001\nHND-B-1,Beta Honda,29AABCD1234E1Z5,b@beta.in,,2 Road,Bengaluru,Karnataka,560001`;

  it('previews valid rows and rejects bad GSTIN, state mismatch and duplicate codes', async () => {
    const csv = `${good}\nHND-C-1,Gamma Honda,BADGSTIN,c@g.in,,3 Road,Pune,Maharashtra,\nHND-D-1,Delta Honda,29AABCD1234E1Z5,d@d.in,,4 Road,Mumbai,Maharashtra,\nHND-A-1,Alpha Again,27AABCA9012G1Z8,x@x.in,,5 Road,Mumbai,Maharashtra,`;
    const res = await upload('preview', csv);
    expect(res.status).toBe(200);
    const byRow = Object.fromEntries(res.body.rows.map((r: { rowNumber: number; action: string; errors: string[] }) => [r.rowNumber, r]));
    expect(byRow[3].action).toBe('ADD');
    expect(byRow[4].errors.join()).toMatch(/GSTIN/);
    expect(byRow[5].errors.join()).toMatch(/starts with 29 but Maharashtra is 27/);
    expect(byRow[2].errors.join()).toMatch(/more than once/);
    expect(await prisma.oemDealer.count({ where: { oemDealerCode: 'HND-B-1' } })).toBe(0); // preview writes nothing
  });

  it('imports for the OEM (upsert by its dealer_code), keeps history and audit, and serves rejected rows', async () => {
    const first = await upload('commit', good);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ added: 2, updated: 0, rejected: 0 });
    const second = await upload('commit', good.replace('Alpha Honda', 'Alpha Honda Prabhadevi') + '\nBAD-1,Bad,XX,bad,,x,,Nowhere,');
    expect(second.body).toMatchObject({ added: 0, updated: 1, unchanged: 1, rejected: 1 });
    expect((await prisma.oemDealer.findFirstOrThrow({ where: { oemDealerCode: 'HND-A-1' }, include: { dealer: true } })).dealer.name).toBe('Alpha Honda Prabhadevi');
    expect(await prisma.auditLog.count({ where: { action: 'DEALER_IMPORT' } })).toBe(2);
    const csv = await request(app).get(`/api/v1/dealer-master/imports/${second.body.importId}/rejected.csv`).set('Cookie', admin.cookie);
    expect(csv.text).toMatch(/BAD-1/);
  });

  it('can deactivate the OEM\'s dealers missing from the file, never deletes them', async () => {
    await prisma.booking.create({ data: { chargerSkuId: EXAMPLE_SKU_ID, oemId: HONDA_OEM_ID, oemBookingId: 'HND-USES-B', dealerId: (await prisma.oemDealer.findFirstOrThrow({ where: { oemDealerCode: 'HND-B-1' } })).dealerId } });
    const onlyA = `${HEADER}\nHND-A-1,Alpha Honda Prabhadevi,27AABCA9012G1Z8,a@alpha.in; b@alpha.in,9820000001,1 Road,Mumbai,Maharashtra,400001`;
    const res = await upload('commit', onlyA, true);
    expect(res.body.deactivated).toBeGreaterThanOrEqual(2); // HND-B-1 and BASE-1
    const b = await prisma.oemDealer.findFirstOrThrow({ where: { oemDealerCode: 'HND-B-1' }, include: { dealer: true } });
    expect(b.active).toBe(false); // inactive for this OEM
    expect(b.dealer.active).toBe(true); // the dealership itself stays (other OEMs may use it)
    const dropdown = await request(app).get('/api/v1/dealers').set('Cookie', ops.cookie);
    expect(dropdown.body.items.map((d: { dealerCode: string }) => d.dealerCode)).toEqual(['HND-A-1']);
    // Reactivate the base dealer for the next tests.
    await prisma.oemDealer.updateMany({ where: { dealerId }, data: { active: true } });
  });

  it('is Admin only', async () => {
    expect((await request(app).get('/api/v1/dealer-master').set('Cookie', manager.cookie)).status).toBe(403);
    expect((await request(app).post('/api/v1/dealer-master/import/preview').set('Cookie', ops.cookie).send({ fileName: 'x.csv', contentBase64: 'eA==' })).status).toBe(403);
  });
});

describe('global search', () => {
  it('groups results and is role-aware', async () => {
    const res = await request(app).get('/api/v1/search?q=HND-MIN').set('Cookie', ops.cookie);
    expect(res.status).toBe(200);
    expect(res.body.groups.map((g: { key: string }) => g.key)).toEqual(['bookings', 'invoices', 'dealers']);
    expect(res.body.groups[0].items[0].title).toBe('HND-MIN-1');
    const byPhone = await request(app).get('/api/v1/search?q=98450123').set('Cookie', ops.cookie);
    expect(byPhone.body.groups[0].items.map((i: { title: string }) => i.title)).toContain('HND-MIN-1');
    const acc = await request(app).get('/api/v1/search?q=HND').set('Cookie', accountant.cookie);
    expect(acc.body.groups.map((g: { key: string }) => g.key)).toEqual(['invoices']);
    expect((await request(app).get('/api/v1/search?q=H').set('Cookie', ops.cookie)).status).toBe(400);
  });
});

describe('refund from booking', () => {
  it('limits to the balance, blocks self-approval, and a full survey refund re-locks the kit', async () => {
    const pay = await paidSurvey('HND-RF-1');
    const tooMuch = await request(app).post(`/api/v1/payments/${pay.id}/refunds`).set('Cookie', ops.cookie).send({ amountPaise: 177001, reason: 'Customer cancelled' });
    expect(tooMuch.status).toBe(422);

    // Partial refunds are parked: anything but the full balance is refused.
    const parked = await request(app).post(`/api/v1/payments/${pay.id}/refunds`).set('Cookie', manager.cookie).send({ amountPaise: 50000, reason: 'Partial goodwill' });
    expect(parked.status).toBe(422);
    expect(parked.body.error.code).toBe('PARTIAL_REFUND_PARKED');

    const partial = await request(app).post(`/api/v1/payments/${pay.id}/refunds`).set('Cookie', manager.cookie).send({ amountPaise: 177000, reason: 'Manager full refund' });
    expect((await request(app).post(`/api/v1/refunds/${partial.body.id}/approve`).set('Cookie', manager.cookie).send({})).status).toBe(403);

    const detail = await request(app).get('/api/v1/bookings/HND-RF-1').set('Cookie', ops.cookie);
    const p = detail.body.stages[0].payments[0];
    expect(p.refundablePaise).toBe(0);
    expect(p.refunds[0]).toMatchObject({ status: 'REQUESTED', amountPaise: 177000, canDecide: false });
    await request(app).post(`/api/v1/refunds/${partial.body.id}/reject`).set('Cookie', (await userWithCookie('MANAGER', 'm2@test.local')).cookie).send({}).expect(200);

    const full = await request(app).post(`/api/v1/payments/${pay.id}/refunds`).set('Cookie', ops.cookie).send({ amountPaise: 177000, reason: 'Customer cancelled the survey' });
    expect(full.body.kitAlreadyPaid).toBe(false);
    const approved = await request(app).post(`/api/v1/refunds/${full.body.id}/approve`).set('Cookie', manager.cookie).send({});
    expect(approved.body.status).toBe('PROCESSING');
    const r = await prisma.refund.findUniqueOrThrow({ where: { id: full.body.id } });
    await webhook({ event: 'refund.processed', payload: { refund: { entity: { id: r.razorpayRefundId, payment_id: pay.razorpayPaymentId, amount: 177000, status: 'processed' } } } });
    const stages = await prisma.bookingStage.findMany({ where: { booking: { oemBookingId: 'HND-RF-1' } } });
    expect(Object.fromEntries(stages.map((s) => [s.stage, s.status]))).toEqual({ SURVEY: 'PAUSE', INSTALLATION_KIT: 'LOCKED' });
  });

  it('flags a survey refund raised after the kit is paid', async () => {
    const pay = await paidSurvey('HND-RF-2');
    await prisma.bookingStage.update({ where: { bookingId_stage: { bookingId: await bid('HND-RF-2'), stage: 'INSTALLATION_KIT' } }, data: { status: 'INITIATE_INSTALLATION', paidAt: new Date() } });
    const res = await request(app).post(`/api/v1/payments/${pay.id}/refunds`).set('Cookie', ops.cookie).send({ amountPaise: 177000, reason: 'Duplicate survey charge' });
    expect(res.body.kitAlreadyPaid).toBe(true);
    const list = await request(app).get('/api/v1/refunds?tab=awaiting').set('Cookie', manager.cookie);
    expect(list.body.items.find((i: { id: string }) => i.id === res.body.id).kitAlreadyPaid).toBe(true);
  });
});
