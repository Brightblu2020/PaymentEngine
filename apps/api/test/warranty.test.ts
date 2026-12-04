/** Step 7b: warranty dates and status (IST), the expiring-soon setting, sync from commissioning, manual entry, scope, exports. */
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { addDays, isoDay, istDay, parseDay, warrantyEndDate, warrantyState } from '../src/services/warranty.js';
import { syncAllWarranties, syncWarranty } from '../src/services/warrantySync.js';
import { resetDb, seedPricing, userWithCookie, EXAMPLE_SKU_ID, HONDA_OEM_ID, bid, createDealer } from './helpers.js';

const app = createApp();
const U: Record<string, { id: string; cookie: string }> = {};
const cookieFor = (id: string, role: string) => `bb_session=${jwt.sign({ role }, process.env.JWT_SECRET!, { subject: id, expiresIn: 600 })}`;
const get = (path: string, who: string) => request(app).get(`/api/v1${path}`).set('Cookie', U[who]!.cookie);
const today = istDay();
let dealerA = '';
let dealerB = '';
const BOOKED = new Date('2026-01-10T06:00:00Z');

const booking = (oemBookingId: string, dealerId: string, extra: Record<string, unknown> = {}) =>
  prisma.booking.create({ data: { chargerSkuId: EXAMPLE_SKU_ID, oemId: HONDA_OEM_ID, oemBookingId, dealerId, createdAt: BOOKED, customerName: 'Asha Rao', city: 'Pune', ...extra } });
/** A warranty whose last day is `endOffset` days from today (IST). */
const warrantyEnding = async (oemBookingId: string, endOffset: number, dealerId = dealerA) => {
  const b = await booking(oemBookingId, dealerId);
  const end = addDays(today, endOffset);
  const start = addDays(end, -364);
  return prisma.warranty.create({ data: { bookingId: b.id, oemId: HONDA_OEM_ID, dealerId, chargerSkuId: EXAMPLE_SKU_ID, source: 'MANUAL', commissionedOn: start, startDate: start, endDate: end, warrantyPeriodDays: 365 } });
};
const completed = (bookingId: string, day: string, serial = 'JL-SERIAL-1', chargerId: string | null = 'BBJH7-00001') =>
  prisma.commissioning.create({
    data: { clientId: randomUUID(), bookingId, engineerName: 'Ravi', engineerMobile: '9876543210', deviceId: randomUUID(), appVersion: '1.1.08', status: 'COMPLETED', completedAt: new Date(), warrantyStartDate: parseDay(day), chargerSerial: serial, chargerId },
  });

/** Tata Power partner tables and booking columns: snapshot before, compared after (this feature never writes them). */
let tataIds: string[] = [];
const tataSnapshot = async () => ({
  bookings: await prisma.$queryRaw`SELECT id, case_id, expected_delivery_date, status, cancelled_at, cancel_reason, site_readiness_status, site_readiness_at, site_readiness_comments, api_client_id, source, updated_at, version FROM bookings WHERE id = ANY(${tataIds}::uuid[]) ORDER BY id`,
  counts: await prisma.$queryRaw`SELECT (SELECT count(*) FROM api_clients)::int AS clients, (SELECT count(*) FROM api_keys)::int AS keys, (SELECT count(*) FROM idempotency_keys)::int AS idem, (SELECT count(*) FROM outbound_webhooks)::int AS hooks`,
});
let tataBefore: Awaited<ReturnType<typeof tataSnapshot>>;

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  for (const r of ['ADMIN', 'MANAGER', 'OPERATIONS', 'ACCOUNTANT'] as const) U[r] = await userWithCookie(r);
  dealerA = (await createDealer({ name: 'Warranty Motors A', emails: ['a@w.example'] }, 'WA-1')).id;
  dealerB = (await createDealer({ name: 'Warranty Motors B', emails: ['b@w.example'] }, 'WB-1')).id;
  const du = await prisma.user.create({ data: { email: 'dealer.w@test.local', name: 'Dealer A', role: 'DEALER_USER', orgType: 'DEALER', oemId: HONDA_OEM_ID, dealerId: dealerA } });
  U.DEALER = { id: du.id, cookie: cookieFor(du.id, 'DEALER_USER') };
  // A Tata Power style booking (case ID, site readiness): it must come out untouched.
  await booking('TP-W-1', dealerA, { caseId: 'TP-CASE-W1', expectedDeliveryDate: new Date('2026-12-20T00:00:00Z'), siteReadinessStatus: 'OK', siteReadinessAt: new Date('2026-12-01T10:00:00Z') });
  await completed(await bid('TP-W-1'), '2026-12-02', 'TP-SERIAL-1');
  tataIds = (await prisma.booking.findMany({ select: { id: true } })).map((b) => b.id);
  tataBefore = await tataSnapshot();
});

