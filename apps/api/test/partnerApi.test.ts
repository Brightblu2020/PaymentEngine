/**
 * Partner API v1 (Tata Power): API key auth, idempotency, create booking (case ID, expected delivery date, Survey
 * request sent at once), site readiness (OK sends the Kit request now or once the Survey is paid; NG records only)
 * and case cancel (open links cancelled with the dealer email, paid stages get refund requests that a Manager or an
 * Admin approves).
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { parsePartnerDate, parsePartnerDateTime } from '../src/partner/dates.js';
import { ensureApiClient, issueApiKey, revokeApiKey } from '../src/services/apiClients.js';
import { getEmailSender, setEmailSender, type EmailSender, type OutgoingEmail } from '../src/services/email.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { signWebhook } from '../src/services/razorpay/index.js';
import { createDealer, HONDA_OEM_ID, resetDb, seedPricing, userWithCookie } from './helpers.js';

const app = createApp();
const BASE = '/api/partner/v1';
let key = '';
let admin = { id: '', cookie: '' };
let manager = { id: '', cookie: '' };
let ops = { id: '', cookie: '' };

const mails: OutgoingEmail[] = [];
const original = getEmailSender();
class Recorder implements EmailSender {
  async send(mail: OutgoingEmail & { messageId: string }) {
    mails.push(mail);
    return { messageId: mail.messageId };
  }
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) => {
  let r = request(app).post(`${BASE}${path}`).set('X-API-Key', key);
  for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
  return r.send(body as object);
};
let n = 0;
const booking = (over: Record<string, unknown> = {}) => {
  n += 1;
  return { case_id: `TP-CASE-${n}`, booking_id: `HND-P-${n}`, dealer: { code: 'TP-PUN' }, charger_model: 'JOLT-LITE', expected_delivery_date: '2026-12-20', customer: { name: 'Neha Kulkarni', phone: '+91 98200 22233' }, ...over };
};
const runJobs = async () => {
  for (let i = 0; i < 6; i++) await runDueJobs();
};
/** Razorpay webhook: the request's link was paid. */
async function pay(requestId: string, payId: string) {
  const r = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: requestId } });
  const raw = JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: r.razorpayLinkId } }, payment: { entity: { id: payId, amount: Number(r.amountPaise), method: 'upi', created_at: Math.floor(Date.now() / 1000) } } } });
  await request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', signWebhook(raw, 'test_webhook_secret')).set('X-Razorpay-Event-Id', `evt_${payId}`).send(raw).expect(200);
}
const requestsOf = (caseId: string, stage: 'SURVEY' | 'INSTALLATION_KIT') =>
  prisma.paymentRequest.findMany({ where: { bookingStage: { stage, booking: { caseId } } }, orderBy: { createdAt: 'asc' } });

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  registerAllJobHandlers();
  setEmailSender(new Recorder());
  admin = await userWithCookie('ADMIN');
  manager = await userWithCookie('MANAGER');
  ops = await userWithCookie('OPERATIONS');
  await createDealer({ name: 'Pune Honda', emails: ['acc@punehonda.example'], gstin: '27AABCP1234F1ZU', state: 'Maharashtra' }, 'TP-PUN');
  const client = await ensureApiClient({ name: 'Tata Power', oemCodes: ['HONDA'] });
  key = (await issueApiKey(client.id)).key;
});
afterAll(() => setEmailSender(original));

describe('auth', () => {
  it('needs a valid, unrevoked key; ping names the client', async () => {
    await request(app).get(`${BASE}/ping`).expect(401);
    await request(app).get(`${BASE}/ping`).set('X-API-Key', 'bbp_abcdefgh_' + 'x'.repeat(43)).expect(401);
    const ok = await request(app).get(`${BASE}/ping`).set('X-API-Key', key).expect(200);
    expect(ok.body.client).toBe('Tata Power');

    const client = await prisma.apiClient.findFirstOrThrow({ where: { name: 'Tata Power' } });
    const spare = await issueApiKey(client.id);
    await revokeApiKey(spare.prefix);
    await request(app).get(`${BASE}/ping`).set('X-API-Key', spare.key).expect(401);
  });

  it('the service user cannot log in and is not listed with users', async () => {
    const svc = await prisma.user.findFirstOrThrow({ where: { isService: true } });
    expect(svc.passwordHash).toBeNull();
    const list = await request(app).get('/api/v1/users?orgType=ALL').set('Cookie', admin.cookie).expect(200);
    expect(JSON.stringify(list.body)).not.toContain(svc.email);
  });
});

