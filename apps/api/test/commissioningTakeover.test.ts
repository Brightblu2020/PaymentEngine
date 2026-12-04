/** "Start fresh": another engineer's start supersedes a half-done DRAFT; a SUBMITTED one still blocks. */
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { resetDb, seedPricing, EXAMPLE_SKU_ID, HONDA_OEM_ID, createDealer } from './helpers.js';

const app = createApp();
const KEY = process.env.MOBILE_APP_KEY!;
const BASE = '/api/v1/mobile/commissioning';
const DEV_A: string = randomUUID();
const DEV_B: string = randomUUID();
const RAVI = { name: 'Ravi Kumar', mobile: '9876543210' };
const SUNIL = { name: 'Sunil More', mobile: '9123456780' };
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

const h = (device: string, eng = RAVI) => ({ 'X-App-Key': KEY, 'X-Device-Id': device, 'X-App-Version': '1.0.0', 'X-Engineer-Name': eng.name, 'X-Engineer-Mobile': eng.mobile });
const start = (bookingId: string, device: string, eng = RAVI, clientId: string = randomUUID()) => request(app).post(BASE).set(h(device, eng)).send({ bookingId, clientId });
const supersedeLogs = (entityId: string) => prisma.auditLog.findMany({ where: { action: 'commissioning.supersede', entityId } });

let dealerId = '';
const readyBooking = async (oemBookingId: string) => {
  const paidAt = new Date('2026-11-20T10:00:00Z');
  await prisma.booking.create({
    data: {
      chargerSkuId: EXAMPLE_SKU_ID, oemId: HONDA_OEM_ID, oemBookingId, dealerId,
      stages: { create: [
        { stage: 'SURVEY', status: 'INITIATE_SURVEY', amountPaise: 177000n, paidAt },
        { stage: 'INSTALLATION_KIT', status: 'INITIATE_INSTALLATION', amountPaise: 5723000n, paidAt },
      ] },
    },
  });
};

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  dealerId = (await createDealer({ name: 'Takeover Honda', emails: ['a@takeover.example'] }, 'TO-1')).id;
  for (const b of ['TO-1', 'TO-2', 'TO-3', 'TO-4', 'TO-5', 'TO-6', 'TO-7']) await readyBooking(b);
});