afterAll(async () => {
  // Re-read the same rows: nothing in this file may have written to them (the warranty for TP-W-1 lives in its own table).
  const after = await tataSnapshot();
  expect(after).toEqual(tataBefore);
});

describe('end date (inclusive: start + days - 1)', () => {
  it.each([
    ['2025-01-01', 1095, '2027-12-31'],
    ['2027-01-01', 1095, '2029-12-30'], // 2028 is a leap year: 1096 days to 31 Dec 2029
    ['2027-01-01', 365, '2027-12-31'],
    ['2028-01-01', 365, '2028-12-30'],
    ['2028-01-01', 366, '2028-12-31'],
    ['2027-03-01', 365, '2028-02-28'],
    ['2028-02-29', 365, '2029-02-27'],
    ['2027-06-15', 1, '2027-06-15'],
  ])('%s + %i days -> %s', (start, days, end) => {
    expect(isoDay(warrantyEndDate(parseDay(start), days))).toBe(end);
  });
  it('refuses a period below one day', () => {
    expect(() => warrantyEndDate(parseDay('2027-01-01'), 0)).toThrow();
  });
});

describe('status and days left (IST day)', () => {
  const w = { startDate: parseDay('2027-01-01'), endDate: parseDay('2029-12-30'), warrantyPeriodDays: 1095 };
  it('is worked out on the Asia/Kolkata day', () => {
    // 23:59 IST on the last day is still inside the warranty; 00:00 IST the next day is expired.
    expect(warrantyState(w, istDay(new Date('2029-12-30T18:29:59Z')), 30)).toMatchObject({ status: 'EXPIRING_SOON', daysLeft: 1 });
    expect(warrantyState(w, istDay(new Date('2029-12-30T18:30:00Z')), 30)).toMatchObject({ status: 'EXPIRED', daysLeft: 0, expiredDaysAgo: 1 });
    expect(warrantyState(w, parseDay('2030-01-09'), 30)).toMatchObject({ status: 'EXPIRED', expiredDaysAgo: 10 });
  });
  it('EXPIRING_SOON at the threshold, ACTIVE one day before it', () => {
    expect(warrantyState(w, parseDay('2029-12-01'), 30)).toMatchObject({ status: 'EXPIRING_SOON', daysLeft: 30 });
    expect(warrantyState(w, parseDay('2029-11-30'), 30)).toMatchObject({ status: 'ACTIVE', daysLeft: 31 });
    expect(warrantyState(w, parseDay('2027-01-01'), 30)).toMatchObject({ status: 'ACTIVE', daysLeft: 1095, used: 0 });
    expect(warrantyState(null, parseDay('2027-01-01'), 30)).toMatchObject({ status: 'NOT_STARTED', daysLeft: null });
  });
});

