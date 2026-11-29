import type { Prisma, PrismaClient, Role } from '@prisma/client';
import { prisma } from '../lib/db.js';

type Db = PrismaClient | Prisma.TransactionClient;

export const DEFAULT_INVOICE_FORMAT = '{BRAND}/{CLIENT}/{FY}/{SEQ:4}';
/** Mobile commissioning app config. Same values as the migration seed; SKUs are placeholders. */
export const DEFAULT_COMMISSIONING_CONFIG = {
  minAppVersion: '1.0.0',
  voltageRange: { min: 207, max: 253 },
  neLimitV: 2.0,
  skus: [
    { code: 'JH7-HONDA-SP', label: 'Jolt Home 7 kW, Honda, single phase', models: ['JOLTHOME7'] },
    { code: 'JH7-HONDA-SP-W', label: 'Jolt Home 7 kW, Honda, single phase, Wi-Fi', models: ['JOLTHOME7'] },
    { code: 'JH11-HONDA-TP', label: 'Jolt Home 11 kW, Honda, three phase', models: ['JOLTHOME11'] },
    { code: 'JH22-HONDA-TP', label: 'Jolt Home 22 kW, Honda, three phase', models: ['JOLTHOME22'] },
  ],
  photoRules: { maxBytes: 2097152 },
};

export const DEFAULTS: Record<string, Prisma.InputJsonValue> = {
  invoice_number_format: DEFAULT_INVOICE_FORMAT,
  invoice_brand: 'BB',
  invoice_client: 'HD',
  invoice_format_version: 1,
  email_support_contact: 'support@brightblu.com',
  email_templates: {},
  read_source: 'POSTGRES',
  commissioning_config: DEFAULT_COMMISSIONING_CONFIG,
};

export async function getSettings(keys: string[], db: Db = prisma): Promise<Record<string, Prisma.JsonValue>> {
  const rows = await db.setting.findMany({ where: { key: { in: keys } } });
  const out: Record<string, Prisma.JsonValue> = {};
  for (const k of keys) out[k] = (rows.find((r) => r.key === k)?.value ?? DEFAULTS[k] ?? null) as Prisma.JsonValue;
  return out;
}

/**
 * Saves settings. For every key whose value changes: bump the version, write settings_history,
 * and write one audit entry with before/after. Runs inside the caller's transaction.
 */
export async function saveSettings(tx: Prisma.TransactionClient, changes: Record<string, Prisma.InputJsonValue>, actor: { id: string; role: Role }, ip?: string | null, section = 'settings') {
  const keys = Object.keys(changes);
  // Lock existing rows so two admins cannot interleave a version bump.
  await tx.$queryRaw`SELECT key FROM settings WHERE key = ANY(${keys}) FOR UPDATE`;
  const current = await tx.setting.findMany({ where: { key: { in: keys } } });
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const key of keys) {
    const old = current.find((r) => r.key === key);
    const next = changes[key]!;
    if (old && JSON.stringify(old.value) === JSON.stringify(next)) continue;
    await tx.setting.upsert({
      where: { key },
      create: { key, value: next, updatedById: actor.id },
      update: { value: next, updatedById: actor.id, version: { increment: 1 } },
    });
    await tx.settingsHistory.create({ data: { key, oldValue: (old?.value ?? DEFAULTS[key] ?? undefined) as Prisma.InputJsonValue | undefined, newValue: next, changedById: actor.id } });
    before[key] = old?.value ?? DEFAULTS[key] ?? null;
    after[key] = next;
  }
  if (Object.keys(after).length) {
    await tx.auditLog.create({
      data: { actorId: actor.id, actorRole: actor.role, action: 'SETTINGS_UPDATED', entityType: 'settings', entityId: section, before: before as Prisma.InputJsonObject, after: after as Prisma.InputJsonObject, ip: ip ?? null },
    });
  }
  return Object.keys(after);
}
