/** Report v2: new PATCH blocks, the features.reportV2 flag, the site location rule and the new report PDF. */
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { extractText, getDocumentProxy } from 'unpdf';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { registerAllJobHandlers } from '../src/services/jobHandlers.js';
import { runDueJobs } from '../src/services/jobs.js';
import { DEFAULT_COMMISSIONING_CONFIG } from '../src/services/settingsStore.js';
import { readStored } from '../src/services/storage.js';
import { resetDb, seedPricing, userWithCookie, EXAMPLE_SKU_ID, HONDA_OEM_ID, bid, createDealer } from './helpers.js';

const app = createApp();
registerAllJobHandlers();
const KEY = process.env.MOBILE_APP_KEY!;
const DEVICE: string = randomUUID();
const BASE = '/api/v1/mobile/commissioning';
const ENGINEER_MOBILE = '9876543210';
const CUSTOMER_PHONE = '9123456789';
const CUSTOMER_EMAIL = 'asha@example.com';
// 1x1 JPEG.
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

const h = () => ({ 'X-App-Key': KEY, 'X-Device-Id': DEVICE, 'X-App-Version': '1.1.08', 'X-Engineer-Name': 'Ravi Kumar', 'X-Engineer-Mobile': ENGINEER_MOBILE });
const start = (bookingId: string) => request(app).post(BASE).set(h()).send({ bookingId, clientId: randomUUID() });
const patch = (id: string, body: object) => request(app).patch(`${BASE}/${id}`).set(h()).send(body);
const submit = (id: string) => request(app).post(`${BASE}/${id}/submit`).set(h());
const photo = (id: string, type: string) =>
  request(app)
    .post(`${BASE}/${id}/photos`)
    .set(h())
    .field('type', type)
    .field('sha256', createHash('sha256').update(JPEG).digest('hex'))
    .field('capturedAt', '2026-12-04T10:00:00+05:30')
    .field('gpsLat', '18.47')
    .field('gpsLng', '73.84')
    .field('gpsAccuracyM', '8')
    .attach('file', JPEG, { filename: 'p.jpg', contentType: 'image/jpeg' });

const READINGS = {
  chargerId: 'CHG-001',
  serialSource: 'BARCODE',
  sku: 'JH07SBB-W-E',
  model: 'JOLTHOME7',
  phase: 'SINGLE',
  firmwareVersion: '1.4.2',
  voltageL1: 231.5,
  currentL1: 0.2,
  chargerState: 'Available',
  warrantyStartDate: '2026-12-04',
  neVoltage: 0.8,
  rfidCards: ['RF-1'],
};
const SITE = { lat: 18.559565, lng: 73.784245, accuracyM: 12, capturedAt: '2026-12-04T05:50:00.123456Z', address: 'Baner Road, Baner, Pune 411045', lowAccuracy: false };
const CUSTOMER = { name: 'Priya Deshpande', address: 'Flat 402, Sai Residency', city: 'Pune', state: 'Maharashtra', pincode: '411045', source: 'ENGINEER' };
const ENGINEER = { name: 'Ravi Kumar', mobile: ENGINEER_MOBILE, company: 'Install partner', employeeId: 'TP-1042' };
const MAPS_URL = 'https://www.google.com/maps/search/?api=1&query=18.559565,73.784245';

/** A DRAFT with readings and the four 7 kW photos. */
const fullDraft = async (bookingId: string, serial: string, extra: object = {}) => {
  const id = (await start(bookingId).expect(201)).body.id as string;
  await patch(id, { ...READINGS, chargerSerial: serial, ...extra }).expect(200);
  for (const t of ['EARTHING_PIT', 'SERIAL_PLATE', 'CHARGER_FRONT', 'INPUT_TERMINAL']) await photo(id, t).expect(201);
  return id;
};
const setReportV2 = (on: boolean) =>
  prisma.setting.upsert({
    where: { key: 'commissioning_config' },
    create: { key: 'commissioning_config', value: { ...DEFAULT_COMMISSIONING_CONFIG, features: { reportV2: on } } },
    update: { value: { ...DEFAULT_COMMISSIONING_CONFIG, features: { reportV2: on } } },
  });
