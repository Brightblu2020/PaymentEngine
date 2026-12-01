/** Step 5: reconciliation, settings versioning, invoice format, report totals, append-only audit log. */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { nextInvoiceNumber, validateInvoiceFormat } from '../src/services/invoiceNumber.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { setRazorpayClient } from '../src/services/razorpay/index.js';
import { MockRazorpayClient } from '../src/services/razorpay/mock.js';
import type { GatewayPayment } from '../src/services/razorpay/types.js';
import { resetDb, seedPricing, userWithCookie, HONDA_OEM_ID, bid, createDealer } from './helpers.js';

const app = createApp();
registerAllJobHandlers();

/** Razorpay knows a captured payment that never reached us (webhook lost). */
class MissedPaymentClient extends MockRazorpayClient {
  extra: (GatewayPayment & { notes?: Record<string, string> })[] = [];
  override async listPayments(from: Date, to: Date) {
    return [...(await super.listPayments(from, to)), ...this.extra];
  }
}
const client = new MissedPaymentClient();

let admin = { id: '', cookie: '' };
let manager = { id: '', cookie: '' };
let ops = { id: '', cookie: '' };
let accountant = { id: '', cookie: '' };

beforeAll(async () => {
  setRazorpayClient(client);
  await resetDb();
  await seedPricing();
  admin = await userWithCookie('ADMIN');
  manager = await userWithCookie('MANAGER');
  ops = await userWithCookie('OPERATIONS');
  accountant = await userWithCookie('ACCOUNTANT');
  const dealer = await createDealer({ name: 'Recon Honda', emails: ['a@recon.example'], state: 'Maharashtra' }, 'RC-1');
  await request(app)
    .post('/api/v1/bookings')
    .set('Cookie', ops.cookie)
    .send({ chargerSku: 'JOLT-LITE', bookingId: 'HND-R-1', customerName: 'Recon Test', phone: '9820011155', email: 'r@example.com', address: '1 Rd', city: 'Pune', state: 'Maharashtra', pincode: '411001', carModel: 'Honda e:Ny1', dealerId: dealer.id })
    .expect(201);
});

afterAll(() => setRazorpayClient(new MockRazorpayClient()));

describe('reconciliation', () => {
  it('finds a payment Razorpay has but we missed, processes it once, and marks the item resolved', async () => {
    const req = await request(app).post('/api/v1/bookings/HND-R-1/stages/SURVEY/requests').set('Cookie', ops.cookie).send({ channel: 'RAZORPAY_LINK' });
    expect(req.status).toBe(201);
    client.extra = [{ id: 'pay_missed1', amount: 177000, status: 'captured', method: 'upi', created_at: Math.floor(Date.now() / 1000), notes: { payment_request_id: req.body.id } }];

    const run = await request(app).post('/api/v1/reconciliation/run').set('Cookie', manager.cookie).send({});
    expect(run.status).toBe(201);
    expect(run.body).toMatchObject({ status: 'COMPLETED', autoResolved: 1 });
    expect(await prisma.payment.count({ where: { razorpayPaymentId: 'pay_missed1' } })).toBe(1);
    const stage = await prisma.bookingStage.findUniqueOrThrow({ where: { bookingId_stage: { bookingId: await bid('HND-R-1'), stage: 'SURVEY' } } });
    expect(stage.status).toBe('INITIATE_SURVEY');
    const item = await prisma.reconciliationItem.findFirstOrThrow({ where: { kind: 'PAID_IN_RAZORPAY_NOT_IN_DB' } });
    expect(item.status).toBe('RESOLVED');

    // Second run: already known, nothing processed twice.
    const again = await request(app).post('/api/v1/reconciliation/run').set('Cookie', admin.cookie).send({});
    expect(again.body.autoResolved).toBe(0);
    expect(await prisma.payment.count({ where: { razorpayPaymentId: 'pay_missed1' } })).toBe(1);
  });

  it('flags a missing invoice and lets a manager resolve it with a note', async () => {
    // Payment older than the 1 h grace period, no invoice yet (jobs have not run).
    await prisma.payment.update({ where: { razorpayPaymentId: 'pay_missed1' }, data: { capturedAt: new Date(Date.now() - 3 * 3600_000), createdAt: new Date(Date.now() - 3 * 3600_000) } });
    await request(app).post('/api/v1/reconciliation/run').set('Cookie', manager.cookie).send({}).expect(201);
    const open = await prisma.reconciliationItem.findFirstOrThrow({ where: { kind: 'INVOICE_MISSING', status: 'OPEN' } });
    expect((await request(app).post(`/api/v1/reconciliation/items/${open.id}/resolve`).set('Cookie', manager.cookie).send({ note: 'ok' })).status).toBe(400);
    const res = await request(app).post(`/api/v1/reconciliation/items/${open.id}/resolve`).set('Cookie', manager.cookie).send({ note: 'Invoice job re-run manually' });
    expect(res.status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: 'RECON_ITEM_RESOLVED', entityId: open.id } })).toBe(1);
  });

  it('Accountant gets 403 on reconciliation and on settings writes', async () => {
    expect((await request(app).post('/api/v1/reconciliation/run').set('Cookie', accountant.cookie).send({})).status).toBe(403);
    expect((await request(app).get('/api/v1/reconciliation/runs').set('Cookie', accountant.cookie)).status).toBe(403);
    const price = { surveyAmountPaise: 100000, kitAmountPaise: 100000, gstMode: 'INCLUSIVE' };
    expect((await request(app).put(`/api/v1/oems/${HONDA_OEM_ID}/pricing`).set('Cookie', accountant.cookie).send(price)).status).toBe(403);
    expect((await request(app).put(`/api/v1/oems/${HONDA_OEM_ID}/pricing`).set('Cookie', manager.cookie).send(price)).status).toBe(403);
  });
});

