/**
 * Step 5g phase 3: OEM scope everywhere (switcher + user OEM access), OEM placeholders and support contact in emails.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { getEmailSender, NodemailerSender, setEmailSender, type EmailSender } from '../src/services/email.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { signWebhook } from '../src/services/razorpay/index.js';
import { createDealer, EXAMPLE_SKU_ID, HONDA_OEM_ID, resetDb, seedPricing, userWithCookie } from './helpers.js';

const app = createApp();
registerAllJobHandlers();

// Records every email (subject, html, text) while keeping the normal JSON transport.
type Mail = { subject: string; html: string; text: string };
const mails: Mail[] = [];
const original = getEmailSender();
class Recorder implements EmailSender {
  private inner = new NodemailerSender();
  async send(mail: Parameters<EmailSender['send']>[0]) {
    mails.push({ subject: mail.subject, html: mail.html, text: mail.text });
    return this.inner.send(mail);
  }
}
afterAll(() => setEmailSender(original));
const U: Record<string, { id: string; cookie: string }> = {};
let hy = '';
let dealerId = '';
let hyDealerId = '';
const ref: Record<string, { id: string; publicId: string }> = {};

const get = (who: string, path: string) => request(app).get(`/api/v1${path}`).set('Cookie', U[who]!.cookie);
const webhook = (body: object) => {
  const raw = JSON.stringify(body);
  return request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', signWebhook(raw, 'test_webhook_secret')).set('X-Razorpay-Event-Id', `evt_${Math.random().toString(36).slice(2)}`).send(raw);
};

/** Creates a booking and pays its survey link, so it has a payment and an invoice. */
async function paidBooking(bookingId: string, oemId: string, payId: string) {
  const b = await request(app).post('/api/v1/bookings').set('Cookie', U.OPS!.cookie).send({ bookingId, oemId, dealerId: oemId === hy ? hyDealerId : dealerId, chargerSku: 'JOLT-LITE' });
  expect(b.status).toBe(201);
  ref[bookingId] = { id: b.body.id, publicId: b.body.publicId };
  const r = await request(app).post(`/api/v1/bookings/${b.body.publicId}/stages/SURVEY/requests`).set('Cookie', U.OPS!.cookie).send({});
  expect(r.status).toBe(201);
  const req = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: r.body.id } });
  await webhook({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: req.razorpayLinkId } }, payment: { entity: { id: payId, amount: Number(req.amountPaise), method: 'upi' } } } });
  await runDueJobs();
}

beforeAll(async () => {
  setEmailSender(new Recorder());
  await resetDb();
  await seedPricing();
  U.ADMIN = await userWithCookie('ADMIN');
  U.OPS = await userWithCookie('OPERATIONS');
  U.HY_OPS = await userWithCookie('OPERATIONS', 'hy-ops@test.local');
  U.HY_ACC = await userWithCookie('ACCOUNTANT', 'hy-acc@test.local');
  hy = (await prisma.oem.create({ data: { name: 'Hyundai', code: 'HYUNDAI', invoiceClientCode: 'HY', status: 'ACTIVE', supportContact: 'hyundai-help@brightblu.test' } })).id;
  await prisma.oemInvoiceSettings.create({ data: { oemId: hy, pattern: '{BRAND}/{CLIENT}/{FY}/{SEQ:4}' } });
  dealerId = (await createDealer({ name: 'Multi Motors', emails: ['acc@multi.example'], state: 'Maharashtra', gstin: '27AABCM1234F1Z5' }, 'HND-M-1')).id;
  hyDealerId = (await createDealer({ name: 'Multi Motors', emails: ['hy@multi.example'], state: 'Maharashtra', gstin: '27AABCM1234F1Z5' }, 'HY-M-1', hy)).id;
  await prisma.oemPricing.create({ data: { oemId: hy, surveyAmountPaise: 177000n, kitAmountPaise: 5723000n } });
  await prisma.oemChargerSku.create({ data: { oemId: hy, chargerSkuId: EXAMPLE_SKU_ID } });
  await paidBooking('HD-1', HONDA_OEM_ID, 'pay_hd_1');
  await paidBooking('HY-1', hy, 'pay_hy_1');
  // Restrict two users to Hyundai (Admin only).
  for (const who of ['HY_OPS', 'HY_ACC']) {
    expect((await request(app).put(`/api/v1/users/${U[who]!.id}/oem-access`).set('Cookie', U.OPS!.cookie).send({ oemIds: [hy] })).status).toBe(403);
    await request(app).put(`/api/v1/users/${U[who]!.id}/oem-access`).set('Cookie', U.ADMIN!.cookie).send({ oemIds: [hy] }).expect(200);
  }
});

