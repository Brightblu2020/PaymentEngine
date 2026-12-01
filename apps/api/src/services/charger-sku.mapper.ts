/**
 * Charger SKU <-> Firestore `charger_master_data` document.
 * The one place that knows the mapping; used by the API, the JSON import script and future syncs.
 *
 * | Firestore                                   | charger_skus column      |
 * |---------------------------------------------|--------------------------|
 * | modelCode                                   | sku_code                 |
 * | modelName                                   | model_name               |
 * | chargerType                                 | charger_type             |
 * | warrantyPeriodInDays                        | warranty_period_days     |
 * | connectorStandardN, connectorTypeN (N = 1…) | connectors [{standard, type}] (ordered) |
 * | warrantyDetails.inclusions / .exclusions    | warranty_inclusions / warranty_exclusions (ordered) |
 * | document ID                                 | firestore_doc_id         |
 */
import { z } from 'zod';

export const SKU_CODE_RE = /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/;

/** modelCode: upper-case letters, digits and single hyphens (e.g. JTM-001, J07SBB-W). Input is trimmed and upper-cased. */
export const SkuCode = z
  .string({ required_error: 'Required' })
  .trim()
  .min(1, 'Required')
  .max(40)
  .transform((v) => v.toUpperCase())
  .refine((v) => SKU_CODE_RE.test(v), 'Use upper-case letters, digits and hyphens only (e.g. J07SBB-W)');

const text = (max: number) => z.string({ required_error: 'Required' }).trim().min(1, 'Required').max(max);

export const Connector = z.object({ standard: text(60), type: text(60) }).strict();
export type Connector = z.infer<typeof Connector>;

/** One inclusion/exclusion line: no empty lines, at most 300 characters. */
export const ListLine = z.string().trim().min(1, 'Empty lines are not allowed').max(300, 'Max 300 characters');

/** The app's shape of a SKU (camelCase of the columns). */
export const ChargerSkuData = z
  .object({
    skuCode: SkuCode,
    modelName: text(120),
    chargerType: text(60),
    warrantyPeriodDays: z.number({ required_error: 'Required', invalid_type_error: 'Enter whole days' }).int('Enter whole days').positive('Must be more than 0').max(36_500),
    connectors: z.array(Connector).min(1, 'Add at least one connector').max(10),
    warrantyInclusions: z.array(ListLine).max(100).default([]),
    warrantyExclusions: z.array(ListLine).max(100).default([]),
  })
  .strict();
export type ChargerSkuData = z.infer<typeof ChargerSkuData>;

/** A `charger_master_data` document (fields only; the document ID travels separately). */
export type FirestoreChargerDoc = {
  modelName: string;
  modelCode: string;
  chargerType: string;
  warrantyPeriodInDays: number;
  warrantyDetails: { inclusions: string[]; exclusions: string[] };
  [connectorField: `connectorStandard${number}` | `connectorType${number}`]: string;
};

/** connectorStandard1/connectorType1, connectorStandard2/… -> ordered array. Stops at the first missing number. */
export function connectorsFromFields(doc: Record<string, unknown>): { standard: unknown; type: unknown }[] {
  const out: { standard: unknown; type: unknown }[] = [];
  for (let n = 1; `connectorStandard${n}` in doc || `connectorType${n}` in doc; n++) out.push({ standard: doc[`connectorStandard${n}`], type: doc[`connectorType${n}`] });
  return out;
}

/** Validates a Firestore document and returns the app shape. Throws a ZodError (paths use the app names). */
export function fromFirestore(doc: Record<string, unknown>): ChargerSkuData {
  const wd = (doc.warrantyDetails ?? {}) as Record<string, unknown>;
  return ChargerSkuData.parse({
    skuCode: doc.modelCode,
    modelName: doc.modelName,
    chargerType: doc.chargerType,
    warrantyPeriodDays: doc.warrantyPeriodInDays,
    connectors: connectorsFromFields(doc),
    warrantyInclusions: wd.inclusions ?? [],
    warrantyExclusions: wd.exclusions ?? [],
  });
}

/** App shape (or a DB row) -> Firestore document, same key order as charger_master_data. */
export function toFirestore(s: Pick<ChargerSkuData, keyof ChargerSkuData> | RowLike): FirestoreChargerDoc {
  const connectors = s.connectors as Connector[];
  const doc: Record<string, unknown> = { modelName: s.modelName, modelCode: s.skuCode, chargerType: s.chargerType, warrantyPeriodInDays: s.warrantyPeriodDays };
  connectors.forEach((c, i) => {
    doc[`connectorStandard${i + 1}`] = c.standard;
    doc[`connectorType${i + 1}`] = c.type;
  });
  doc.warrantyDetails = { inclusions: [...s.warrantyInclusions], exclusions: [...s.warrantyExclusions] };
  return doc as FirestoreChargerDoc;
}

/** App shape -> Prisma column data. */
export const toColumns = (s: ChargerSkuData) => ({
  skuCode: s.skuCode,
  modelName: s.modelName,
  chargerType: s.chargerType,
  warrantyPeriodDays: s.warrantyPeriodDays,
  connectors: s.connectors,
  warrantyInclusions: s.warrantyInclusions,
  warrantyExclusions: s.warrantyExclusions,
});

type RowLike = {
  skuCode: string;
  modelName: string;
  chargerType: string;
  warrantyPeriodDays: number;
  connectors: unknown;
  warrantyInclusions: string[];
  warrantyExclusions: string[];
};

/** "365 days · 1 year", "730 days · 2 years", "180 days · 0.5 years". */
export function warrantyLabel(days: number) {
  const years = Math.round((days / 365) * 10) / 10;
  return `${days} days · ${years} ${years === 1 ? 'year' : 'years'}`;
}

/** "Type 2 · Socket, CCS2 · Cable" */
export const connectorsLabel = (connectors: unknown) => (connectors as Connector[]).map((c) => `${c.standard} · ${c.type}`).join(', ');

/** Invoice line text for the Installation Kit: "modelName (modelCode)". */
export const invoiceSkuText = (s: { modelName: string; skuCode: string }) => `${s.modelName} (${s.skuCode})`;

/** Dropdown / list label: "modelCode – modelName". */
export const skuOptionLabel = (s: { modelName: string; skuCode: string }) => `${s.skuCode} – ${s.modelName}`;

/** SKU on a booking (API), with the Firestore field names. */
export const bookingSkuView = (s: RowLike & { id: string; active: boolean }) => ({
  id: s.id,
  active: s.active,
  modelCode: s.skuCode,
  modelName: s.modelName,
  chargerType: s.chargerType,
  warrantyPeriodInDays: s.warrantyPeriodDays,
  connectors: s.connectors as Connector[],
  warrantyDetails: { inclusions: s.warrantyInclusions, exclusions: s.warrantyExclusions },
});