/** The finished report: its bytes, page count and text (whitespace collapsed). */
const reportOf = async (id: string) => {
  const c = await prisma.commissioning.findUniqueOrThrow({ where: { id } });
  expect(c.status).toBe('COMPLETED');
  const bytes = await readStored(c.reportPdfPath!);
  const { totalPages, text } = await extractText(await getDocumentProxy(new Uint8Array(bytes)), { mergePages: true });
  return { c, bytes, pages: totalPages, text: text.replace(/\s+/g, ' ') };
};

let staff = { id: '', cookie: '' };
beforeAll(async () => {
  await resetDb();
  await seedPricing();
  staff = await userWithCookie('OPERATIONS');
  const dealerId = (await createDealer({ name: 'Report Honda', emails: ['a@report.example'] }, 'RV-1')).id;
  const paidAt = new Date('2026-11-20T10:00:00Z');
  const stages = () => ({ create: [
    { stage: 'SURVEY' as const, status: 'INITIATE_SURVEY' as const, amountPaise: 177000n, paidAt },
    { stage: 'INSTALLATION_KIT' as const, status: 'INITIATE_INSTALLATION' as const, amountPaise: 5723000n, paidAt },
  ] });
  // RV-1: no customer name or address on the booking (only a phone and an email, which must never reach the report).
  await prisma.booking.create({ data: { chargerSkuId: EXAMPLE_SKU_ID, oemId: HONDA_OEM_ID, oemBookingId: 'RV-1', dealerId, carModel: 'Honda Elevate EV', phone: CUSTOMER_PHONE, email: CUSTOMER_EMAIL, stages: stages() } });
  // RV-2: the booking has its own customer details.
  await prisma.booking.create({
    data: { chargerSkuId: EXAMPLE_SKU_ID, oemId: HONDA_OEM_ID, oemBookingId: 'RV-2', dealerId, customerName: 'Asha Rao', phone: CUSTOMER_PHONE, email: CUSTOMER_EMAIL, address: '12, MG Road', city: 'Bengaluru', state: 'Karnataka', pincode: '560001', stages: stages() },
  });
  for (const b of ['RV-3', 'RV-4']) await prisma.booking.create({ data: { chargerSkuId: EXAMPLE_SKU_ID, oemId: HONDA_OEM_ID, oemBookingId: b, dealerId, stages: stages() } });
});

