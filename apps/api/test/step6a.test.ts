/**
 * Step 6a: Zoho Books foundation. Real client transport (token refresh, retries, no secrets in logs),
 * dealer → Zoho contact sync, requests blocked for unsynced dealers, Zoho items / taxes / accounting rules
 * in mock mode, and no custom invoice numbering left in the code.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { syncDealerToZoho } from '../src/services/dealerZoho.js';
import { MockZohoClient, RealZohoClient, ZohoError, setZohoClient, zoho } from '../src/services/zoho/index.js';
import { createDealer, HONDA_OEM_ID, resetDb, seedPricing, userWithCookie } from './helpers.js';

const app = createApp();
const U: Record<string, string> = {};
const as = (r: string) => U[r]!;

/** A fake fetch: answers token calls itself and API calls from `api` in order; records every call. */
function fakeFetch(api: (Response | Error)[]) {
  const calls: { url: string; auth: string | null }[] = [];
  let tokens = 0;
  const fn = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/oauth/v2/token')) {
      tokens++;
      return new Response(JSON.stringify({ access_token: `tok-${tokens}`, expires_in: 3600 }));
    }
    calls.push({ url: u, auth: (init?.headers as Record<string, string> | undefined)?.Authorization ?? null });
    const next = api.shift();
    if (!next) throw new Error('no more fake responses');
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { fn, calls, tokens: () => tokens };
}
const ok = (body: object) => new Response(JSON.stringify({ code: 0, ...body }));
const ORG = { organizations: [{ organization_id: '60001', name: 'BrightBlu Test Org', currency_code: 'INR', gst_no: '27AABCB1234F1Z5' }] };

function realClient(f: ReturnType<typeof fakeFetch>, logs: string[] = [], sleeps: number[] = []) {
  return new RealZohoClient({
    mode: 'test',
    dc: 'in',
    clientId: 'client-id',
    clientSecret: 'TOP-SECRET-CLIENT',
    refreshToken: 'TOP-SECRET-REFRESH',
    orgId: '60001',
    maxRetries: 3,
    fetchImpl: f.fn,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    log: (l) => logs.push(l),
  });
}

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  for (const r of ['ADMIN', 'OPERATIONS'] as const) U[r] = (await userWithCookie(r)).cookie;
});
afterAll(() => setZohoClient(new MockZohoClient()));

describe('real Zoho client transport', () => {
  it('uses the India data center and organization_id, caches the token and refreshes it once on 401', async () => {
    const f = fakeFetch([new Response('{}', { status: 401 }), ok(ORG), ok(ORG)]);
    const c = realClient(f);
    expect(await c.getOrganization()).toMatchObject({ id: '60001', name: 'BrightBlu Test Org' });
    await c.getOrganization();
    expect(f.tokens()).toBe(2); // first token, then one refresh after the 401; the second call reuses it
    expect(f.calls.map((x) => x.auth)).toEqual(['Zoho-oauthtoken tok-1', 'Zoho-oauthtoken tok-2', 'Zoho-oauthtoken tok-2']);
    expect(f.calls[0]!.url).toMatch(/^https:\/\/www\.zohoapis\.in\/books\/v3\/organizations\?organization_id=60001/);
  });

  it('retries 429 (honouring Retry-After), 5xx and timeouts with backoff, and never logs secrets', async () => {
    const logs: string[] = [];
    const sleeps: number[] = [];
    const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    const f = fakeFetch([new Response('{}', { status: 429, headers: { 'retry-after': '7' } }), new Response('{}', { status: 503 }), timeout, ok(ORG)]);
    await realClient(f, logs, sleeps).getOrganization();
    expect(f.calls).toHaveLength(4);
    expect(sleeps[0]).toBe(7000);
    expect(sleeps).toHaveLength(3);
    expect(logs.join('\n')).not.toMatch(/TOP-SECRET|tok-\d/);
  });

  it('gives up after the last retry with a readable, retryable error; a 4xx is not retried', async () => {
    const f = fakeFetch([new Response('{}', { status: 500 }), new Response('{}', { status: 500 }), new Response('{}', { status: 500 }), new Response('{}', { status: 500 })]);
    const e = await realClient(f).getOrganization().catch((x) => x);
    expect(e).toBeInstanceOf(ZohoError);
    expect(e).toMatchObject({ httpStatus: 500, retryable: true });
    expect(e.message).toMatch(/not responding/);

    const g = fakeFetch([new Response(JSON.stringify({ code: 1002, message: 'Contact does not exist.' }), { status: 404 })]);
    const e2 = await realClient(g).getItem('x').catch((x) => x);
    expect(e2).toMatchObject({ httpStatus: 404, zohoCode: 1002, retryable: false });
    expect(g.calls).toHaveLength(1);
  });
});

