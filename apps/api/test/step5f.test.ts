/**
 * Step 5f: charger SKU master in the Firestore charger_master_data shape, JSON import, booking use.
 */
import { readFileSync } from 'node:fs';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { ChargerSkuData, connectorsFromFields, fromFirestore, invoiceSkuText, SkuCode, toFirestore, warrantyLabel } from '../src/services/charger-sku.mapper.js';
import { importChargerSkus, parseExport } from '../src/services/chargerSkuImport.js';
import { EXAMPLE_SKU_ID, resetDb, seedPricing, userWithCookie, HONDA_OEM_ID, createDealer } from './helpers.js';

const app = createApp();
const SAMPLE = JSON.parse(readFileSync(new URL('../../../docs/samples/charger_master_data.sample.json', import.meta.url), 'utf8')) as Record<string, unknown>;
const U: Record<string, { id: string; cookie: string }> = {};
let dealerId = '';

const doc = (over: Record<string, unknown> = {}) => ({ ...SAMPLE, ...over });
const body = (over: Record<string, unknown> = {}) => ({
  skuCode: 'J07SBB-W',
  modelName: 'Jolt Home 7 kW',
  chargerType: 'JOLTHOME',
  warrantyPeriodDays: 730,
  connectors: [
    { standard: 'Type 2', type: 'Socket' },
    { standard: 'CCS2', type: 'Cable' },
  ],
  warrantyInclusions: ['Parts', 'Labor', 'Remote support'],
  warrantyExclusions: ['Physical Damage', 'Water Damage'],
  ...over,
});

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  for (const role of ['ADMIN', 'OPERATIONS'] as const) U[role] = await userWithCookie(role);
  dealerId = (await createDealer({ name: 'Sky Honda Pune', emails: ['acc@sky.example'], state: 'Maharashtra', gstin: '27AABCS1234F1Z5' }, 'F-01')).id;
});

describe('mapper', () => {
  it('sample JSON -> columns -> identical JSON (round trip)', () => {
    const data = fromFirestore(SAMPLE);
    expect(data).toEqual({ skuCode: 'JTM-001', modelName: 'JOLT_TEST_MODEL', chargerType: 'JOLTHOME', warrantyPeriodDays: 365, connectors: [{ standard: 'Type 2', type: 'Socket' }], warrantyInclusions: ['Parts', 'Labor'], warrantyExclusions: ['Physical Damage', 'Water Damage'] });
    expect(JSON.stringify(toFirestore(data))).toBe(JSON.stringify(SAMPLE));
  });

  it('connectorStandardN/connectorTypeN <-> ordered connectors; lists keep their order', () => {
    const d = doc({ connectorStandard2: 'CCS2', connectorType2: 'Cable', connectorStandard3: 'GB/T', connectorType3: 'Socket', warrantyDetails: { inclusions: ['Z', 'A', 'M'], exclusions: ['B', 'A'] } });
    const data = fromFirestore(d);
    expect(data.connectors.map((c) => c.standard)).toEqual(['Type 2', 'CCS2', 'GB/T']);
    expect(data.warrantyInclusions).toEqual(['Z', 'A', 'M']);
    expect(data.warrantyExclusions).toEqual(['B', 'A']);
    expect(toFirestore(data)).toEqual(d);
    expect(connectorsFromFields({ connectorStandard1: 'A', connectorType1: 'B', connectorStandard3: 'skipped' })).toHaveLength(1);
  });

  it('SKU code format', () => {
    expect(SkuCode.parse(' jtm-001 ')).toBe('JTM-001');
    expect(SkuCode.parse('J07SBB-W')).toBe('J07SBB-W');
    for (const bad of ['', 'J07 SBB', 'A--B', '-AB', 'AB-', 'J07_SBB']) expect(SkuCode.safeParse(bad).success).toBe(false);
  });

  it('rejects empty lines, long lines, a non-positive or fractional warranty, and no connectors', () => {
    const base = fromFirestore(SAMPLE);
    expect(ChargerSkuData.safeParse({ ...base, warrantyInclusions: ['Parts', '  '] }).success).toBe(false);
    expect(ChargerSkuData.safeParse({ ...base, warrantyExclusions: ['x'.repeat(301)] }).success).toBe(false);
    for (const w of [0, -1, 1.5]) expect(ChargerSkuData.safeParse({ ...base, warrantyPeriodDays: w }).success).toBe(false);
    expect(ChargerSkuData.safeParse({ ...base, connectors: [] }).success).toBe(false);
    expect(ChargerSkuData.safeParse({ ...base, warrantyInclusions: [], warrantyExclusions: [] }).success).toBe(true);
  });

  it('labels', () => {
    expect(warrantyLabel(365)).toBe('365 days · 1 year');
    expect(warrantyLabel(730)).toBe('730 days · 2 years');
    expect(invoiceSkuText({ modelName: 'Jolt Home 7 kW', skuCode: 'J07SBB-W' })).toBe('Jolt Home 7 kW (J07SBB-W)');
  });
});