describe('PATCH: report v2 blocks', () => {
  it('stores all four blocks and the staff view reads them back', async () => {
    const id = (await start('RV-1').expect(201)).body.id as string;
    const before = await prisma.commissioning.findUniqueOrThrow({ where: { id } });
    const earlier = new Date(before.startedAt!.getTime() - 3600_000);
    await patch(id, { customerEntered: CUSTOMER, siteLocation: SITE, engineer: ENGINEER, startedAt: earlier.toISOString() }).expect(200);

    const row = await prisma.commissioning.findUniqueOrThrow({ where: { id } });
    expect(row.customerEntered).toEqual(CUSTOMER);
    expect({ lat: Number(row.siteLat), lng: Number(row.siteLng), acc: Number(row.siteAccuracyM), low: row.siteLowAccuracy, address: row.siteAddress }).toEqual({ lat: SITE.lat, lng: SITE.lng, acc: 12, low: false, address: SITE.address });
    expect(row.siteCapturedAt!.toISOString()).toBe('2026-12-04T05:50:00.123Z');
    expect(row).toMatchObject({ engineerName: 'Ravi Kumar', engineerMobile: ENGINEER_MOBILE, engineerCompany: 'Install partner', engineerEmployeeId: 'TP-1042' });
    // The app's start time is used because it is earlier than the server's and not in the future.
    expect(row.startedAt!.toISOString()).toBe(earlier.toISOString());

    const view = await request(app).get('/api/v1/commissionings/by-booking/RV-1').set('Cookie', staff.cookie);
    expect(view.status).toBe(200);
    expect(view.body.current).toMatchObject({
      id,
      engineerCompany: 'Install partner',
      engineerEmployeeId: 'TP-1042',
      customerEntered: { name: 'Priya Deshpande', address: 'Flat 402, Sai Residency', city: 'Pune', state: 'Maharashtra', pincode: '411045' },
      siteLocation: { lat: SITE.lat, lng: SITE.lng, accuracyM: 12, lowAccuracy: false, address: SITE.address, mapsUrl: MAPS_URL },
    });

    // A later or future start time, and an engineer block with another mobile, change nothing (and do not fail).
    await patch(id, { startedAt: new Date(Date.now() + 3600_000).toISOString(), engineer: { ...ENGINEER, mobile: '9000000001', company: 'Someone else' } }).expect(200);
    const after = await prisma.commissioning.findUniqueOrThrow({ where: { id } });
    expect(after.startedAt!.toISOString()).toBe(earlier.toISOString());
    expect(after).toMatchObject({ engineerMobile: ENGINEER_MOBILE, engineerCompany: 'Install partner' });
    // null clears a block.
    await patch(id, { siteLocation: null }).expect(200);
    expect((await prisma.commissioning.findUniqueOrThrow({ where: { id } })).siteLat).toBeNull();
    await prisma.commissioning.update({ where: { id }, data: { status: 'CANCELLED' } });
  });

  it('stays strict: an unknown key inside a block is 400, and so is a customer phone or email', async () => {
    const id = (await start('RV-2').expect(201)).body.id as string;
    expect((await patch(id, { siteLocation: { ...SITE, heading: 90 } })).status).toBe(400);
    expect((await patch(id, { customerEntered: { ...CUSTOMER, phone: CUSTOMER_PHONE } })).status).toBe(400);
    expect((await patch(id, { customerEntered: { ...CUSTOMER, email: CUSTOMER_EMAIL } })).status).toBe(400);
    expect((await patch(id, { customerEntered: { ...CUSTOMER, pincode: '011045' } })).status).toBe(400);
    expect((await patch(id, { siteLocation: { ...SITE, lat: 91 } })).status).toBe(400);
  });

  it("customerEntered never changes the booking's own customer", async () => {
    const id = (await start('RV-2')).body.id as string;
    await patch(id, { customerEntered: CUSTOMER }).expect(200);
    const b = await prisma.booking.findUniqueOrThrow({ where: { id: await bid('RV-2') } });
    expect(b).toMatchObject({ customerName: 'Asha Rao', address: '12, MG Road', city: 'Bengaluru', state: 'Karnataka', pincode: '560001', phone: CUSTOMER_PHONE, email: CUSTOMER_EMAIL });
    await prisma.commissioning.update({ where: { id }, data: { status: 'CANCELLED' } });
  });
});

describe('GET /config', () => {
  it('has features.reportV2: false by default, true once it is turned on', async () => {
    const off = await request(app).get(`${BASE}/config`).set(h());
    expect(off.body.features).toEqual({ reportV2: false });
    await setReportV2(true);
    expect((await request(app).get(`${BASE}/config`).set(h())).body.features).toEqual({ reportV2: true });
    await setReportV2(false);
  });
});