describe('start supersedes a half-done DRAFT', () => {
  it('device B starts while device A has a DRAFT -> 201 new id, A CANCELLED/SUPERSEDED, one audit entry', async () => {
    const a = (await start('TO-1', DEV_A).expect(201)).body.id as string;
    const b = await start('TO-1', DEV_B, SUNIL);
    expect(b.status).toBe(201);
    expect(b.body).toEqual({ id: expect.any(String), status: 'DRAFT' });
    expect(b.body.id).not.toBe(a);
    expect(await prisma.commissioning.findUniqueOrThrow({ where: { id: a } })).toMatchObject({ status: 'CANCELLED', failureReason: 'SUPERSEDED' });
    const logs = await supersedeLogs(a);
    expect(logs).toHaveLength(1);
    expect(logs[0]!.before).toEqual({ status: 'DRAFT', deviceId: DEV_A, engineerName: RAVI.name, engineerMobile: RAVI.mobile });
    expect(logs[0]!.after).toMatchObject({ status: 'CANCELLED', reason: 'SUPERSEDED', supersededById: b.body.id, by: { deviceId: DEV_B, engineerName: SUNIL.name, engineerMobile: SUNIL.mobile } });
  });

  it('same device, different engineer mobile -> the old DRAFT is superseded, a new id is returned', async () => {
    const a = (await start('TO-2', DEV_A, RAVI).expect(201)).body.id as string;
    const b = await start('TO-2', DEV_A, SUNIL);
    expect(b.status).toBe(201);
    expect(b.body.id).not.toBe(a);
    expect(await prisma.commissioning.findUniqueOrThrow({ where: { id: a } })).toMatchObject({ status: 'CANCELLED', failureReason: 'SUPERSEDED' });
    expect(await supersedeLogs(a)).toHaveLength(1);
  });

  it('same device, same engineer -> resumes the existing DRAFT (no change)', async () => {
    const a = (await start('TO-3', DEV_A).expect(201)).body.id as string;
    const again = await start('TO-3', DEV_A);
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ id: a, status: 'DRAFT' });
    expect(await prisma.commissioning.count({ where: { booking: { oemBookingId: 'TO-3' } } })).toBe(1);
    expect(await supersedeLogs(a)).toHaveLength(0);
  });

  it('SUBMITTED on another device -> still 409 IN_PROGRESS_ELSEWHERE', async () => {
    const a = (await start('TO-4', DEV_A).expect(201)).body.id as string;
    await prisma.commissioning.update({ where: { id: a }, data: { status: 'SUBMITTED', submittedAt: new Date() } });
    const b = await start('TO-4', DEV_B, SUNIL);
    expect(b.status).toBe(409);
    expect(b.body.error).toMatchObject({ code: 'BOOKING_NOT_READY', details: { readiness: 'IN_PROGRESS_ELSEWHERE' } });
    expect((await prisma.commissioning.findUniqueOrThrow({ where: { id: a } })).status).toBe('SUBMITTED');
  });

  it('after a supersede the old device gets 409 NOT_DRAFT on PATCH, photo upload and submit; GET shows CANCELLED', async () => {
    const a = (await start('TO-5', DEV_A).expect(201)).body.id as string;
    await start('TO-5', DEV_B, SUNIL).expect(201);
    const expected = { code: 'NOT_DRAFT', details: { status: 'CANCELLED', failureReason: 'SUPERSEDED' } };
    const p = await request(app).patch(`${BASE}/${a}`).set(h(DEV_A)).send({ voltageL1: 230 });
    expect(p.status).toBe(409);
    expect(p.body.error).toMatchObject(expected);
    const ph = await request(app)
      .post(`${BASE}/${a}/photos`)
      .set(h(DEV_A))
      .field('type', 'EARTHING_PIT')
      .field('sha256', createHash('sha256').update(JPEG).digest('hex'))
      .field('capturedAt', '2026-12-04T10:00:00+05:30')
      .attach('file', JPEG, { filename: 'p.jpg', contentType: 'image/jpeg' });
    expect(ph.status).toBe(409);
    expect(ph.body.error).toMatchObject(expected);
    const s = await request(app).post(`${BASE}/${a}/submit`).set(h(DEV_A));
    expect(s.status).toBe(409);
    expect(s.body.error).toMatchObject(expected);
    const g = await request(app).get(`${BASE}/${a}`).set(h(DEV_A));
    expect(g.body).toMatchObject({ id: a, status: 'CANCELLED', failureReason: 'SUPERSEDED' });
  });

  it('replaying the new start with the same clientId returns the same id and supersedes nothing more', async () => {
    const a = (await start('TO-6', DEV_A).expect(201)).body.id as string;
    const clientId = randomUUID();
    const b = (await start('TO-6', DEV_B, SUNIL, clientId).expect(201)).body.id as string;
    const replay = await start('TO-6', DEV_B, SUNIL, clientId);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual({ id: b, status: 'DRAFT' });
    expect(await prisma.commissioning.count({ where: { booking: { oemBookingId: 'TO-6' } } })).toBe(2);
    expect((await prisma.commissioning.findUniqueOrThrow({ where: { id: b } })).status).toBe('DRAFT');
    expect(await prisma.auditLog.count({ where: { action: 'commissioning.supersede', entityId: { in: [a, b] } } })).toBe(1);
  });
});

describe('lookup', () => {
  it('existingCommissioning has startedAt, and never the engineer mobile', async () => {
    const a = (await start('TO-7', DEV_A, SUNIL).expect(201)).body.id as string;
    const row = await prisma.commissioning.findUniqueOrThrow({ where: { id: a } });
    const r = await request(app).get(`${BASE}/bookings/TO-7`).set(h(DEV_B));
    expect(r.status).toBe(200);
    expect(r.body.readiness).toBe('IN_PROGRESS_ELSEWHERE');
    expect(r.body.existingCommissioning).toEqual({ id: a, status: 'DRAFT', engineerName: SUNIL.name, startedAt: row.startedAt!.toISOString(), completedAt: null, reportNumber: null });
    expect(JSON.stringify(r.body)).not.toContain(SUNIL.mobile);
  });
});