describe('Warranty Tracker list and the expiring-soon setting', () => {
  beforeAll(async () => {
    await warrantyEnding('W-ACTIVE', 200);
    await warrantyEnding('W-20', 19); // 20 days left
    await warrantyEnding('W-EXPIRED', -5);
    await booking('W-NOT-STARTED', dealerA);
    await booking('W-CANCELLED', dealerA, { status: 'CANCELLED', cancelledAt: new Date() });
  });

  it('KPI counts, fewest days left first, not started last, cancelled bookings left out', async () => {
    const r = await get('/warranties?pageSize=200', 'MANAGER');
    expect(r.status).toBe(200);
    const ids = r.body.items.map((i: { oemBookingId: string }) => i.oemBookingId);
    expect(ids).not.toContain('W-CANCELLED');
    expect(ids.indexOf('W-EXPIRED')).toBeLessThan(ids.indexOf('W-20'));
    expect(ids.indexOf('W-20')).toBeLessThan(ids.indexOf('W-ACTIVE'));
    expect(ids.indexOf('W-ACTIVE')).toBeLessThan(ids.indexOf('W-NOT-STARTED'));
    expect(r.body.items.find((i: { oemBookingId: string }) => i.oemBookingId === 'W-20')).toMatchObject({ status: 'EXPIRING_SOON', daysLeft: 20 });
    expect(r.body.items.find((i: { oemBookingId: string }) => i.oemBookingId === 'W-EXPIRED')).toMatchObject({ status: 'EXPIRED', expiredDaysAgo: 5 });
    expect(r.body.kpis).toMatchObject({ EXPIRING_SOON: 1, EXPIRED: 1 });
    const soon = await get('/warranties?status=EXPIRING_SOON', 'MANAGER');
    expect(soon.body.items.map((i: { oemBookingId: string }) => i.oemBookingId)).toEqual(['W-20']);
    expect((await get('/warranties?expiringWithin=20', 'MANAGER')).body.items.map((i: { oemBookingId: string }) => i.oemBookingId)).toEqual(['W-20']);
    expect((await get('/warranties?expiringWithin=19', 'MANAGER')).body.items).toEqual([]);
  });

  it('the threshold is an Admin setting (settings history + audit) and changes the status at once', async () => {
    expect((await request(app).put('/api/v1/warranties/settings').set('Cookie', U.MANAGER!.cookie).send({ expiringSoonDays: 10 })).status).toBe(403);
    expect((await request(app).put('/api/v1/warranties/settings').set('Cookie', U.ADMIN!.cookie).send({ expiringSoonDays: 0 })).status).toBe(400);
    const r = await request(app).put('/api/v1/warranties/settings').set('Cookie', U.ADMIN!.cookie).send({ expiringSoonDays: 10 });
    expect(r.status).toBe(200);
    expect(await prisma.settingsHistory.count({ where: { key: 'warranty_expiring_soon_days' } })).toBe(1);
    const w20 = (await get('/warranties?q=W-20', 'MANAGER')).body;
    expect(w20.expiringSoonDays).toBe(10);
    expect(w20.items[0]).toMatchObject({ status: 'ACTIVE', daysLeft: 20 });
    await request(app).put('/api/v1/warranties/settings').set('Cookie', U.ADMIN!.cookie).send({ expiringSoonDays: 30 }).expect(200);
  });

  it('customer name and city are hidden without customer_pii.view', async () => {
    // The Accountant holds warranty.view but not customer_pii.view.
    const r = await get('/warranties?q=W-ACTIVE', 'ACCOUNTANT');
    expect(r.status).toBe(200);
    expect(r.body.items[0]).toMatchObject({ customerName: '••• hidden •••', city: '••• hidden •••' });
    expect((await get('/warranties?q=W-ACTIVE', 'MANAGER')).body.items[0]).toMatchObject({ customerName: 'Asha Rao', city: 'Pune' });
  });

  it('exports CSV with the warranty permission only, and audits it', async () => {
    expect((await get('/warranties/export.csv', 'OPERATIONS')).status).toBe(403);
    const csv = await get('/warranties/export.csv?status=EXPIRED', 'ACCOUNTANT');
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('Warranty end');
    expect(csv.text).toContain('W-EXPIRED');
    expect(csv.text).not.toContain('W-ACTIVE');
    // The audit row is written right after the file is streamed.
    await vi.waitFor(async () => expect(await prisma.auditLog.count({ where: { action: 'WARRANTY_EXPORTED' } })).toBe(1));
    const pdf = await get('/warranties/export.pdf', 'MANAGER');
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    // Reports → Warranty register.
    const rep = await get('/reports/warranty', 'ACCOUNTANT');
    expect(rep.status).toBe(200);
    expect(rep.body.title).toBe('Warranty register');
  });
});

