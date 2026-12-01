/**
 * One-time import of charger SKUs from a `charger_master_data` JSON export (Firestore format).
 * No Firebase SDK: the input is a file. Upsert by sku_code (= modelCode).
 */
import type { Prisma } from '@prisma/client';
import { ZodError } from 'zod';
import { prisma } from '../lib/db.js';
import { fromFirestore, toColumns, type ChargerSkuData, type Connector } from './charger-sku.mapper.js';

/** The Step 5e placeholder, removed (or deactivated if used) after an applied import. */
export const PLACEHOLDER_SKU_CODE = 'JOLT-LITE';

export type ImportDoc = { id: string } & Record<string, unknown>;
export type ImportReport = {
  add: { docId: string; skuCode: string }[];
  update: { docId: string; skuCode: string; fields: string[] }[];
  unchanged: { docId: string; skuCode: string }[];
  skipped: { docId: string; reason: string }[];
  warnings: { docId: string; message: string }[];
  placeholder: 'deleted' | 'deactivated' | 'none' | 'kept (in the import)' | 'would delete' | 'would deactivate';
  applied: boolean;
};

/** Accepts an array of `{ id, ...fields }` or an object keyed by document ID. */
export function parseExport(json: unknown): ImportDoc[] {
  if (Array.isArray(json)) {
    return json.map((d, i) => {
      if (!d || typeof d !== 'object') throw new Error(`Item ${i + 1} is not an object`);
      const id = (d as Record<string, unknown>).id;
      if (typeof id !== 'string' || !id.trim()) throw new Error(`Item ${i + 1} has no "id" (the document ID)`);
      return d as ImportDoc;
    });
  }
  if (json && typeof json === 'object') return Object.entries(json as Record<string, Record<string, unknown>>).map(([id, fields]) => ({ ...fields, id }));
  throw new Error('Expected a JSON array of documents (each with an "id") or an object keyed by document ID');
}

const COMPARE_KEYS = ['modelName', 'chargerType', 'warrantyPeriodDays', 'connectors', 'warrantyInclusions', 'warrantyExclusions'] as const;