describe('admin API', () => {
  let id = '';

  it('creates a SKU with all fields, keeping order; the code is unique', async () => {
    const r = await request(app).post('/api/v1/charger-skus').set('Cookie', U.ADMIN!.cookie).send(body());
    expect(r.status).toBe(201);
    id = r.body.id;
    await prisma.oemChargerSku.create({ data: { oemId: HONDA_OEM_ID, chargerSkuId: id } }); // enabled for Honda
    expect(r.body).toMatchObject({ skuCode: 'J07SBB-W', connectors: body().connectors, warrantyInclusions: ['Parts', 'Labor', 'Remote support'] });
    expect((await request(app).post('/api/v1/charger-skus').set('Cookie', U.ADMIN!.cookie).send(body())).status).toBe(409);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'CHARGER_SKU_CREATED', entityId: id } });
    expect(audit.after).toMatchObject({ skuCode: 'J07SBB-W', warrantyPeriodDays: 730 });
  });

  it('validates input and keeps the SKU code read-only', async () => {
    const post = (over: Record<string, unknown>) => request(app).post('/api/v1/charger-skus').set('Cookie', U.ADMIN!.cookie).send(body({ skuCode: 'X-1', ...over }));
    expect((await post({ warrantyInclusions: ['ok', ''] })).status).toBe(400);
    expect((await post({ warrantyPeriodDays: 0 })).status).toBe(400);
    expect((await post({ connectors: [] })).status).toBe(400);
    expect((await post({ skuCode: 'bad code' })).status).toBe(400);
    expect((await request(app).patch(`/api/v1/charger-skus/${id}`).set('Cookie', U.ADMIN!.cookie).send({ skuCode: 'NEW-1' })).status).toBe(400);
  });

  it('edit is audited with before/after; options list existing values', async () => {
    await request(app).patch(`/api/v1/charger-skus/${id}`).set('Cookie', U.ADMIN!.cookie).send({ warrantyExclusions: ['Water Damage', 'Physical Damage'] }).expect(200);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'CHARGER_SKU_UPDATED', entityId: id } });
    expect(audit.before).toEqual({ warrantyExclusions: ['Physical Damage', 'Water Damage'] });
    expect(audit.after).toEqual({ warrantyExclusions: ['Water Damage', 'Physical Damage'] });
    const opts = await request(app).get('/api/v1/charger-skus/options').set('Cookie', U.ADMIN!.cookie);
    expect(opts.body).toMatchObject({ chargerTypes: ['JOLTHOME'], connectorStandards: ['CCS2', 'Type 2'], connectorTypes: ['Cable', 'Socket'] });
  });

  it('a SKU used by a booking cannot be deleted; an unused one can', async () => {
    const sku = await request(app).post('/api/v1/charger-skus').set('Cookie', U.ADMIN!.cookie).send(body({ skuCode: 'DEL-1' }));
    expect((await request(app).post('/api/v1/bookings').set('Cookie', U.OPERATIONS!.cookie).send({ bookingId: 'HND-F-1', dealerId, chargerSku: 'J07SBB-W' })).status).toBe(201);
    const inUse = await request(app).delete(`/api/v1/charger-skus/${id}`).set('Cookie', U.ADMIN!.cookie);
    expect(inUse.status).toBe(409);
    expect(inUse.body.error.code).toBe('SKU_IN_USE');
    expect((await request(app).delete(`/api/v1/charger-skus/${sku.body.id}`).set('Cookie', U.OPERATIONS!.cookie)).status).toBe(403);
    await request(app).delete(`/api/v1/charger-skus/${sku.body.id}`).set('Cookie', U.ADMIN!.cookie).expect(200);
    expect(await prisma.auditLog.count({ where: { action: 'CHARGER_SKU_DELETED', entityId: sku.body.id } })).toBe(1);
  });
});

describe('bookings use the SKU', () => {
  it('accepts charger_sku (modelCode) and returns the Firestore field names', async () => {
    expect((await request(app).post('/api/v1/bookings').set('Cookie', U.OPERATIONS!.cookie).send({ bookingId: 'HND-F-2', dealerId, charger_sku: 'j07sbb-w' })).status).toBe(201);
    const d = await request(app).get('/api/v1/bookings/HND-F-2').set('Cookie', U.OPERATIONS!.cookie);
    expect(d.body.booking.chargerSku).toEqual({
      id: expect.any(String),
      active: true,
      modelCode: 'J07SBB-W',
      modelName: 'Jolt Home 7 kW',
      chargerType: 'JOLTHOME',
      warrantyPeriodInDays: 730,
      connectors: body().connectors,
      warrantyDetails: { inclusions: ['Parts', 'Labor', 'Remote support'], exclusions: ['Water Damage', 'Physical Damage'] },
    });
    expect((await request(app).post('/api/v1/bookings').set('Cookie', U.OPERATIONS!.cookie).send({ bookingId: 'HND-F-3', dealerId, charger_sku: 'NOPE' })).body.error.code).toBe('UNKNOWN_SKU');
  });
});