describe('settings', () => {
  it('a change writes history and an audit entry, and bumps the version', async () => {
    // Prices are per OEM (Step 5h): OEM settings -> Pricing.
    const res = await request(app).put(`/api/v1/oems/${HONDA_OEM_ID}/pricing`).set('Cookie', admin.cookie).send({ surveyAmountPaise: 118000, kitAmountPaise: 5723000, gstMode: 'INCLUSIVE' });
    expect(res.status).toBe(200);
    const h = await prisma.settingsHistory.findFirstOrThrow({ where: { key: `oem:${HONDA_OEM_ID}:pricing` } });
    expect(h).toMatchObject({ oldValue: { surveyAmountPaise: 177000 }, newValue: { surveyAmountPaise: 118000 }, changedById: admin.id });
    expect((await prisma.oemPricing.findUniqueOrThrow({ where: { oemId: HONDA_OEM_ID } })).version).toBe(2);
    const a = await prisma.auditLog.findFirstOrThrow({ where: { action: 'OEM_PRICING_UPDATED', entityId: HONDA_OEM_ID } });
    expect(a.before).toMatchObject({ surveyAmountPaise: 177000 });
    expect(a.after).toMatchObject({ surveyAmountPaise: 118000 });
  });

  it('validates the invoice number format (length, {SEQ}, {FY})', () => {
    expect(validateInvoiceFormat('{BRAND}/{CLIENT}/{FY}/{SEQ:4}', 'BB', 'HD')).toMatchObject({ ok: true, example: 'BB/HD/26-27/0001', maxLength: 16 });
    expect(validateInvoiceFormat('{BRAND}/{CLIENT}/{FY}', 'BB', 'HD').ok).toBe(false);
    expect(validateInvoiceFormat('{BRAND}/{CLIENT}/{SEQ:4}', 'BB', 'HD').errors.join()).toMatch(/\{FY\}/);
    expect(validateInvoiceFormat('BRIGHT/{CLIENT}/{FY}/{SEQ:5}', 'BB', 'HD').errors.join()).toMatch(/Too long/);
    expect(validateInvoiceFormat('{BRAND}-{FY}-{SEQ:4}-{X}', 'BB', 'HD').ok).toBe(false);
  });

  it('a format change affects new invoices only and never resets the sequence', async () => {
    const at = new Date('2032-05-01T00:00:00Z');
    const first = await prisma.$transaction((tx) => nextInvoiceNumber(tx, at, HONDA_OEM_ID));
    expect(first).toMatchObject({ invoiceNumber: 'BB/HD/32-33/0001', formatVersion: 1 });

    // The pattern is per OEM since Step 5h (OEM settings -> Invoice numbering).
    const url = `/api/v1/oems/${HONDA_OEM_ID}/invoice-settings`;
    const bad = await request(app).put(url).set('Cookie', admin.cookie).send({ pattern: '{BRAND}{SEQ:4}' });
    expect(bad.status).toBe(422);
    const ok = await request(app).put(url).set('Cookie', admin.cookie).send({ pattern: '{CLIENT}-{FY}-{SEQ:5}' });
    expect(ok.status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: 'OEM_INVOICE_PATTERN_UPDATED', entityId: HONDA_OEM_ID } })).toBe(1);

    const second = await prisma.$transaction((tx) => nextInvoiceNumber(tx, at, HONDA_OEM_ID));
    expect(second).toMatchObject({ invoiceNumber: 'HD-32-33-00002', formatVersion: 2, seq: 2 });
    // Put the default back for the other tests.
    await request(app).put(url).set('Cookie', admin.cookie).send({ pattern: '{BRAND}/{CLIENT}/{FY}/{SEQ:4}' }).expect(200);
  });

  it('new requests use the current settings price (only new requests are affected)', async () => {
    const preview = await request(app).get('/api/v1/bookings/HND-R-1/stages/INSTALLATION_KIT/requests/preview?channel=RAZORPAY_LINK').set('Cookie', ops.cookie);
    expect(preview.body.gst.totalPaise).toBe(5723000);
    const oldReq = await prisma.paymentRequest.findFirstOrThrow({ where: { bookingStage: { booking: { oemBookingId: 'HND-R-1' }, stage: 'SURVEY' } }, orderBy: { createdAt: 'asc' } });
    expect(Number(oldReq.amountPaise)).toBe(177000); // the request sent before the change keeps its amount
  });
});