/** Builds the report; writes only when `apply` is true (one transaction, every write audited). */
export async function importChargerSkus(docs: ImportDoc[], opts: { apply: boolean }): Promise<ImportReport> {
  const report: ImportReport = { add: [], update: [], unchanged: [], skipped: [], warnings: [], placeholder: 'none', applied: false };
  const valid: { docId: string; data: ChargerSkuData }[] = [];
  const seen = new Map<string, string>(); // skuCode -> docId

  for (const doc of docs) {
    const { id: docId, ...fields } = doc;
    if (fields.modelCode == null || String(fields.modelCode).trim() === '') {
      report.skipped.push({ docId, reason: 'No modelCode' });
      continue;
    }
    let data: ChargerSkuData;
    try {
      data = fromFirestore(fields);
    } catch (e) {
      const msg = e instanceof ZodError ? e.issues.map((i) => `${i.path.join('.') || 'document'}: ${i.message}`).join('; ') : String(e);
      report.skipped.push({ docId, reason: `Invalid: ${msg}` });
      continue;
    }
    const other = seen.get(data.skuCode);
    if (other) {
      report.skipped.push({ docId, reason: `modelCode ${data.skuCode} is already used by document ${other}` });
      continue;
    }
    seen.set(data.skuCode, docId);
    if (docId !== data.skuCode) report.warnings.push({ docId, message: `Document ID differs from modelCode ${data.skuCode}` });
    valid.push({ docId, data });
  }

  const run = async (tx: Prisma.TransactionClient) => {
    const existing = new Map((await tx.chargerSku.findMany({ where: { skuCode: { in: valid.map((v) => v.data.skuCode) } } })).map((r) => [r.skuCode, r]));
    for (const { docId, data } of valid) {
      const row = existing.get(data.skuCode);
      if (row?.firestoreDocId && row.firestoreDocId !== docId) {
        report.skipped.push({ docId, reason: `modelCode ${data.skuCode} is already used by document ${row.firestoreDocId}` });
        continue;
      }
      const cols = toColumns(data);
      if (!row) {
        report.add.push({ docId, skuCode: data.skuCode });
        if (opts.apply) {
          const created = await tx.chargerSku.create({ data: { ...cols, firestoreDocId: docId } });
          await tx.auditLog.create({ data: { action: 'CHARGER_SKU_IMPORTED', entityType: 'charger_sku', entityId: created.id, after: { ...cols, firestoreDocId: docId, actor: { type: 'script', name: 'skus:import-firestore' } } as Prisma.InputJsonObject } });
        }
        continue;
      }
      // jsonb does not keep key order, so connectors are compared as { standard, type } pairs.
      const norm = (k: (typeof COMPARE_KEYS)[number], v: unknown) => JSON.stringify(k === 'connectors' ? (v as Connector[]).map((c) => [c.standard, c.type]) : v);
      const changed = COMPARE_KEYS.filter((k) => norm(k, row[k]) !== norm(k, cols[k]));
      if (row.firestoreDocId !== docId) changed.push('firestoreDocId' as never);
      if (!changed.length) {
        report.unchanged.push({ docId, skuCode: data.skuCode });
        continue;
      }
      report.update.push({ docId, skuCode: data.skuCode, fields: changed });
      if (opts.apply) {
        await tx.chargerSku.update({ where: { id: row.id }, data: { ...cols, firestoreDocId: docId } });
        const pick = (o: Record<string, unknown>) => Object.fromEntries(changed.map((k) => [k, o[k] ?? null]));
        await tx.auditLog.create({
          data: {
            action: 'CHARGER_SKU_IMPORTED',
            entityType: 'charger_sku',
            entityId: row.id,
            before: pick(row as unknown as Record<string, unknown>) as Prisma.InputJsonObject,
            after: { ...pick({ ...cols, firestoreDocId: docId }), actor: { type: 'script', name: 'skus:import-firestore' } } as Prisma.InputJsonObject,
          },
        });
      }
    }

    // The Step 5e placeholder goes once real SKUs exist: deleted if unused, else deactivated.
    const placeholder = await tx.chargerSku.findUnique({ where: { skuCode: PLACEHOLDER_SKU_CODE }, include: { _count: { select: { bookings: true } } } });
    if (!placeholder || !valid.length) report.placeholder = 'none';
    else if (seen.has(PLACEHOLDER_SKU_CODE)) report.placeholder = 'kept (in the import)';
    else if (placeholder._count.bookings === 0) {
      report.placeholder = opts.apply ? 'deleted' : 'would delete';
      if (opts.apply) {
        await tx.oemChargerSku.deleteMany({ where: { chargerSkuId: placeholder.id } });
        await tx.chargerSku.delete({ where: { id: placeholder.id } });
        await tx.auditLog.create({ data: { action: 'CHARGER_SKU_DELETED', entityType: 'charger_sku', entityId: placeholder.id, before: { skuCode: placeholder.skuCode }, after: { reason: 'Placeholder removed after import', actor: { type: 'script', name: 'skus:import-firestore' } } } });
      }
    } else if (placeholder.active) {
      report.placeholder = opts.apply ? 'deactivated' : 'would deactivate';
      if (opts.apply) {
        await tx.chargerSku.update({ where: { id: placeholder.id }, data: { active: false } });
        await tx.auditLog.create({ data: { action: 'CHARGER_SKU_DEACTIVATED', entityType: 'charger_sku', entityId: placeholder.id, before: { active: true }, after: { active: false, reason: `Placeholder used by ${placeholder._count.bookings} booking(s)`, actor: { type: 'script', name: 'skus:import-firestore' } } } });
      }
    }
  };

  // Dry run takes the same path; with apply=false nothing is written.
  await prisma.$transaction(run, { timeout: 60_000 });
  report.applied = opts.apply;
  return report;
}
