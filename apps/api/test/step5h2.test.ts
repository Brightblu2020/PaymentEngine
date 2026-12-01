/**
 * Step 5h phase B: per-OEM email templates (sender name, logo, support contact), per-OEM invoice
 * numbering with the collision check, OEM users and BrightBlu users managed by the Admin.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { getEmailSender, LOGO_CID, setEmailSender, type EmailSender, type OutgoingEmail } from '../src/services/email.js';
import { patternsCollide } from '../src/services/invoiceNumber.js';
import { createDealer, HONDA_OEM_ID, resetDb, seedPricing, userWithCookie } from './helpers.js';

const app = createApp();
const sent: (OutgoingEmail & { messageId: string })[] = [];
const original = getEmailSender();
const U: Record<string, { id: string; cookie: string }> = {};
const as = (who: string) => U[who]!.cookie;
const PASSWORD = process.env.TEST_USER_PASSWORD!;
// 1x1 transparent PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  for (const role of ['ADMIN', 'MANAGER', 'OPERATIONS'] as const) U[role] = await userWithCookie(role);
  setEmailSender({ send: async (m) => void sent.push(m) } satisfies EmailSender);
});
afterAll(() => setEmailSender(original));

describe('email templates per OEM', () => {
  it('a new OEM gets copies of the current global default templates and the default invoice pattern', async () => {
    const defaults = await request(app).get('/api/v1/settings').set('Cookie', as('ADMIN'));
    const templates = { ...defaults.body.email.templates, RECEIPT: { subject: 'Re: {thread_subject}', body: 'Edited default receipt {invoice_number}.', keepInThread: true } };
    await request(app).put('/api/v1/settings/email').set('Cookie', as('ADMIN')).send({ supportContact: 'help@brightblu.test', templates }).expect(200);
    const kia = await request(app).post('/api/v1/oems').set('Cookie', as('ADMIN')).send({ name: 'Kia', code: 'KIA', invoiceClientCode: 'KI' });
    expect(kia.status).toBe(201);
    const rows = await prisma.oemEmailTemplate.findMany({ where: { oemId: kia.body.id } });
    expect(rows).toHaveLength(7);
    expect(rows.find((r) => r.templateKey === 'RECEIPT')!.body).toBe('Edited default receipt {invoice_number}.');
    expect((await prisma.oemInvoiceSettings.findUniqueOrThrow({ where: { oemId: kia.body.id } })).pattern).toBe('{BRAND}/{CLIENT}/{FY}/{SEQ:4}');
    const detail = await request(app).get(`/api/v1/oems/${kia.body.id}`).set('Cookie', as('ADMIN'));
    const items = detail.body.checklist.items as { key: string; ok: boolean }[];
    expect(items.filter((i) => i.ok).map((i) => i.key)).toEqual(['invoice_code', 'invoice_pattern', 'email_templates']);
    // A missing template blocks the unlock.
    await prisma.oemEmailTemplate.delete({ where: { oemId_templateKey: { oemId: kia.body.id, templateKey: 'RECEIPT' } } });
    const after = await request(app).get(`/api/v1/oems/${kia.body.id}`).set('Cookie', as('ADMIN'));
    expect(after.body.checklist.items.find((i: { key: string }) => i.key === 'email_templates').ok).toBe(false);
  });

  it('booking emails use the OEM template, sender name, support contact and logo', async () => {
    await prisma.oem.update({ where: { id: HONDA_OEM_ID }, data: { supportContact: 'honda-help@brightblu.test' } });
    await request(app).post(`/api/v1/oems/${HONDA_OEM_ID}/logo`).set('Cookie', as('ADMIN')).send({ fileName: 'honda.png', contentBase64: PNG }).expect(200);
    const tpl = { subject: 'Honda payment – {oem_booking_id}', body: 'Honda asks you to pay {amount} for {stage}.', keepInThread: true };
    const put = await request(app).put(`/api/v1/oems/${HONDA_OEM_ID}/email`).set('Cookie', as('ADMIN')).send({ senderName: 'Honda Home Charging – BrightBlu', showLogo: true, templates: { PAYMENT_REQUEST_LINK: tpl } });
    expect(put.status).toBe(200);
    expect(put.body.changed).toEqual(['sender', 'PAYMENT_REQUEST_LINK']);
    expect(await prisma.auditLog.count({ where: { action: 'OEM_EMAIL_TEMPLATE_UPDATED' } })).toBe(1);
    expect(await prisma.settingsHistory.count({ where: { key: `oem:${HONDA_OEM_ID}:email:PAYMENT_REQUEST_LINK` } })).toBe(1);

    const dealer = await createDealer({ name: 'Honda Pune', emails: ['acc@hondapune.example'], state: 'Maharashtra', gstin: '27AABCH1234F1Z5' }, 'HP-1');
    const b = await request(app).post('/api/v1/bookings').set('Cookie', as('OPERATIONS')).send({ bookingId: 'HND-MAIL-1', oemId: HONDA_OEM_ID, dealerId: dealer.id, chargerSku: 'JOLT-LITE' });
    expect(b.status).toBe(201);
    await request(app).post(`/api/v1/bookings/${b.body.publicId}/stages/SURVEY/requests`).set('Cookie', as('OPERATIONS')).send({}).expect(201);
    const mail = sent.at(-1)!;
    expect(mail.subject).toBe('Honda payment – HND-MAIL-1');
    expect(mail.fromName).toBe('Honda Home Charging – BrightBlu');
    expect(mail.text).toContain('Honda asks you to pay');
    expect(mail.html).toContain(`cid:${LOGO_CID}`);
    expect(mail.html).toContain('honda-help@brightblu.test');
    expect(mail.attachments?.some((a) => a.cid === LOGO_CID)).toBe(true);
  });

  it('unknown placeholders are rejected; the OEM test email sends a 2-email thread', async () => {
    const bad = await request(app).put(`/api/v1/oems/${HONDA_OEM_ID}/email`).set('Cookie', as('ADMIN')).send({ senderName: null, showLogo: false, templates: { RECEIPT: { subject: 'Receipt {nope}', body: 'x', keepInThread: true } } });
    expect(bad.status).toBe(422);
    const before = sent.length;
    const t = await request(app).post(`/api/v1/oems/${HONDA_OEM_ID}/email/test`).set('Cookie', as('ADMIN')).send({ template: 'RECEIPT', to: 'qa@brightblu.test' });
    expect(t.body).toMatchObject({ ok: true, emails: 2 });
    expect(sent.slice(before).map((m) => m.fromName)).toEqual(['Honda Home Charging – BrightBlu', 'Honda Home Charging – BrightBlu']);
    expect((await request(app).put(`/api/v1/oems/${HONDA_OEM_ID}/email`).set('Cookie', as('MANAGER')).send({ senderName: null, showLogo: false, templates: {} })).status).toBe(403);
  });
});

describe('invoice numbering per OEM', () => {
  it('detects patterns that could produce the same number', () => {
    expect(patternsCollide({ pattern: '{BRAND}/{CLIENT}/{FY}/{SEQ:4}', client: 'HD' }, { pattern: 'BB/HD/{FY}/{SEQ:4}', client: 'HY' }, 'BB')).toBe(true);
    expect(patternsCollide({ pattern: '{BRAND}/{CLIENT}/{FY}/{SEQ:4}', client: 'HD' }, { pattern: '{BRAND}/{CLIENT}/{FY}/{SEQ:4}', client: 'HY' }, 'BB')).toBe(false);
    // A fixed digit can meet a sequence digit: X1 + 23 vs X + 123.
    expect(patternsCollide({ pattern: 'X1{SEQ:2}/{FY}', client: 'A' }, { pattern: 'X{SEQ:3}/{FY}', client: 'B' }, 'BB')).toBe(true);
    expect(patternsCollide({ pattern: '{CLIENT}/{FY}/{SEQ:4}', client: 'HD' }, { pattern: '{CLIENT}/{FY}/{SEQ:5}', client: 'HD' }, 'BB')).toBe(false); // different length
  });

  it('rejects a pattern that clashes with another OEM or has nothing unique; saves a good one with history', async () => {
    const kia = (await prisma.oem.findUniqueOrThrow({ where: { code: 'KIA' } })).id;
    const url = `/api/v1/oems/${kia}/invoice-settings`;
    const clash = await request(app).put(url).set('Cookie', as('ADMIN')).send({ pattern: 'BB/HD/{FY}/{SEQ:4}' });
    expect(clash.status).toBe(422);
    expect(clash.body.error.details.clashes).toEqual(['Honda']);
    const generic = await request(app).put(url).set('Cookie', as('ADMIN')).send({ pattern: '{BRAND}/{FY}/{SEQ:4}' });
    expect(generic.status).toBe(422);
    expect(generic.body.error.message).toMatch(/\{CLIENT\} or fixed text/);
    const ok = await request(app).put(url).set('Cookie', as('ADMIN')).send({ pattern: 'KIA/{FY}/{SEQ:4}' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ pattern: 'KIA/{FY}/{SEQ:4}', version: 2, check: { ok: true } });
    expect(ok.body.nextNumber).toMatch(/^KIA\/\d{2}-\d{2}\/0001$/);
    expect(await prisma.settingsHistory.count({ where: { key: `oem:${kia}:invoice_pattern` } })).toBe(1);
    // Changing the client code may not create a clash either.
    expect((await request(app).put(`/api/v1/oems/${HONDA_OEM_ID}/invoice-settings`).set('Cookie', as('ADMIN')).send({ pattern: '{CLIENT}/{FY}/{SEQ:4}' })).status).toBe(200);
    const rename = await request(app).patch(`/api/v1/oems/${kia}`).set('Cookie', as('ADMIN')).send({ invoiceClientCode: 'KI' });
    expect(rename.status).toBe(200);
    await request(app).put(url).set('Cookie', as('ADMIN')).send({ pattern: '{CLIENT}/{FY}/{SEQ:4}' }).expect(200);
    const toHd = await request(app).patch(`/api/v1/oems/${kia}`).set('Cookie', as('ADMIN')).send({ invoiceClientCode: 'HDX' });
    expect(toHd.status).toBe(200); // HDX/26-27/0001 is longer than HD/26-27/0001: no clash
  });
});

describe('users', () => {
  let oemUserId = '';
  it('only the BrightBlu Admin creates OEM users; they sign in read-only', async () => {
    const body = { email: 'Ravi@Honda.example', name: 'Ravi (Honda)' };
    expect((await request(app).post(`/api/v1/oems/${HONDA_OEM_ID}/users`).set('Cookie', as('MANAGER')).send(body)).status).toBe(403);
    const r = await request(app).post(`/api/v1/oems/${HONDA_OEM_ID}/users`).set('Cookie', as('ADMIN')).send(body);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ email: 'ravi@honda.example', role: 'OEM_USER', orgType: 'OEM', oemId: HONDA_OEM_ID, active: true });
    oemUserId = r.body.id;
    expect((await request(app).post(`/api/v1/oems/${HONDA_OEM_ID}/users`).set('Cookie', as('ADMIN')).send(body)).status).toBe(409);
    const login = await request(app).post('/api/v1/auth/login').send({ email: 'ravi@honda.example', password: PASSWORD });
    expect(login.status).toBe(200);
    const cookie = login.headers['set-cookie'] as unknown as string[];
    expect((await request(app).post(`/api/v1/oems/${HONDA_OEM_ID}/users`).set('Cookie', cookie).send({ email: 'x@honda.example', name: 'X' })).body.error.code).toBe('READ_ONLY');
    expect((await request(app).get('/api/v1/users').set('Cookie', cookie)).status).toBe(403);
  });

  it('a deactivated OEM user cannot sign in; changes are audited', async () => {
    await request(app).patch(`/api/v1/oems/${HONDA_OEM_ID}/users/${oemUserId}`).set('Cookie', as('ADMIN')).send({ active: false }).expect(200);
    const login = await request(app).post('/api/v1/auth/login').send({ email: 'ravi@honda.example', password: PASSWORD });
    expect(login.status).toBe(403);
    expect(login.body.error.code).toBe('USER_INACTIVE');
    const actions = (await prisma.auditLog.findMany({ where: { entityId: oemUserId }, select: { action: true } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['USER_CREATED', 'USER_DEACTIVATED']));
    expect((await request(app).get(`/api/v1/oems/${HONDA_OEM_ID}/users`).set('Cookie', as('ADMIN'))).body.items).toHaveLength(1);
  });

  it('the Admin invites BrightBlu users with a role and OEM restriction; the list has BrightBlu users only', async () => {
    const r = await request(app).post('/api/v1/users').set('Cookie', as('ADMIN')).send({ email: 'neha@brightblu.test', name: 'Neha', role: 'MANAGER', oemIds: [HONDA_OEM_ID] });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ role: 'MANAGER', orgType: 'BRIGHTBLU' });
    const list = await request(app).get('/api/v1/users').set('Cookie', as('ADMIN'));
    expect(list.body.items.every((u: { orgType: string }) => u.orgType === 'BRIGHTBLU')).toBe(true);
    expect(list.body.items.find((u: { id: string }) => u.id === r.body.id).oems.map((o: { id: string }) => o.id)).toEqual([HONDA_OEM_ID]);
    await request(app).patch(`/api/v1/users/${r.body.id}`).set('Cookie', as('ADMIN')).send({ role: 'OPERATIONS' }).expect(200);
    expect((await request(app).patch(`/api/v1/users/${U.ADMIN!.id}`).set('Cookie', as('ADMIN')).send({ active: false })).body.error.code).toBe('SELF_CHANGE');
    expect((await request(app).put(`/api/v1/users/${oemUserId}/oem-access`).set('Cookie', as('ADMIN')).send({ oemIds: [] })).body.error.code).toBe('NOT_BRIGHTBLU_USER');
    expect((await request(app).post('/api/v1/users').set('Cookie', as('MANAGER')).send({ email: 'x@brightblu.test', name: 'X', role: 'ADMIN' })).status).toBe(403);
  });
});
