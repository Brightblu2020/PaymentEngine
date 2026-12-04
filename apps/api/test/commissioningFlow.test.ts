/** Step 4: commissioning write endpoints, photo upload, submit, report job, staff panel. */
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import type { Commissioning } from '@prisma/client';
import { buildChecks } from '../src/services/commissioningFlow.js';
import { formatReportNumber } from '../src/services/commissioningReport.js';
import { financialYear } from '../src/lib/fy.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { DEFAULT_COMMISSIONING_CONFIG } from '../src/services/settingsStore.js';
import { resetDb, seedPricing, userWithCookie, EXAMPLE_SKU_ID, HONDA_OEM_ID, bid, createDealer } from './helpers.js';

const app = createApp();
registerAllJobHandlers();
const KEY = process.env.MOBILE_APP_KEY!;
const DEV_A: string = randomUUID();
const DEV_B: string = randomUUID();
const BASE = '/api/v1/mobile/commissioning';
// 1x1 JPEG.
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

const h = (device = DEV_A) => ({ 'X-App-Key': KEY, 'X-Device-Id': device, 'X-App-Version': '1.0.0', 'X-Engineer-Name': 'Ravi Kumar', 'X-Engineer-Mobile': '9876543210' });
const start = (bookingId: string, device = DEV_A, clientId = randomUUID()) => request(app).post(BASE).set(h(device)).send({ bookingId, clientId });
const patch = (id: string, body: object, device = DEV_A) => request(app).patch(`${BASE}/${id}`).set(h(device)).send(body);
const photo = (id: string, type: string, file = JPEG, opts: { hash?: string; mime?: string; device?: string } = {}) =>
  request(app)
    .post(`${BASE}/${id}/photos`)
    .set(h(opts.device))
    .field('type', type)
    .field('sha256', opts.hash ?? sha(file))
    .field('capturedAt', '2026-11-29T10:00:00+05:30')
    .field('gpsLat', '12.97')
    .field('gpsLng', '77.59')
    .attach('file', file, { filename: 'p.jpg', contentType: opts.mime ?? 'image/jpeg' });
const submit = (id: string, device = DEV_A) => request(app).post(`${BASE}/${id}/submit`).set(h(device));

const READINGS = {
  chargerId: 'CHG-001',
  chargerSerial: 'jh7-serial-1',
  serialSource: 'BARCODE',
  sku: 'JH07SBB-W-E',
  model: 'JOLTHOME7',
  phase: 'SINGLE',
  firmwareVersion: '1.4.2',
  voltageL1: 231.5,
  currentL1: 0.2,
  chargerState: 'Available',
  warrantyStartDate: '2026-11-29',
  neVoltage: 0.8,
  rfidCards: ['RF-1'],
  rawReadings: { ble: { v: 231.5 } },
};
const PHOTOS_7KW = ['EARTHING_PIT', 'SERIAL_PLATE', 'CHARGER_FRONT', 'INPUT_TERMINAL'];

let dealerId = '';
let staff = { id: '', cookie: '' };
const readyBooking = async (bookingId: string) => {
  const paidAt = new Date('2026-11-20T10:00:00Z');
  await prisma.booking.create({
    data: { chargerSkuId: EXAMPLE_SKU_ID,
      oemId: HONDA_OEM_ID, oemBookingId: bookingId,
      customerName: 'Asha Rao',
      address: '12, MG Road',
      city: 'Bengaluru',
      dealerId,
      stages: {
        create: [
          { stage: 'SURVEY', status: 'INITIATE_SURVEY', amountPaise: 177000n, paidAt },
          { stage: 'INSTALLATION_KIT', status: 'INITIATE_INSTALLATION', amountPaise: 5723000n, paidAt },
        ],
      },
    },
  });
};
const fullDraft = async (bookingId: string, serial = READINGS.chargerSerial) => {
  const id = (await start(bookingId).expect(201)).body.id as string;
  await patch(id, { ...READINGS, chargerSerial: serial }).expect(200);
  for (const t of PHOTOS_7KW) await photo(id, t).expect(201);
  return id;
};

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  staff = await userWithCookie('OPERATIONS');
  dealerId = (await createDealer({ name: 'Flow Honda', emails: ['a@flow.example'] }, 'FL-1')).id;
  for (const b of ['CM-1', 'CM-2', 'CM-3', 'CM-4', 'CM-5']) await readyBooking(b);
  await prisma.booking.create({ data: { chargerSkuId: EXAMPLE_SKU_ID, oemId: HONDA_OEM_ID, oemBookingId: 'CM-PAUSE', dealerId, stages: { create: [{ stage: 'SURVEY', status: 'PAUSE', amountPaise: 177000n }, { stage: 'INSTALLATION_KIT', status: 'LOCKED', amountPaise: 5723000n }] } } });
});