describe('dealer → Zoho contact', () => {
  it('finds an existing contact by GSTIN, otherwise creates one; both are audited', async () => {
    const mock = new MockZohoClient();
    setZohoClient(mock);
    const existing = await mock.createContact({ name: 'Pune Auto World', gstin: '27AABCP1234F1Z5', placeOfSupply: 'MH', emails: [] });
    const known = await createDealer({ name: 'Pune Auto World', emails: ['a@pune.example'], gstin: '27AABCP1234F1Z5', state: 'Maharashtra', zohoContactId: null }, 'SYNC-1');
    const fresh = await createDealer({ name: 'Bengaluru Motors', emails: ['a@blr.example'], gstin: '29AABCB1234F1Z5', state: 'Karnataka', zohoContactId: null }, 'SYNC-2');

    expect(await syncDealerToZoho(known.id)).toMatchObject({ status: 'SYNCED', contactId: existing.id });
    const r2 = await syncDealerToZoho(fresh.id);
    expect(r2.status).toBe('SYNCED');
    expect(r2.contactId).not.toBe(existing.id);
    expect((await mock.findContactByGstin('29AABCB1234F1Z5'))?.id).toBe(r2.contactId);

    const audits = await prisma.auditLog.findMany({ where: { action: 'DEALER_ZOHO_SYNCED', entityId: { in: [known.id, fresh.id] } } });
    expect(audits.map((a) => (a.after as { how: string }).how).sort()).toEqual(['created', 'found']);
    expect(await prisma.dealer.findUniqueOrThrow({ where: { id: fresh.id } })).toMatchObject({ zohoSyncStatus: 'SYNCED', zohoSyncError: null });
  });

  it('a dealer without a GSTIN fails with a reason; a Zoho outage is saved as FAILED and thrown for the job to retry', async () => {
    setZohoClient(new MockZohoClient());
    const noGst = await createDealer({ name: 'No GST Motors', emails: ['a@nogst.example'], zohoContactId: null }, 'SYNC-3');
    expect(await syncDealerToZoho(noGst.id)).toMatchObject({ status: 'FAILED', error: 'The dealer has no GSTIN' });

    const down = new MockZohoClient();
    down.findContactByGstin = async () => {
      throw new ZohoError('Zoho is not responding (GET /contacts, HTTP 503)', 503, null, null, true);
    };
    setZohoClient(down);
    const d = await createDealer({ name: 'Outage Motors', emails: ['a@out.example'], gstin: '27AABCO1234F1Z5', zohoContactId: null }, 'SYNC-4');
    await expect(syncDealerToZoho(d.id)).rejects.toThrow(/not responding/);
    expect(await prisma.dealer.findUniqueOrThrow({ where: { id: d.id } })).toMatchObject({ zohoSyncStatus: 'FAILED', zohoSyncError: expect.stringMatching(/not responding/) });
    setZohoClient(new MockZohoClient());
  });

  it('creating a dealer queues a sync; an edit re-syncs only when a Zoho field changes', async () => {
    const add = await request(app).post('/api/v1/dealer-master').set('Cookie', as('ADMIN')).send({ oemId: HONDA_OEM_ID, dealerCode: 'SYNC-5', name: 'Queue Motors', emails: ['a@queue.example'], gstin: '27AABCQ1234F1Z5', state: 'Maharashtra', billingAddress: '1 Road' });
    expect(add.status).toBe(201);
    const jobs = () => prisma.job.count({ where: { type: 'SYNC_DEALER_ZOHO', refId: add.body.id } });
    expect(await jobs()).toBe(1);
    const base = { name: 'Queue Motors', emails: ['a@queue.example'], gstin: '27AABCQ1234F1Z5', state: 'Maharashtra', billingAddress: '1 Road', active: true };
    await request(app).patch(`/api/v1/dealer-master/${add.body.id}`).set('Cookie', as('ADMIN')).send({ ...base, phone: '9820012345' }).expect(200);
    expect(await jobs()).toBe(1); // phone is not on the Zoho contact
    await request(app).patch(`/api/v1/dealer-master/${add.body.id}`).set('Cookie', as('ADMIN')).send({ ...base, phone: '9820012345', name: 'Queue Motors Pvt Ltd' }).expect(200);
    expect(await jobs()).toBe(2);
  });

  it('"Sync with Zoho" reports the status per dealer', async () => {
    const r = await request(app).post(`/api/v1/oems/${HONDA_OEM_ID}/dealers/zoho-sync`).set('Cookie', as('ADMIN')).send({ onlyUnsynced: true });
    expect(r.status).toBe(200);
    const byCode = Object.fromEntries(r.body.results.map((x: { dealerCode: string; status: string }) => [x.dealerCode, x.status]));
    expect(byCode).toMatchObject({ 'SYNC-3': 'FAILED', 'SYNC-4': 'SYNCED', 'SYNC-5': 'SYNCED' });
    expect(r.body.failed).toBe(1);
    expect((await request(app).post(`/api/v1/oems/${HONDA_OEM_ID}/dealers/zoho-sync`).set('Cookie', as('OPERATIONS')).send({})).status).toBe(403);
  });
});