describe('report PDF', () => {
  it('old commissioning without the new fields still renders', async () => {
    const id = await fullDraft('RV-3', 'OLD-SERIAL-1');
    await submit(id).expect(200);
    await runDueJobs();
    const { c, bytes, text } = await reportOf(id);
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect((c.checks as { items: { key: string }[] }).items.some((i) => i.key === 'site_location')).toBe(false);
    expect(text).toContain('Charger Commissioning Report');
    expect(text).toContain('Site location was not captured.');
    expect(text).toContain('Page 1 of');
    expect(text).not.toContain('ENTERED BY ENGINEER');
    expect(bytes.includes(Buffer.from('google.com/maps'))).toBe(false);
  });

  it('with reportV2 on, submit without a site location is 422 INCOMPLETE (siteLocation)', async () => {
    await setReportV2(true);
    const id = await fullDraft('RV-4', 'V2-SERIAL-4');
    const r = await submit(id);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('INCOMPLETE');
    expect(r.body.error.details.missing).toContain('siteLocation');
    // A location with poor accuracy can be submitted; the check is a warning.
    await patch(id, { siteLocation: { ...SITE, accuracyM: 84, lowAccuracy: true } }).expect(200);
    await submit(id).expect(200);
    const row = await prisma.commissioning.findUniqueOrThrow({ where: { id } });
    expect((row.checks as { items: { key: string; result: string }[] }).items.find((i) => i.key === 'site_location')).toMatchObject({ result: 'WARNING' });
    await runDueJobs();
    expect((await reportOf(id)).text).toContain('LOW ACCURACY');
  });

  it('full commissioning: Maps link, 2+ pages, engineer-entered customer, no customer phone or email', async () => {
    await setReportV2(true);
    const id = await fullDraft('RV-1', 'V2-SERIAL-1', { customerEntered: CUSTOMER, siteLocation: SITE, engineer: ENGINEER });
    await submit(id).expect(200);
    await runDueJobs();
    const { c, bytes, pages, text } = await reportOf(id);
    expect((c.checks as { items: { key: string; result: string }[] }).items.find((i) => i.key === 'site_location')).toMatchObject({ result: 'PASS' });
    expect(pages).toBeGreaterThanOrEqual(2);
    // The Maps link is a real link annotation.
    expect(bytes.includes(Buffer.from(MAPS_URL))).toBe(true);
    for (const s of ['Charger Commissioning Report', c.reportNumber!, 'RV-1', 'Priya Deshpande', 'Flat 402, Sai Residency, Pune, Maharashtra 411045', 'ENTERED BY ENGINEER', '18.559565, 73.784245', '±12 m', 'Open in Google Maps', 'Scan for Maps', 'Install partner', 'TP-1042', '+91 98765 43210', `Page 1 of ${pages}`, 'Generated by Jolt Install Partner']) {
      expect(text).toContain(s);
    }
    expect(text).not.toContain(CUSTOMER_PHONE);
    expect(text).not.toContain(CUSTOMER_EMAIL);
    expect(bytes.includes(Buffer.from(CUSTOMER_PHONE))).toBe(false);
    expect(bytes.includes(Buffer.from(CUSTOMER_EMAIL))).toBe(false);
    // Step 7b: the finished report starts the warranty (date from the app's warranty start date).
    const w = await prisma.warranty.findUniqueOrThrow({ where: { bookingId: c.bookingId } });
    expect(w).toMatchObject({ source: 'COMMISSIONING', commissioningId: id, serialNumber: 'V2-SERIAL-1', chargerId: 'CHG-001' });
    expect(w.startDate.toISOString().slice(0, 10)).toBe('2026-12-04');
    await setReportV2(false);
  });

  it("the booking's own customer wins over what the engineer typed", async () => {
    const id = await fullDraft('RV-2', 'V2-SERIAL-2', { customerEntered: CUSTOMER });
    await submit(id).expect(200);
    await runDueJobs();
    const { text } = await reportOf(id);
    expect(text).toContain('Asha Rao');
    expect(text).toContain('12, MG Road, Bengaluru, Karnataka 560001');
    expect(text).not.toContain('Priya Deshpande');
    expect(text).not.toContain('ENTERED BY ENGINEER');
  });
});