describe('formatReportNumber', () => {
  it('uses BB/CM/{FY}/{SEQ:4}', () => {
    expect(formatReportNumber('26-27', 1)).toBe('BB/CM/26-27/0001');
    expect(formatReportNumber(financialYear(new Date('2027-04-01T00:00:00+05:30')), 42)).toBe('BB/CM/27-28/0042');
    expect(formatReportNumber(financialYear(new Date('2027-03-31T23:59:00+05:30')), 9999)).toBe('BB/CM/26-27/9999');
  });
});

describe('start', () => {
  it('is idempotent by clientId and resumes the same-device draft', async () => {
    const clientId = randomUUID();
    const a = await start('CM-1', DEV_A, clientId);
    expect(a.status).toBe(201);
    expect(a.body).toEqual({ id: expect.any(String), status: 'DRAFT' });
    const again = await start('CM-1', DEV_A, clientId);
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(a.body.id);
    // Same device, new clientId: returns the existing draft, no second row.
    expect((await start('CM-1', DEV_A)).body.id).toBe(a.body.id);
    expect(await prisma.commissioning.count({ where: { booking: { oemBookingId: 'CM-1' } } })).toBe(1);
    // clientId reused for another booking.
    expect((await start('CM-2', DEV_A, clientId)).body.error.code).toBe('CLIENT_ID_CONFLICT');
    const log = await prisma.auditLog.findFirst({ where: { action: 'commissioning.start', entityId: a.body.id } });
    expect(log?.actorId).toBeNull();
    expect((log?.after as { actor: { type: string; deviceId: string } }).actor).toMatchObject({ type: 'mobile', deviceId: DEV_A });
  });
  it('refuses when not ready (409 BOOKING_NOT_READY + readiness)', async () => {
    const r = await start('CM-PAUSE');
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ code: 'BOOKING_NOT_READY', details: { readiness: 'SURVEY_PENDING' } });
    // The lookup still warns another device (the start itself would take over: see commissioningTakeover.test.ts).
    const other = await request(app).get(`${BASE}/bookings/CM-1`).set(h(DEV_B));
    expect(other.body.readiness).toBe('IN_PROGRESS_ELSEWHERE');
    expect((await start('NOPE-1')).status).toBe(404);
  });
});

describe('PATCH', () => {
  it('only the same device, only while DRAFT', async () => {
    const id = (await start('CM-1')).body.id;
    const r = await patch(id, { voltageL1: 230 }, DEV_B);
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('NOT_YOUR_COMMISSIONING');
    expect((await patch(id, READINGS)).status).toBe(200);
    expect((await patch(id, { unknownField: 1 })).status).toBe(400);
    expect((await patch(id, { voltageL1: 'abc' })).status).toBe(400);
    const row = await prisma.commissioning.findUniqueOrThrow({ where: { id } });
    expect(Number(row.voltageL1)).toBe(231.5);
    expect(row.chargerSerial).toBe('JH7-SERIAL-1');
    expect(row.serialSource).toBe('BARCODE');
    expect((await patch(id, { serialSource: 'MANUAL' })).status).toBe(200);
    expect((await patch(id, { serialSource: 'NFC' })).status).toBe(400);
  });
});

describe('checks', () => {
  const base = { phase: 'SINGLE', voltageL1: 230, neVoltage: 0.5, chargerState: 'Available', errorCode: null, chargerSerial: 'S1' };
  const serialCheck = (serialSource: string | null) =>
    buildChecks({ ...base, serialSource } as unknown as Commissioning, DEFAULT_COMMISSIONING_CONFIG, []).items.find((i) => i.key === 'serial_source')!;
  it('MANUAL, BARCODE and old BLE rows are valid serial sources', () => {
    expect(serialCheck('MANUAL')).toMatchObject({ result: 'PASS', detail: 'typed from label' });
    expect(serialCheck('BARCODE')).toMatchObject({ result: 'PASS', detail: 'scanned from label' });
    expect(serialCheck('BLE')).toMatchObject({ result: 'PASS', detail: 'read over BLE' });
    expect(serialCheck(null).result).toBe('WARNING');
  });
});