describe('JSON import (charger_master_data export)', () => {
  const exportDocs = () =>
    parseExport([
      { id: 'J11SBB-W', ...doc({ modelCode: 'J11SBB-W', modelName: 'Jolt Home 11 kW' }) },
      { id: 'DB03SBB', ...doc({ modelCode: 'DB03SBB', modelName: 'DB03' }) },
      { id: 'legacy-doc', ...doc({ modelCode: 'J22SBB-W', modelName: 'Jolt Home 22 kW' }) }, // ID != modelCode: warning
      { id: 'no-code', ...doc({ modelCode: undefined }) }, // skipped
      { id: 'dup-of-db03', ...doc({ modelCode: 'db03sbb' }) }, // duplicate modelCode: skipped
      { id: 'bad', ...doc({ modelCode: 'BAD-1', warrantyPeriodInDays: 0 }) }, // invalid: skipped
      { id: 'J07SBB-W', ...doc({ modelCode: 'J07SBB-W', modelName: 'Jolt Home 7 kW (Firestore)' }) }, // exists: update
    ]);

  it('dry run reports and writes nothing', async () => {
    // resetDb() seeds the JOLT-LITE placeholder (unused in this file).
    const before = await prisma.chargerSku.count();
    const auditsBefore = await prisma.auditLog.count();
    const r = await importChargerSkus(exportDocs(), { apply: false });
    expect(r.applied).toBe(false);
    expect(r.add.map((x) => x.skuCode)).toEqual(['J11SBB-W', 'DB03SBB', 'J22SBB-W']);
    expect(r.update).toEqual([{ docId: 'J07SBB-W', skuCode: 'J07SBB-W', fields: expect.arrayContaining(['modelName', 'firestoreDocId']) }]);
    expect(r.skipped.map((x) => x.docId)).toEqual(['no-code', 'dup-of-db03', 'bad']);
    expect(r.skipped[0]!.reason).toBe('No modelCode');
    expect(r.skipped[1]!.reason).toMatch(/already used by document DB03SBB/);
    expect(r.warnings).toEqual([{ docId: 'legacy-doc', message: 'Document ID differs from modelCode J22SBB-W' }]);
    expect(r.placeholder).toBe('would delete');
    expect(await prisma.chargerSku.count()).toBe(before);
    expect(await prisma.auditLog.count()).toBe(auditsBefore);
  });

  it('--apply upserts by modelCode, saves the document ID, audits, and removes the unused placeholder', async () => {
    const r = await importChargerSkus(exportDocs(), { apply: true });
    expect(r.applied).toBe(true);
    expect(r.placeholder).toBe('deleted');
    expect(await prisma.chargerSku.findUnique({ where: { skuCode: 'JOLT-LITE' } })).toBeNull();
    const j22 = await prisma.chargerSku.findUniqueOrThrow({ where: { skuCode: 'J22SBB-W' } });
    expect(j22.firestoreDocId).toBe('legacy-doc');
    expect((await prisma.chargerSku.findUniqueOrThrow({ where: { skuCode: 'J07SBB-W' } })).modelName).toBe('Jolt Home 7 kW (Firestore)');
    expect(await prisma.auditLog.count({ where: { action: 'CHARGER_SKU_IMPORTED' } })).toBe(4);
    // Running it again changes nothing.
    const again = await importChargerSkus(exportDocs(), { apply: true });
    expect(again.add).toHaveLength(0);
    expect(again.update).toHaveLength(0);
    expect(again.unchanged).toHaveLength(4);
  });

  it('a placeholder used by a booking is deactivated, not deleted', async () => {
    await prisma.chargerSku.create({ data: { id: EXAMPLE_SKU_ID, skuCode: 'JOLT-LITE', modelName: 'Placeholder', chargerType: 'JOLTHOME', warrantyPeriodDays: 365, connectors: [{ standard: 'Type 2', type: 'Socket' }] } });
    await prisma.booking.create({ data: { oemId: HONDA_OEM_ID, oemBookingId: 'HND-F-PH', dealerId, chargerSkuId: EXAMPLE_SKU_ID } });
    const r = await importChargerSkus(exportDocs(), { apply: true });
    expect(r.placeholder).toBe('deactivated');
    expect((await prisma.chargerSku.findUniqueOrThrow({ where: { id: EXAMPLE_SKU_ID } })).active).toBe(false);
  });

  it('rejects an export without document IDs', () => {
    expect(() => parseExport([{ modelCode: 'X' }])).toThrow(/no "id"/);
  });
});