describe('1. create booking', () => {
  it('stores the case, the expected delivery date and sends the Survey request to the dealer', async () => {
    mails.length = 0;
    const body = booking({ expected_delivery_date: '20/12/2026', booked_at: '3/12/2026 2:11 PM' });
    const r = await post('/bookings', body).expect(201);
    expect(r.body).toMatchObject({ result: 'CREATED', case_id: body.case_id, booking_id: body.booking_id, survey_payment: { status: 'SENT' } });
    expect(r.body.brightblu_id).toMatch(/^BK-\d{2}-\d{6}$/);

    const b = await prisma.booking.findFirstOrThrow({ where: { caseId: body.case_id }, include: { apiClient: true } });
    expect(b).toMatchObject({ source: 'API', oemId: HONDA_OEM_ID, phone: '9820022233', status: 'ACTIVE' });
    expect(b.expectedDeliveryDate?.toISOString().slice(0, 10)).toBe('2026-12-20');
    expect(b.apiClient?.name).toBe('Tata Power');
    expect(mails.some((m) => m.template === 'PAYMENT_REQUEST_LINK' && m.to.includes('acc@punehonda.example'))).toBe(true);
    const logged = await prisma.auditLog.findFirstOrThrow({ where: { action: 'PARTNER_BOOKING_RECEIVED', entityId: b.id } });
    expect(logged.actorType).toBe('API_CLIENT');

    // Staff see it with the case ID and can search it.
    const detail = await request(app).get(`/api/v1/bookings/${r.body.brightblu_id}`).set('Cookie', ops.cookie).expect(200);
    expect(detail.body.booking).toMatchObject({ caseId: body.case_id, expectedDeliveryDate: '2026-12-20', status: 'ACTIVE', apiClient: 'Tata Power' });
    const list = await request(app).get(`/api/v1/bookings?q=${body.case_id}`).set('Cookie', ops.cookie).expect(200);
    expect(list.body.items[0].caseId).toBe(body.case_id);
  });

  it('the same case again is ALREADY_EXISTS; other values are CASE_CONFLICT; nothing is created twice', async () => {
    const body = booking();
    await post('/bookings', body).expect(201);
    const again = await post('/bookings', body).expect(200);
    expect(again.body.result).toBe('ALREADY_EXISTS');
    const conflict = await post('/bookings', { ...body, booking_id: 'HND-OTHER' }).expect(409);
    expect(conflict.body.error.code).toBe('CASE_CONFLICT');
    expect(await prisma.booking.count({ where: { caseId: body.case_id } })).toBe(1);
    expect(await requestsOf(body.case_id, 'SURVEY')).toHaveLength(1);
  });

  it('rejects unknown dealers and charger models, bad fields and a booking ID under another case', async () => {
    expect((await post('/bookings', booking({ dealer: { code: 'NOPE' } })).expect(422)).body.error.code).toBe('UNKNOWN_DEALER');
    expect((await post('/bookings', booking({ charger_model: 'NOPE-1' })).expect(422)).body.error.code).toBe('UNKNOWN_CHARGER_MODEL');
    const bad = await post('/bookings', { booking_id: 'X1', dealer: { code: 'TP-PUN' }, charger_model: 'JOLT-LITE', expected_delivery_date: '31/02/2026' }).expect(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
    expect(Object.keys(bad.body.error.details)).toEqual(expect.arrayContaining(['case_id', 'expected_delivery_date']));
    const first = booking();
    await post('/bookings', first).expect(201);
    expect((await post('/bookings', booking({ booking_id: first.booking_id })).expect(409)).body.error.code).toBe('DUPLICATE_BOOKING_ID');
  });

  it('Idempotency-Key replays the first answer; reused with another body it is refused', async () => {
    const body = booking();
    const a = await post('/bookings', body, { 'Idempotency-Key': `idem-${body.case_id}` }).expect(201);
    const b = await post('/bookings', body, { 'Idempotency-Key': `idem-${body.case_id}` }).expect(201);
    expect(b.headers['idempotent-replay']).toBe('true');
    expect(b.body).toEqual(a.body);
    const c = await post('/bookings', booking(), { 'Idempotency-Key': `idem-${body.case_id}` }).expect(409);
    expect(c.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('staff cannot reuse a case ID of the same OEM', async () => {
    const body = booking();
    await post('/bookings', body).expect(201);
    const dealer = await prisma.dealer.findFirstOrThrow({ where: { dealerCode: 'TP-PUN' } });
    const r = await request(app).post('/api/v1/bookings').set('Cookie', ops.cookie).send({ bookingId: 'STAFF-1', oemId: HONDA_OEM_ID, dealerId: dealer.id, chargerSku: 'JOLT-LITE', caseId: body.case_id }).expect(409);
    expect(r.body.error.code).toBe('DUPLICATE_CASE_ID');
  });
});

describe('2. site readiness', () => {
  it('NG records only; OK before the Survey is paid waits, then the Kit request goes once the Survey is paid', async () => {
    const body = booking();
    await post('/bookings', body).expect(201);
    const ng = await post(`/cases/${body.case_id}/site-readiness`, { site_readiness_status: 'NG', site_readiness_datetime: '3/12/2026 2:11 PM', site_readiness_comments: 'Meter board not ready' }).expect(200);
    expect(ng.body).toMatchObject({ result: 'RECORDED', site_readiness_status: 'NG', kit_payment: { status: 'NOT_SENT' } });
    const b1 = await prisma.booking.findFirstOrThrow({ where: { caseId: body.case_id } });
    expect(b1.siteReadinessAt?.toISOString()).toBe('2026-12-03T08:41:00.000Z');
    expect(b1.siteReadinessComments).toBe('Meter board not ready');

    const ok = await post(`/cases/${body.case_id}/site-readiness`, { site_readiness_status: 'ok', site_readiness_datetime: '2026-12-04T10:00:00+05:30' }).expect(200);
    expect(ok.body.kit_payment.status).toBe('WAITING_FOR_SURVEY_PAYMENT');
    expect(await requestsOf(body.case_id, 'INSTALLATION_KIT')).toHaveLength(0);

    const [survey] = await requestsOf(body.case_id, 'SURVEY');
    await pay(survey.id, `pay_sr_${n}`);
    await runJobs();
    const kit = await requestsOf(body.case_id, 'INSTALLATION_KIT');
    expect(kit).toHaveLength(1);
    expect(kit[0].status).toBe('SENT');
  });

  it('OK with the Survey paid sends the Kit request at once; a repeat changes nothing', async () => {
    const body = booking();
    await post('/bookings', body).expect(201);
    const [survey] = await requestsOf(body.case_id, 'SURVEY');
    await pay(survey.id, `pay_sr_${n}`);
    await runJobs();
    const payload = { site_readiness_status: 'OK', site_readiness_datetime: '2026-12-05T09:30:00+05:30', site_readiness_comments: 'All good' };
    const ok = await post(`/cases/${body.case_id}/site-readiness`, payload).expect(200);
    expect(ok.body).toMatchObject({ result: 'RECORDED', kit_payment: { status: 'SENT' } });
    const again = await post(`/cases/${body.case_id}/site-readiness`, payload).expect(200);
    expect(again.body).toMatchObject({ result: 'ALREADY_RECORDED', kit_payment: { status: 'SENT' } });
    expect(await requestsOf(body.case_id, 'INSTALLATION_KIT')).toHaveLength(1);
  });

  it('unknown case → 404; bad status → 400', async () => {
    expect((await post('/cases/NOPE-404/site-readiness', { site_readiness_status: 'OK', site_readiness_datetime: '2026-12-05T09:30:00+05:30' }).expect(404)).body.error.code).toBe('CASE_NOT_FOUND');
    const body = booking();
    await post('/bookings', body).expect(201);
    await post(`/cases/${body.case_id}/site-readiness`, { site_readiness_status: 'MAYBE', site_readiness_datetime: 'yesterday' }).expect(400);
  });
});

describe('3. case cancel', () => {
  it('Survey unpaid: the link is cancelled, the dealer gets the cancellation email with the reason, no new requests', async () => {
    const body = booking();
    await post('/bookings', body).expect(201);
    mails.length = 0;
    const r = await post(`/cases/${body.case_id}/status`, { status: 'CANCELLED', cancelled_at: '2026-12-06T11:00:00+05:30', reason: 'Customer changed mind' }).expect(200);
    expect(r.body).toMatchObject({ result: 'CANCELLED', payment_links_cancelled: ['SURVEY'], refunds: [] });
    await runJobs();
    const [survey] = await requestsOf(body.case_id, 'SURVEY');
    expect(survey.status).toBe('CANCELLED');
    const notice = mails.find((m) => m.template === 'PAYMENT_CANCELLED');
    expect(notice?.text).toContain('Customer changed mind');

    const b = await prisma.booking.findFirstOrThrow({ where: { caseId: body.case_id } });
    expect(b).toMatchObject({ status: 'CANCELLED', cancelReason: 'Customer changed mind' });
    const blocked = await request(app).post(`/api/v1/bookings/${b.publicId}/stages/SURVEY/requests`).set('Cookie', ops.cookie).send({ channel: 'RAZORPAY_LINK' }).expect(409);
    expect(blocked.body.error.code).toBe('BOOKING_CANCELLED');

    expect((await post(`/cases/${body.case_id}/status`, { status: 'CANCELLED' }).expect(200)).body.result).toBe('ALREADY_CANCELLED');
    expect((await post(`/cases/${body.case_id}/site-readiness`, { site_readiness_status: 'OK', site_readiness_datetime: '2026-12-06T12:00:00+05:30' }).expect(409)).body.error.code).toBe('CASE_CANCELLED');
  });

  it('Survey paid: a full refund request for approval; an Admin may approve it, Ops may not', async () => {
    const body = booking();
    await post('/bookings', body).expect(201);
    const [survey] = await requestsOf(body.case_id, 'SURVEY');
    await pay(survey.id, `pay_cx_${n}`);
    await runJobs();

    const r = await post(`/cases/${body.case_id}/status`, { status: 'CANCELLED', reason: 'Site not feasible' }).expect(200);
    expect(r.body.refunds).toEqual([{ stage: 'SURVEY', status: 'REFUND_REQUESTED', amount: 1770 }]);
    const refund = await prisma.refund.findFirstOrThrow({ where: { allocation: { bookingStage: { booking: { caseId: body.case_id } } } }, include: { requestedBy: true } });
    expect(refund).toMatchObject({ status: 'REQUESTED', amountPaise: 177000n });
    expect(refund.requestedBy.isService).toBe(true);

    const mine = await request(app).get('/api/v1/refunds?status=awaiting').set('Cookie', admin.cookie);
    if (mine.status === 200) expect(JSON.stringify(mine.body)).toContain(refund.id);
    await request(app).post(`/api/v1/refunds/${refund.id}/approve`).set('Cookie', ops.cookie).send({}).expect(403);
    await request(app).post(`/api/v1/refunds/${refund.id}/approve`).set('Cookie', admin.cookie).send({}).expect(200);
    const after = await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    expect(after).toMatchObject({ approvedById: admin.id, selfApproved: false });
    expect(['PROCESSING', 'PROCESSED']).toContain(after.status);
  });

  it('Survey paid and Kit link open: the Kit link is cancelled and the Survey gets a refund request', async () => {
    const body = booking();
    await post('/bookings', body).expect(201);
    const [survey] = await requestsOf(body.case_id, 'SURVEY');
    await pay(survey.id, `pay_cx_${n}`);
    await runJobs();
    await post(`/cases/${body.case_id}/site-readiness`, { site_readiness_status: 'OK', site_readiness_datetime: '2026-12-05T09:30:00+05:30' }).expect(200);
    const r = await post(`/cases/${body.case_id}/status`, { status: 'CANCELLED' }).expect(200);
    expect(r.body.payment_links_cancelled).toEqual(['INSTALLATION_KIT']);
    expect(r.body.refunds).toEqual([{ stage: 'SURVEY', status: 'REFUND_REQUESTED', amount: 1770 }]);
    const [kit] = await requestsOf(body.case_id, 'INSTALLATION_KIT');
    expect(kit.status).toBe('CANCELLED');
    // A Manager can approve it too.
    const refund = await prisma.refund.findFirstOrThrow({ where: { allocation: { bookingStage: { booking: { caseId: body.case_id } } } } });
    await request(app).post(`/api/v1/refunds/${refund.id}/approve`).set('Cookie', manager.cookie).send({}).expect(200);
  });
});

describe('partner date formats', () => {
  it('reads ISO with offset and DD/MM/YYYY hh:mm AM/PM as IST; rejects impossible dates', () => {
    expect(parsePartnerDateTime('3/12/2026 2:11 PM')?.toISOString()).toBe('2026-12-03T08:41:00.000Z');
    expect(parsePartnerDateTime('03/12/2026 12:05 AM')?.toISOString()).toBe('2026-12-02T18:35:00.000Z');
    expect(parsePartnerDateTime('03-12-2026 14:11')?.toISOString()).toBe('2026-12-03T08:41:00.000Z');
    expect(parsePartnerDateTime('2026-12-03T14:11:00+05:30')?.toISOString()).toBe('2026-12-03T08:41:00.000Z');
    expect(parsePartnerDateTime('31/02/2026 10:00 AM')).toBeNull();
    expect(parsePartnerDateTime('2026-12-03 14:11')).toBeNull();
    expect(parsePartnerDate('20/12/2026')).toBe('2026-12-20');
    expect(parsePartnerDate('2026-12-20')).toBe('2026-12-20');
    expect(parsePartnerDate('2026-02-30')).toBeNull();
  });
});