describe('photos', () => {
  it('checks hash, type, size, replaces per type, caps OTHER at 5', async () => {
    const id = (await start('CM-1')).body.id;
    const bad = await photo(id, 'EARTHING_PIT', JPEG, { hash: 'a'.repeat(64) });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('PHOTO_HASH_MISMATCH');
    const png = Buffer.from('89504e470d0a1a0a0000', 'hex');
    expect((await photo(id, 'EARTHING_PIT', png, { mime: 'image/png' })).body.error.code).toBe('PHOTO_TYPE_NOT_ALLOWED');
    expect((await photo(id, 'EARTHING_PIT', png, { mime: 'image/jpeg' })).body.error.code).toBe('PHOTO_TYPE_NOT_ALLOWED');
    const big = Buffer.concat([JPEG, Buffer.alloc(2097152)]);
    const tooBig = await photo(id, 'EARTHING_PIT', big);
    expect(tooBig.status).toBe(413);
    expect(tooBig.body.error.code).toBe('PHOTO_TOO_LARGE');
    expect((await photo(id, 'EARTHING_PIT', JPEG, { device: DEV_B })).status).toBe(403);

    const first = await photo(id, 'EARTHING_PIT');
    expect(first.status).toBe(201);
    const second = await photo(id, 'EARTHING_PIT');
    expect(second.status).toBe(201);
    const rows = await prisma.commissioningPhoto.findMany({ where: { commissioningId: id, type: 'EARTHING_PIT' } });
    expect(rows.map((r) => r.id)).toEqual([second.body.id]);
    expect(rows[0]!.filePath).toMatch(new RegExp(`^commissioning/${await bid('CM-1')}/${id}/EARTHING_PIT_[0-9a-f-]+\\.jpg$`));

    for (let i = 0; i < 5; i++) expect((await photo(id, 'OTHER')).status).toBe(201);
    expect((await photo(id, 'OTHER')).body.error.code).toBe('PHOTO_LIMIT_REACHED');
  });
});

describe('submit + report job', () => {
  it('missing photos -> 422 INCOMPLETE with details.missing', async () => {
    const id = (await start('CM-2')).body.id;
    await patch(id, READINGS).expect(200);
    await photo(id, 'EARTHING_PIT').expect(201);
    const r = await submit(id);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('INCOMPLETE');
    expect(r.body.error.details.missing).toEqual(['photo:SERIAL_PLATE', 'photo:CHARGER_FRONT', 'photo:INPUT_TERMINAL']);
    await patch(id, { sku: 'JH11SBB-W-E', chargerState: 'Faulted' }).expect(200);
    expect((await submit(id)).body.error.details.missing).toEqual(expect.arrayContaining(['chargerState:not_faulted', 'sku:not_valid_for_model']));
    await request(app).post(`${BASE}/${id}/cancel`).set(h()).expect(200);
  });

  it('kit refunded since start -> 409 and FAILED KIT_REFUNDED', async () => {
    const id = await fullDraft('CM-3');
    await prisma.bookingStage.update({ where: { bookingId_stage: { bookingId: await bid('CM-3'), stage: 'INSTALLATION_KIT' } }, data: { status: 'KIT_PAYMENT_PENDING' } });
    const r = await submit(id);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('BOOKING_NOT_READY');
    const row = await prisma.commissioning.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status: 'FAILED', failureReason: 'KIT_REFUNDED' });
  });

  it('success enqueues the job; worker numbers reports in sequence, writes the PDF, marks COMPLETED', async () => {
    await prisma.commissioning.updateMany({ where: { booking: { oemBookingId: 'CM-1' }, status: 'DRAFT' }, data: { status: 'CANCELLED' } });
    const id1 = await fullDraft('CM-1');
    const r = await submit(id1);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ status: 'SUBMITTED' });
    expect(await prisma.job.count({ where: { type: 'COMMISSIONING_REPORT', refId: id1, status: 'QUEUED' } })).toBe(1);
    const sub = await prisma.commissioning.findUniqueOrThrow({ where: { id: id1 } });
    expect((sub.checks as { warnings: number }).warnings).toBe(0);
    expect((await submit(id1)).body).toEqual({ status: 'SUBMITTED' }); // retry is safe

    // Same serial on a second booking: warning, not a block.
    const id2 = await fullDraft('CM-4');
    await runDueJobs();
    expect((await submit(id2)).status).toBe(200);
    await runDueJobs();

    const fy = financialYear(new Date());
    const [c1, c2] = await Promise.all([id1, id2].map((id) => prisma.commissioning.findUniqueOrThrow({ where: { id } })));
    expect(c1).toMatchObject({ status: 'COMPLETED', reportNumber: `BB/CM/${fy}/0001`, reportPdfPath: `commissioning/${await bid('CM-1')}/${id1}/report.pdf` });
    expect(c2!.reportNumber).toBe(`BB/CM/${fy}/0002`);
    expect(c1!.completedAt).toBeInstanceOf(Date);
    const dup = (c2!.checks as { items: { key: string; result: string }[] }).items.find((i) => i.key === 'serial_unique');
    expect(dup?.result).toBe('WARNING');
    expect(await prisma.auditLog.count({ where: { action: 'commissioning.duplicate_serial', entityId: id2 } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'commissioning.complete', entityId: id1 } })).toBe(1);

    const status = await request(app).get(`${BASE}/${id1}`).set(h());
    expect(status.body).toEqual({ id: id1, status: 'COMPLETED', reportNumber: `BB/CM/${fy}/0001`, failureReason: null, completedAt: c1!.completedAt!.toISOString() });

    const pdf = await request(app).get(`${BASE}/${id1}/report.pdf`).set(h()).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-disposition']).toContain('CM-1_commissioning_report.pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect(sha(pdf.body as Buffer)).toBe(c1!.reportSha256);
    // Another device may open it, because the lookup says ALREADY_COMMISSIONED.
    expect((await request(app).get(`${BASE}/${id1}/report.pdf`).set(h(DEV_B))).status).toBe(200);
  });

  it('last failed attempt -> FAILED REPORT_FAILED', async () => {
    const { failCommissioningReport } = await import('../src/services/commissioningReport.js');
    const id = await fullDraft('CM-5', 'OTHER-SERIAL');
    await submit(id).expect(200);
    await failCommissioningReport(id, 'boom');
    expect(await prisma.commissioning.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'FAILED', failureReason: 'REPORT_FAILED' });
  });
});

