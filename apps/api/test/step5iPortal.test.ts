/**
 * Step 5i phase D: the dealer portal API (/api/v1/dealer/*). A dealer user sees only its own dealer's
 * data on every screen; the booking timeline carries no internal audit data.
 */
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { createDealer, HONDA_OEM_ID, resetDb, seedPricing, userWithCookie } from './helpers.js';

const app = createApp();
registerAllJobHandlers();
const SURVEY = 177000;
let ops = '';
let mine = '';
let theirs = '';
const ids: Record<string, { publicId: string; requestId: string }> = {};

async function dealerCookie(dealerId: string, email: string) {
  const u = await prisma.user.create({ data: { email, name: email, role: 'DEALER_USER', orgType: 'DEALER', oemId: HONDA_OEM_ID, dealerId } });
  return `bb_session=${jwt.sign({ role: 'DEALER_USER' }, process.env.JWT_SECRET!, { subject: u.id, expiresIn: 600 })}`;
}
async function sentSurvey(id: string, dealerId: string) {
  const b = await request(app).post('/api/v1/bookings').set('Cookie', ops).send({ bookingId: id, oemId: HONDA_OEM_ID, dealerId, chargerSku: 'JOLT-LITE', customerName: `${id} Customer` });
  const s = await request(app).post(`/api/v1/bookings/${b.body.publicId}/stages/SURVEY/requests`).set('Cookie', ops).send({});
  ids[id] = { publicId: b.body.publicId, requestId: s.body.id };
}

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  ops = (await userWithCookie('OPERATIONS')).cookie;
  const a = (await createDealer({ name: 'Mine Honda', emails: ['acc@mine.example'], state: 'Maharashtra', gstin: '27AAACM1111K1ZV' }, 'MINE-1')).id;
  const b = (await createDealer({ name: 'Theirs Honda', emails: ['acc@theirs.example'], state: 'Maharashtra', gstin: '27AAACT2222K1ZI' }, 'THEIRS-1')).id;
  mine = await dealerCookie(a, 'mine@test.local');
  theirs = await dealerCookie(b, 'theirs@test.local');
  for (const id of ['MINE-1', 'MINE-2', 'MINE-3']) await sentSurvey(id, a);
  await sentSurvey('THEIRS-1', b);
  // Mine pays MINE-1 and MINE-2 in one bulk payment.
  const batch = await request(app).post('/api/v1/dealer/payment-batches').set('Cookie', mine).send({ items: ['MINE-1', 'MINE-2'].map((k) => ({ requestId: ids[k]!.requestId, amountPaise: SURVEY })) });
  await request(app).post(`/api/v1/dealer/payment-batches/${batch.body.batch.id}/simulate`).set('Cookie', mine).send({ outcome: 'success' });
  // Theirs pays its own one too.
  const tb = await request(app).post('/api/v1/dealer/payment-batches').set('Cookie', theirs).send({ items: [{ requestId: ids['THEIRS-1']!.requestId, amountPaise: SURVEY }] });
  await request(app).post(`/api/v1/dealer/payment-batches/${tb.body.batch.id}/simulate`).set('Cookie', theirs).send({ outcome: 'success' });
  for (let i = 0; i < 4; i++) await runDueJobs();
}, 60_000);