describe('user OEM access', () => {
  it('a Hyundai-only user sees only Hyundai bookings, and gets 403 on a Honda booking', async () => {
    const list = await get('HY_OPS', '/bookings');
    expect(list.body.items.map((b: { oemBookingId: string }) => b.oemBookingId)).toEqual(['HY-1']);
    expect(list.body.summary.totalBookings).toBe(1);
    const honda = await get('HY_OPS', `/bookings/${ref['HD-1']!.publicId}`);
    expect(honda.status).toBe(403);
    expect(honda.body.error.code).toBe('OEM_FORBIDDEN');
    expect((await get('HY_OPS', `/bookings/${ref['HY-1']!.publicId}`)).status).toBe(200);
    // Writes are blocked too.
    expect((await request(app).post(`/api/v1/bookings/${ref['HD-1']!.publicId}/stages/INSTALLATION_KIT/requests`).set('Cookie', U.HY_OPS!.cookie).send({})).status).toBe(403);
    expect((await request(app).post('/api/v1/bookings').set('Cookie', U.HY_OPS!.cookie).send({ bookingId: 'HD-X', oemId: HONDA_OEM_ID, dealerId, chargerSku: 'JOLT-LITE' })).status).toBe(403);
  });

  it('invoices and reports are filtered; another OEM\'s invoice PDF is 403', async () => {
    const inv = await get('HY_ACC', '/invoices');
    expect(inv.body.items.map((i: { invoiceNumber: string }) => i.invoiceNumber.slice(0, 5))).toEqual(['BB/HY']);
    const hdInvoice = await prisma.invoice.findFirstOrThrow({ where: { oemId: HONDA_OEM_ID } });
    expect((await get('HY_ACC', `/invoices/${hdInvoice.id}/pdf`)).status).toBe(403);
    const rep = await get('HY_ACC', '/reports/collections?from=2020-01-01&to=2040-12-31');
    expect(rep.body.rows.map((r: { oem: string }) => r.oem)).toEqual(['Hyundai']);
    const all = await get('ADMIN', '/reports/collections?from=2020-01-01&to=2040-12-31');
    expect(all.body.rows.map((r: { oem: string }) => r.oem).sort()).toEqual(['Honda', 'Hyundai']);
    const csv = await get('HY_ACC', '/reports/invoices/export.csv?from=2020-01-01&to=2040-12-31');
    expect(csv.text).toMatch(/BB\/HY/);
    expect(csv.text).not.toMatch(/BB\/HD/);
  });

  it('search and the OEM list follow the access', async () => {
    const s = await get('HY_OPS', '/search?q=HD-1');
    expect(s.body.groups.find((g: { key: string }) => g.key === 'bookings').items).toHaveLength(0);
    const oems = await get('HY_OPS', '/oems');
    expect(oems.body.items.map((o: { name: string }) => o.name)).toEqual(['Hyundai']);
  });
});

describe('OEM switcher', () => {
  it('is remembered per user and filters lists and the dashboard; an OEM outside the access is 403', async () => {
    expect((await get('ADMIN', '/bookings')).body.total).toBe(2);
    await request(app).put('/api/v1/me/oem').set('Cookie', U.ADMIN!.cookie).send({ oemId: hy }).expect(200);
    expect((await get('ADMIN', '/me/oem')).body.selected).toBe(hy);
    const list = await get('ADMIN', '/bookings');
    expect(list.body.items.map((b: { oemBookingId: string }) => b.oemBookingId)).toEqual(['HY-1']);
    const dash = await get('ADMIN', '/dashboard');
    expect(dash.body.thisMonth.newBookings.count).toBe(1);
    expect(dash.body.thisMonth.paymentsReceived.count).toBe(1);
    // Single records outside the switcher still open (only access hides them).
    expect((await get('ADMIN', `/bookings/${ref['HD-1']!.publicId}`)).status).toBe(200);
    await request(app).put('/api/v1/me/oem').set('Cookie', U.ADMIN!.cookie).send({ oemId: null }).expect(200);
    expect((await get('ADMIN', '/bookings')).body.total).toBe(2);
    expect((await request(app).put('/api/v1/me/oem').set('Cookie', U.HY_OPS!.cookie).send({ oemId: HONDA_OEM_ID })).status).toBe(403);
    expect(await prisma.auditLog.count({ where: { action: 'USER_OEM_SWITCHED' } })).toBe(2);
  });

  it('the SKU and dealer dropdowns follow the OEM', async () => {
    const skus = await get('OPS', `/charger-skus?active=true&oemId=${hy}`);
    expect(skus.body.items.map((s: { skuCode: string }) => s.skuCode)).toEqual(['JOLT-LITE']);
    const dealers = await get('OPS', `/dealers?oemId=${hy}`);
    expect(dealers.body.items.map((d: { dealerCode: string }) => d.dealerCode)).toEqual(['HY-M-1']);
  });
});

describe('emails per OEM', () => {
  it('use the OEM name in the header and the OEM support contact (Hyundai) or the global one (Honda)', () => {
    const hyMail = mails.find((m) => m.subject.includes('HY-1'))!;
    expect(hyMail.html).toMatch(/HYUNDAI EV/);
    expect(hyMail.html).toMatch(/hyundai-help@brightblu\.test/); // footer "Questions: …"
    const hdMail = mails.find((m) => m.subject.includes('HD-1'))!;
    expect(hdMail.html).toMatch(/HONDA EV/);
    expect(hdMail.html).not.toMatch(/hyundai-help/);
  });

  it('fill {oem_name} and {oem_booking_id}', async () => {
    const { PLACEHOLDERS } = await import('../src/services/email.js');
    expect(PLACEHOLDERS).toEqual(expect.arrayContaining(['oem_name', 'oem_booking_id']));
    // Hyundai's own template (emails always use the booking's OEM templates).
    const tpl = { subject: 'Payment request – {oem_name} {oem_booking_id}', body: 'Pay the {stage} amount for {oem_name} booking {oem_booking_id}.' };
    await prisma.oemEmailTemplate.upsert({ where: { oemId_templateKey: { oemId: hy, templateKey: 'PAYMENT_REQUEST_LINK' } }, create: { oemId: hy, templateKey: 'PAYMENT_REQUEST_LINK', ...tpl }, update: tpl });
    const kit = await request(app).post(`/api/v1/bookings/${ref['HY-1']!.publicId}/stages/INSTALLATION_KIT/requests`).set('Cookie', U.OPS!.cookie).send({});
    expect(kit.status).toBe(201);
    const last = mails[mails.length - 1]!;
    expect(last.text).toMatch(/Pay the Installation Kit amount for Hyundai booking HY-1\./);
  });
});