describe('sync from the commissioning app', () => {
  it('creates the warranty from the COMPLETED commissioning; later SKU edits do not change it', async () => {
    const b = await booking('W-SYNC', dealerA);
    await completed(b.id, '2026-11-15', 'jl-77 ', ' BBJH7-77 ');
    const r = await syncAllWarranties();
    expect(r.created).toBeGreaterThanOrEqual(1);
    const w = await prisma.warranty.findUniqueOrThrow({ where: { bookingId: b.id } });
    expect(w).toMatchObject({ source: 'COMMISSIONING', serialNumber: 'jl-77', chargerId: 'BBJH7-77', warrantyPeriodDays: 365 });
    expect([isoDay(w.commissionedOn), isoDay(w.startDate), isoDay(w.endDate)]).toEqual(['2026-11-15', '2026-11-15', '2027-11-14']);
    expect(await prisma.auditLog.count({ where: { action: 'warranty.create', entityId: w.id } })).toBe(1);

    await prisma.chargerSku.update({ where: { id: EXAMPLE_SKU_ID }, data: { warrantyPeriodDays: 730 } });
    expect(await syncWarranty(b.id)).toBe('unchanged');
    const again = await prisma.warranty.findUniqueOrThrow({ where: { bookingId: b.id } });
    expect(again.warrantyPeriodDays).toBe(365);
    expect(isoDay(again.endDate)).toBe('2027-11-14');
    const detail = await get(`/warranties/W-SYNC`, 'MANAGER');
    expect(detail.body.sku.currentWarrantyDays).toBe(730);
    expect(detail.body.warranty).toMatchObject({ warrantyDays: 365, source: 'COMMISSIONING' });
    expect(detail.body.manualAllowed).toBe(false);
    await prisma.chargerSku.update({ where: { id: EXAMPLE_SKU_ID }, data: { warrantyPeriodDays: 365 } });
    // A second run changes nothing and writes no audit.
    const before = await prisma.auditLog.count({ where: { entityType: 'warranty' } });
    await syncAllWarranties();
    expect(await prisma.auditLog.count({ where: { entityType: 'warranty' } })).toBe(before);
  });
});