describe('staff panel + release', () => {
  it('shows the commissioning, serves photos, releases a stuck DRAFT', async () => {
    const panel = await request(app).get('/api/v1/commissionings/by-booking/CM-1').set('Cookie', staff.cookie);
    expect(panel.status).toBe(200);
    expect(panel.body.current).toMatchObject({ status: 'COMPLETED', hasReport: true, chargerSerial: 'JH7-SERIAL-1' });
    expect(panel.body.refundedAfterCommissioning).toBe(false);
    const p = panel.body.current.photos[0];
    const img = await request(app).get(`/api/v1/commissionings/${panel.body.current.id}/photos/${p.id}`).set('Cookie', staff.cookie);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/jpeg');
    expect((await request(app).get(`/api/v1/commissionings/by-booking/CM-1`)).status).toBe(401);
    const accountant = await userWithCookie('ACCOUNTANT');
    expect((await request(app).get(`/api/v1/commissionings/by-booking/CM-1`).set('Cookie', accountant.cookie)).status).toBe(403);

    // Refund after commissioning -> warning flag.
    await prisma.bookingStage.update({ where: { bookingId_stage: { bookingId: await bid('CM-1'), stage: 'INSTALLATION_KIT' } }, data: { status: 'KIT_PAYMENT_PENDING' } });
    expect((await request(app).get('/api/v1/commissionings/by-booking/CM-1').set('Cookie', staff.cookie)).body.refundedAfterCommissioning).toBe(true);

    // Release: DEV_A holds a DRAFT on CM-2; staff can still release it (DEV_B's lookup warns until then).
    await prisma.commissioning.updateMany({ where: { booking: { oemBookingId: 'CM-2' } }, data: { status: 'CANCELLED' } });
    const draft = (await start('CM-2')).body.id;
    expect((await request(app).get(`${BASE}/bookings/CM-2`).set(h(DEV_B))).body.readiness).toBe('IN_PROGRESS_ELSEWHERE');
    const rel = await request(app).post(`/api/v1/commissionings/${draft}/release`).set('Cookie', staff.cookie).send({ reason: 'Engineer left' });
    expect(rel.body).toEqual({ id: draft, status: 'CANCELLED' });
    expect(await prisma.auditLog.count({ where: { action: 'commissioning.release', entityId: draft, actorId: staff.id } })).toBe(1);
    expect((await start('CM-2', DEV_B)).status).toBe(201);
    expect((await request(app).post(`/api/v1/commissionings/${draft}/release`).set('Cookie', staff.cookie).send({})).status).toBe(409);
  });
});