describe('payment requests need a synced dealer', () => {
  it('blocks the request (and says why in the preview) until the dealer has a Zoho contact', async () => {
    const d = await createDealer({ name: 'Unsynced Motors', emails: ['a@unsynced.example'], gstin: '27AABCU1234F1Z5', state: 'Maharashtra', zohoContactId: null }, 'SYNC-6');
    const b = await request(app).post('/api/v1/bookings').set('Cookie', as('OPERATIONS')).send({ bookingId: 'ZOHO-1', oemId: HONDA_OEM_ID, dealerId: d.id, chargerSku: 'JOLT-LITE' });
    expect(b.status).toBe(201);
    const preview = await request(app).get(`/api/v1/bookings/${b.body.publicId}/stages/SURVEY/requests/preview?channel=RAZORPAY_LINK`).set('Cookie', as('OPERATIONS'));
    expect(preview.body).toMatchObject({ allowed: false, reason: expect.stringMatching(/not synced with Zoho/) });
    const send = await request(app).post(`/api/v1/bookings/${b.body.publicId}/stages/SURVEY/requests`).set('Cookie', as('OPERATIONS')).send({ channel: 'RAZORPAY_LINK' });
    expect(send.status).toBe(409);
    expect(send.body.error.code).toBe('DEALER_NOT_SYNCED');

    await syncDealerToZoho(d.id);
    const again = await request(app).post(`/api/v1/bookings/${b.body.publicId}/stages/SURVEY/requests`).set('Cookie', as('OPERATIONS')).send({ channel: 'RAZORPAY_LINK' });
    expect(again.status).toBe(201);
  });
});