describe('manual entry', () => {
  it('validates the date, needs warranty.edit, and is audited', async () => {
    await booking('W-MANUAL', dealerA);
    const put = (who: string, body: object) => request(app).put('/api/v1/warranties/W-MANUAL/manual').set('Cookie', U[who]!.cookie).send(body);
    expect((await put('ACCOUNTANT', { commissionedOn: '2026-06-01' })).status).toBe(403);
    expect((await put('OPERATIONS', { commissionedOn: isoDay(addDays(today, 1)) })).body.error.code).toBe('DATE_IN_FUTURE');
    expect((await put('OPERATIONS', { commissionedOn: '2026-01-09' })).body.error.code).toBe('DATE_BEFORE_BOOKING');
    expect((await put('OPERATIONS', { commissionedOn: '2026-02-30' })).status).toBe(400);
    expect((await put('OPERATIONS', { commissionedOn: '2026-06-01', extra: 1 })).status).toBe(400);

    expect((await put('OPERATIONS', { commissionedOn: '2026-06-01', chargerId: 'bad id!' })).status).toBe(400);
    const ok = await put('OPERATIONS', { commissionedOn: '2026-06-01', serialNumber: 'man-1', chargerId: 'BBJH7-MAN-1' });
    expect(ok.status).toBe(200);
    expect(ok.body.warranty).toMatchObject({ source: 'MANUAL', commissionedOn: '2026-06-01', startDate: '2026-06-01', endDate: '2027-05-31', serialNumber: 'MAN-1', chargerId: 'BBJH7-MAN-1', warrantyDays: 365 });
    // Correcting it keeps the period snapshot and logs before/after.
    const fix = await put('MANAGER', { commissionedOn: '2026-06-03', serialNumber: null });
    expect(fix.body.warranty).toMatchObject({ commissionedOn: '2026-06-03', endDate: '2027-06-02', serialNumber: null });
    const logs = await prisma.auditLog.findMany({ where: { action: 'warranty.manual_set' }, orderBy: { createdAt: 'asc' } });
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({ actorId: U.OPERATIONS!.id });
    expect(logs[1]!.before).toMatchObject({ commissionedOn: '2026-06-01' });
    expect(logs[1]!.after).toMatchObject({ commissionedOn: '2026-06-03', source: 'MANUAL' });
    expect(fix.body.timeline.some((t: { kind: string }) => t.kind === 'warranty.manual_set')).toBe(true);
  });

  it('a commissioning value later replaces the manual one (audited), and then the manual entry is refused', async () => {
    const id = await bid('W-MANUAL');
    await completed(id, '2026-06-05', 'APP-SERIAL-9', 'BBJH7-APP-9');
    expect(await syncWarranty(id)).toBe('replacedManual');
    const w = await prisma.warranty.findUniqueOrThrow({ where: { bookingId: id } });
    expect(w).toMatchObject({ source: 'COMMISSIONING', serialNumber: 'APP-SERIAL-9', chargerId: 'BBJH7-APP-9', warrantyPeriodDays: 365 });
    expect(isoDay(w.startDate)).toBe('2026-06-05');
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'warranty.replace_manual', entityId: w.id } });
    expect(log.before).toMatchObject({ source: 'MANUAL', commissionedOn: '2026-06-03' });
    expect(log.after).toMatchObject({ source: 'COMMISSIONING', commissionedOn: '2026-06-05' });
    const again = await request(app).put('/api/v1/warranties/W-MANUAL/manual').set('Cookie', U.OPERATIONS!.cookie).send({ commissionedOn: '2026-06-01' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('WARRANTY_FROM_COMMISSIONING');
  });
});

describe('dealer scope', () => {
  it('a dealer user sees only its own dealer, through the dealer portal only', async () => {
    await warrantyEnding('W-DEALER-B', 100, dealerB);
    const mine = await get('/dealer/warranties?pageSize=200', 'DEALER');
    expect(mine.status).toBe(200);
    const ids = mine.body.items.map((i: { oemBookingId: string; dealer: { id: string } }) => i.oemBookingId);
    expect(ids).toContain('W-ACTIVE');
    expect(ids).not.toContain('W-DEALER-B');
    expect(mine.body.items.every((i: { dealer: { id: string } }) => i.dealer.id === dealerA)).toBe(true);
    // Filters cannot widen it.
    expect((await get(`/dealer/warranties?dealerId=${dealerB}`, 'DEALER')).body.items.some((i: { oemBookingId: string }) => i.oemBookingId === 'W-DEALER-B')).toBe(false);
    expect((await get('/dealer/warranties/W-DEALER-B', 'DEALER')).status).toBe(404);
    const own = await get('/dealer/warranties/W-ACTIVE', 'DEALER');
    expect(own.status).toBe(200);
    expect(own.body.timeline.every((t: { by: string | null }) => t.by === null)).toBe(true);
    expect((await get('/warranties', 'DEALER')).body.error.code).toBe('DEALER_PORTAL_ONLY');
    expect((await request(app).put('/api/v1/warranties/W-ACTIVE/manual').set('Cookie', U.DEALER!.cookie).send({ commissionedOn: '2026-06-01' })).status).toBe(403);
  });
});