describe('reports', () => {
  it('CSV totals match the DB totals, with a UTF-8 BOM and an audit entry', async () => {
    await runDueJobs(); // invoice for pay_missed1
    const res = await request(app).get('/api/v1/reports/collections/export.csv').set('Cookie', accountant.cookie).buffer(true).parse((r, cb) => {
      let data = '';
      r.setEncoding('utf8');
      r.on('data', (c: string) => (data += c));
      r.on('end', () => cb(null, data));
    });
    expect(res.status).toBe(200);
    const body = res.body as string;
    expect(body.charCodeAt(0)).toBe(0xfeff);
    const lines = body.trim().split('\r\n');
    const total = lines[lines.length - 1]!.split(',');
    const db = await prisma.payment.aggregate({ where: { status: { not: 'FAILED' } }, _sum: { amountPaise: true } });
    expect(total[0]).toBe('TOTAL');
    const amountCol = lines[0]!.replace(/^\uFEFF/, '').split(',').findIndex((h) => h.includes('Amount'));
    expect(total[amountCol]).toBe((Number(db._sum.amountPaise) / 100).toFixed(2));
    expect(await prisma.auditLog.count({ where: { action: 'REPORT_EXPORTED', entityId: 'collections' } })).toBe(1);

    const preview = await request(app).get('/api/v1/reports/invoices').set('Cookie', accountant.cookie);
    expect(preview.status).toBe(200);
    expect(preview.body.totals.total).toBe(177000);
    const pdf = await request(app).get('/api/v1/reports/invoices/export.pdf').set('Cookie', accountant.cookie);
    expect(pdf.headers['content-type']).toContain('application/pdf');
  });
});

describe('audit log is append-only', () => {
  it('the app role (bb_app) cannot UPDATE or DELETE, and the trigger blocks everyone', async () => {
    const row = await prisma.auditLog.findFirstOrThrow();
    const asApp = (sql: string) =>
      prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET LOCAL ROLE bb_app');
        return tx.$executeRawUnsafe(sql);
      });
    await expect(asApp(`UPDATE audit_logs SET action = 'X' WHERE id = '${row.id}'`)).rejects.toThrow(/permission denied/);
    await expect(asApp(`DELETE FROM audit_logs WHERE id = '${row.id}'`)).rejects.toThrow(/permission denied/);
    // INSERT and SELECT still work for the app role.
    await expect(asApp(`INSERT INTO audit_logs (id, action, entity_type) VALUES (gen_random_uuid(), 'TEST', 'test')`)).resolves.toBe(1);
    // Even the owner is stopped by the trigger.
    await expect(prisma.auditLog.update({ where: { id: row.id }, data: { action: 'X' } })).rejects.toThrow(/append-only/);
    await expect(prisma.auditLog.delete({ where: { id: row.id } })).rejects.toThrow(/append-only/);
  });
});

describe('audit log API', () => {
  it('filters and shows system actions; Accountant and Ops get 403', async () => {
    const res = await request(app).get('/api/v1/audit-logs?actorId=system&action=PAYMENT_CAPTURED').set('Cookie', admin.cookie);
    expect(res.status).toBe(200);
    expect(res.body.items[0]).toMatchObject({ action: 'PAYMENT_CAPTURED', actor: { name: 'System' } });
    expect(res.body.facets.actions).toContain('OEM_PRICING_UPDATED');
    expect((await request(app).get('/api/v1/audit-logs').set('Cookie', accountant.cookie)).status).toBe(403);
    expect((await request(app).get('/api/v1/audit-logs').set('Cookie', ops.cookie)).status).toBe(403);
  });
});