describe('mock mode end to end, without Zoho credentials', () => {
  it('Settings → System shows Zoho connected in mock mode', async () => {
    expect(zoho().mode).toBe('mock');
    const h = await request(app).get('/api/v1/admin/zoho/health').set('Cookie', as('ADMIN'));
    expect(h.body).toMatchObject({ mode: 'mock', connected: true, organization: { id: 'mock-org' }, error: null });
    expect((await request(app).get('/api/v1/admin/zoho/health').set('Cookie', as('OPERATIONS'))).status).toBe(403);
  });

  it('maps a Zoho item per stage in Pricing; an unknown item is refused', async () => {
    const items = await request(app).get('/api/v1/admin/zoho/items').set('Cookie', as('ADMIN'));
    expect(items.body.items.map((i: { id: string }) => i.id)).toEqual(['mock-item-survey', 'mock-item-kit']);
    const body = { surveyAmountPaise: 177000, kitAmountPaise: 5723000, gstMode: 'INCLUSIVE', surveyZohoItemId: 'mock-item-survey', kitZohoItemId: 'mock-item-kit' };
    await request(app).put(`/api/v1/oems/${HONDA_OEM_ID}/pricing`).set('Cookie', as('ADMIN')).send(body).expect(200);
    expect(await prisma.oemPricing.findUniqueOrThrow({ where: { oemId: HONDA_OEM_ID } })).toMatchObject({ surveyZohoItemId: 'mock-item-survey', kitZohoItemId: 'mock-item-kit' });
    const bad = await request(app).put(`/api/v1/oems/${HONDA_OEM_ID}/pricing`).set('Cookie', as('ADMIN')).send({ ...body, kitZohoItemId: 'no-such-item' });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('UNKNOWN_ZOHO_ITEM');
    // Not sending the items keeps them.
    await request(app).put(`/api/v1/oems/${HONDA_OEM_ID}/pricing`).set('Cookie', as('ADMIN')).send({ surveyAmountPaise: 177000, kitAmountPaise: 5723000 }).expect(200);
    expect((await prisma.oemPricing.findUniqueOrThrow({ where: { oemId: HONDA_OEM_ID } })).kitZohoItemId).toBe('mock-item-kit');
  });

  it('saves the accounting rules and tax mapping with defaults, history and audit', async () => {
    const s0 = await request(app).get('/api/v1/settings').set('Cookie', as('ADMIN'));
    expect(s0.body.accounting).toMatchObject({ quoteValidityDays: null, invoiceDateRule: 'PAYMENT_DATE_IST', postRazorpayFeesToZoho: false, salesReturnOnRefund: {} });
    const taxes = await request(app).get('/api/v1/admin/zoho/taxes').set('Cookie', as('ADMIN'));
    expect(taxes.body.taxes.map((t: { id: string }) => t.id)).toEqual(['mock-tax-gst18', 'mock-tax-igst18']);
    const rules = { quoteValidityDays: 15, invoiceDateRule: 'PAYMENT_DATE_IST', postRazorpayFeesToZoho: false, salesReturnOnRefund: { [HONDA_OEM_ID]: { SURVEY: false } }, zohoTaxIntraId: 'mock-tax-gst18', zohoTaxInterId: 'mock-tax-igst18', zohoDepositAccountId: null };
    const r = await request(app).put('/api/v1/settings/accounting').set('Cookie', as('ADMIN')).send(rules);
    expect(r.status).toBe(200);
    expect(r.body.accounting).toMatchObject(rules);
    expect(await prisma.settingsHistory.count({ where: { key: 'accounting_rules' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'SETTINGS_UPDATED', entityId: 'accounting' } })).toBe(1);
    const badTax = await request(app).put('/api/v1/settings/accounting').set('Cookie', as('ADMIN')).send({ ...rules, zohoTaxInterId: 'nope' });
    expect(badTax.body.error.code).toBe('UNKNOWN_ZOHO_TAX');
    expect((await request(app).put('/api/v1/settings/accounting').set('Cookie', as('OPERATIONS')).send(rules)).status).toBe(403);
  });
});

describe('no custom invoice numbering is left', () => {
  it('the source has no {BRAND}/{CLIENT} series, counters or pattern settings', async () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const files: string[] = [];
    const walk = async (dir: string) => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) await walk(p);
        else if (/\.(ts|tsx)$/.test(e.name)) files.push(p);
      }
    };
    await walk(path.join(root, 'src'));
    await walk(path.join(root, '../web/src'));
    const banned = [/\{CLIENT\}/, /\{BRAND\}/, /nextInvoiceNumber/, /invoiceCounter/, /invoice_counters/, /oemInvoiceSettings/, /oem_invoice_settings/, /invoice-settings/, /settings\.invoice_format/];
    const hits: string[] = [];
    for (const f of files) {
      const text = await readFile(f, 'utf8');
      for (const re of banned) if (re.test(text)) hits.push(`${path.relative(root, f)}: ${re}`);
    }
    expect(hits).toEqual([]);
  });
});