describe('commissioned charger ID', () => {
  it('fills the charger ID into a warranty made before it was kept (audited update), once', async () => {
    const b = await booking('W-BACKFILL', dealerA);
    const c = await completed(b.id, '2026-10-01', 'SN-BF', 'BBJH7-BF-1');
    // A row as it was saved before charger IDs were stored.
    const start = parseDay('2026-10-01');
    const w = await prisma.warranty.create({ data: { bookingId: b.id, oemId: HONDA_OEM_ID, dealerId: dealerA, chargerSkuId: EXAMPLE_SKU_ID, source: 'COMMISSIONING', commissioningId: c.id, serialNumber: 'SN-BF', commissionedOn: start, startDate: start, endDate: warrantyEndDate(start, 365), warrantyPeriodDays: 365 } });
    const r = await syncAllWarranties();
    expect(r.updated).toBeGreaterThanOrEqual(1);
    expect((await prisma.warranty.findUniqueOrThrow({ where: { id: w.id } })).chargerId).toBe('BBJH7-BF-1');
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'warranty.update', entityId: w.id } });
    expect(log.before).toMatchObject({ chargerId: null });
    expect(log.after).toMatchObject({ chargerId: 'BBJH7-BF-1' });
    await syncAllWarranties();
    expect(await prisma.auditLog.count({ where: { action: 'warranty.update', entityId: w.id } })).toBe(1);
  });

  it('is found by the tracker search and the global search, and shows on Booking Detail', async () => {
    const list = await get('/warranties?q=bbjh7-bf', 'MANAGER');
    expect(list.body.items.map((i: { oemBookingId: string; chargerId: string }) => [i.oemBookingId, i.chargerId])).toEqual([['W-BACKFILL', 'BBJH7-BF-1']]);
    const search = await get('/search?q=BBJH7-BF-1', 'OPERATIONS');
    expect(search.status).toBe(200);
    const bookings = search.body.groups.find((g: { key: string }) => g.key === 'bookings');
    expect(bookings.items.map((i: { title: string }) => i.title)).toEqual(['W-BACKFILL']);
    const detail = await get('/bookings/W-BACKFILL', 'OPERATIONS');
    expect(detail.status).toBe(200);
    expect(detail.body.warranty).toMatchObject({ chargerId: 'BBJH7-BF-1', serialNumber: 'SN-BF', startDate: '2026-10-01', endDate: '2027-09-30', warrantyDays: 365, source: 'COMMISSIONING' });
    // Not commissioned yet: the block says so.
    expect((await get('/bookings/W-NOT-STARTED', 'OPERATIONS')).body.warranty).toMatchObject({ status: 'NOT_STARTED', chargerId: null });
    // A dealer sees the same block on its own booking.
    expect((await get('/dealer/bookings/W-ACTIVE', 'DEALER')).body.warranty).toMatchObject({ status: 'ACTIVE' });
  });

  it('the same charger ID on two bookings is a warning on both, never a block', async () => {
    const b = await booking('W-DUP', dealerB);
    await completed(b.id, '2026-10-02', 'SN-DUP', 'bbjh7-bf-1');
    expect(await syncWarranty(b.id)).toBe('created');
    const d = await get('/warranties/W-DUP', 'MANAGER');
    expect(d.body.duplicateCharger).toEqual({ bookings: [{ oemBookingId: 'W-BACKFILL', publicId: expect.any(String) }], hidden: 0 });
    expect((await get('/bookings/W-BACKFILL', 'OPERATIONS')).body.warranty.duplicateCharger.bookings.map((x: { oemBookingId: string }) => x.oemBookingId)).toEqual(['W-DUP']);
    // The dealer of W-BACKFILL may not see W-DUP (another dealer): it is only counted.
    expect((await get('/dealer/warranties/W-BACKFILL', 'DEALER')).body.duplicateCharger).toEqual({ bookings: [], hidden: 1 });
  });
});
