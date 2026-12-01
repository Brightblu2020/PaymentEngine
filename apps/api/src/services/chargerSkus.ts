import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import type { Connector } from './charger-sku.mapper.js';

type Db = Prisma.TransactionClient | typeof prisma;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Admin view of a charger SKU (column names in camelCase). */
export const skuView = (s: {
  id: string;
  skuCode: string;
  modelName: string;
  chargerType: string;
  warrantyPeriodDays: number;
  connectors: Prisma.JsonValue;
  warrantyInclusions: string[];
  warrantyExclusions: string[];
  firestoreDocId: string | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}) => ({
  id: s.id,
  skuCode: s.skuCode,
  modelName: s.modelName,
  chargerType: s.chargerType,
  warrantyPeriodDays: s.warrantyPeriodDays,
  connectors: s.connectors as Connector[],
  warrantyInclusions: s.warrantyInclusions,
  warrantyExclusions: s.warrantyExclusions,
  firestoreDocId: s.firestoreDocId,
  active: s.active,
  createdAt: s.createdAt,
  updatedAt: s.updatedAt,
});

/**
 * Resolves a booking's charger SKU from its id or its sku_code (Tata Power will send the code).
 * 422 UNKNOWN_SKU when nothing matches, 422 INACTIVE_SKU when it is deactivated.
 * `keepId`: the booking's current SKU, still accepted on edit even if it was deactivated since.
 */
export async function resolveChargerSku(db: Db, value: string, keepId?: string) {
  const v = value.trim();
  const sku = UUID_RE.test(v) ? await db.chargerSku.findUnique({ where: { id: v } }) : await db.chargerSku.findUnique({ where: { skuCode: v.toUpperCase() } });
  if (!sku) throw new HttpError(422, 'UNKNOWN_SKU', `Unknown charger SKU "${v}". Use an active sku_code or id from Settings → Charger SKUs.`, { chargerSku: v });
  if (!sku.active && sku.id !== keepId) throw new HttpError(422, 'INACTIVE_SKU', `Charger SKU ${sku.skuCode} is inactive. Pick an active SKU.`, { chargerSku: sku.skuCode });
  return sku;
}