describe('dealer portal', () => {
  it('dashboard: outstanding, ageing and paid today for this dealer only', async () => {
    const d = await request(app).get('/api/v1/dealer/dashboard').set('Cookie', mine);
    expect(d.status).toBe(200);
    expect(d.body.outstanding).toEqual({ count: 1, amountPaise: SURVEY });
    expect(d.body.byStage.SURVEY).toEqual({ count: 1, amountPaise: SURVEY });
    expect(d.body.ageing.d0_7).toEqual({ count: 1, amountPaise: SURVEY });
    expect(d.body.paidToday).toEqual({ count: 2, amountPaise: 2 * SURVEY });
    expect(d.body.lastPayment).toMatchObject({ amountPaise: 2 * SURVEY, requests: 2, batch: { publicId: expect.stringMatching(/^BTCH-/) } });
  });

  it('pending: only open requests of this dealer, with "payment in progress"', async () => {
    const p = await request(app).get('/api/v1/dealer/pending').set('Cookie', mine);
    expect(p.body.items.map((r: { booking: { oemBookingId: string } }) => r.booking.oemBookingId)).toEqual(['MINE-3']);
    expect(p.body.items[0]).toMatchObject({ stage: 'SURVEY', amountPaise: SURVEY, inProgress: null, gstRate: 18 });
    await request(app).post('/api/v1/dealer/payment-batches').set('Cookie', mine).send({ items: [{ requestId: ids['MINE-3']!.requestId, amountPaise: SURVEY }] }).expect(201);
    const again = await request(app).get('/api/v1/dealer/pending').set('Cookie', mine);
    expect(again.body.items[0].inProgress).toMatchObject({ publicId: expect.stringMatching(/^BTCH-/) });
  });

  it('bookings: own only; another dealer\'s booking is 404; the timeline has no internal audit data', async () => {
    const list = await request(app).get('/api/v1/dealer/bookings').set('Cookie', mine);
    expect(list.body.items.map((b: { oemBookingId: string }) => b.oemBookingId).sort()).toEqual(['MINE-1', 'MINE-2', 'MINE-3']);
    expect((await request(app).get(`/api/v1/dealer/bookings/${ids['THEIRS-1']!.publicId}`).set('Cookie', mine)).status).toBe(404);
    const d = await request(app).get(`/api/v1/dealer/bookings/${ids['MINE-1']!.publicId}`).set('Cookie', mine);
    expect(d.status).toBe(200);
    const survey = d.body.stages.find((s: { stage: string }) => s.stage === 'SURVEY');
    expect(survey.payments[0]).toMatchObject({ amountPaise: SURVEY, batch: { publicId: expect.stringMatching(/^BTCH-/) }, invoice: { invoiceNumber: expect.stringMatching(/^INV-\d{5}$/) } });
    const json = JSON.stringify(d.body.timeline);
    expect(json).toMatch(/Survey paid/);
    // Only dealer-facing fields: no audit rows (actor, role, before/after data, IP).
    expect(d.body.timeline.every((e: object) => Object.keys(e).sort().join() === 'at,kind,text')).toBe(true);
  });

  it('payments, invoices and refunds: own only; another dealer\'s invoice PDF is 404', async () => {
    const pay = await request(app).get('/api/v1/dealer/payments').set('Cookie', mine);
    expect(pay.body.items).toHaveLength(1);
    expect(pay.body.items[0]).toMatchObject({ kind: 'BULK', amountPaise: 2 * SURVEY });
    expect(pay.body.items[0].covers.map((c: { bookingId: string }) => c.bookingId).sort()).toEqual(['MINE-1', 'MINE-2']);
    const inv = await request(app).get('/api/v1/dealer/invoices').set('Cookie', mine);
    expect(inv.body.items).toHaveLength(2);
    const filtered = await request(app).get('/api/v1/dealer/invoices?q=MINE-2&stage=SURVEY').set('Cookie', mine);
    expect(filtered.body.items.map((i: { bookingId: string }) => i.bookingId)).toEqual(['MINE-2']);
    const myPdf = await request(app).get(`/api/v1/dealer/invoices/${inv.body.items[0].id}/pdf`).set('Cookie', mine);
    expect(myPdf.status).toBe(200);
    expect(myPdf.headers['content-type']).toMatch(/pdf/);
    const theirInvoice = await prisma.zohoDocument.findFirstOrThrow({ where: { type: 'INVOICE', bookingStage: { booking: { oemBookingId: 'THEIRS-1' } } } });
    expect((await request(app).get(`/api/v1/dealer/invoices/${theirInvoice.id}/pdf`).set('Cookie', mine)).status).toBe(404);
    expect((await request(app).get('/api/v1/dealer/refunds').set('Cookie', mine)).body.items).toEqual([]);
  });

  it('statement: payments, invoices and open requests; CSV and PDF downloads', async () => {
    const st = await request(app).get('/api/v1/dealer/statement').set('Cookie', mine);
    expect(st.status).toBe(200);
    expect(st.body.totals).toMatchObject({ paid: 2 * SURVEY, invoiced: 2 * SURVEY, outstanding: SURVEY });
    expect(st.body.rows.every((r: { bookingId: string | null }) => !r.bookingId || r.bookingId.startsWith('MINE'))).toBe(true);
    const csv = await request(app).get('/api/v1/dealer/statement?format=csv').set('Cookie', mine);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain('MINE-1');
    expect(csv.text).not.toContain('THEIRS');
    const pdf = await request(app).get('/api/v1/dealer/statement?format=pdf').set('Cookie', mine);
    expect(pdf.headers['content-type']).toMatch(/pdf/);
  });
});
