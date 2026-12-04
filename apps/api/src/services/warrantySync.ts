/**
 * Step 7b: warranty rows from the commissioning source.
 *
 * Source (read-only): our own `commissionings` table (Jolt Install Partner app), the COMPLETED row of a booking:
 * commissioned on = its `warranty_start_date` (the IST day the app sends; the report prints the same date), else the
 * IST day of `completed_at`; serial = `charger_serial`; charger ID = `charger_id`. No Tata Power table or column is read or written here.
 *
 * Rules:
 * - No warranty yet -> created with a snapshot of the booking's SKU warranty days.
 * - A MANUAL row is replaced by the commissioning values (date, serial, source), with an audit entry.
 * - A COMMISSIONING row follows its commissioning if the values differ.
 * - The period snapshot taken when the warranty first started is kept; later SKU edits never change it.
 * Runs when a report completes, every 15 minutes, and on "Sync now". Safe to run any number of times.
 */
import { Prisma, type WarrantySource } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { isoDay, istDay, warrantyEndDate } from './warranty.js';

type Source = { commissioningId: string; commissionedOn: Date; serialNumber: string | null; chargerId: string | null };
export type SyncResult = { checked: number; created: number; replacedManual: number; updated: number; failed: number };

const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/** The commissioning values for a booking, or null when it has no COMPLETED commissioning. */
async function sourceFor(bookingId: string): Promise<Source | null> {
  const c = await prisma.commissioning.findFirst({
    where: { bookingId, status: 'COMPLETED' },
    orderBy: { completedAt: 'desc' },
    select: { id: true, warrantyStartDate: true, completedAt: true, chargerSerial: true, chargerId: true },
  });
  if (!c) return null;
  const day = c.warrantyStartDate ?? (c.completedAt ? istDay(c.completedAt) : null);
  if (!day) return null;
  return { commissioningId: c.id, commissionedOn: day, serialNumber: c.chargerSerial?.trim() || null, chargerId: c.chargerId?.trim() || null };
}

const view = (w: { source: WarrantySource; commissionedOn: Date; startDate: Date; endDate: Date; serialNumber: string | null; chargerId: string | null; warrantyPeriodDays: number; commissioningId: string | null }) => ({
  source: w.source,
  commissionedOn: isoDay(w.commissionedOn),
  startDate: isoDay(w.startDate),
  endDate: isoDay(w.endDate),
  serialNumber: w.serialNumber,
  chargerId: w.chargerId,
  warrantyPeriodDays: w.warrantyPeriodDays,
  commissioningId: w.commissioningId,
});

/** Creates or updates one booking's warranty from its commissioning. Returns what happened. */
export async function syncWarranty(bookingId: string, attempt = 0): Promise<'created' | 'replacedManual' | 'updated' | 'unchanged' | 'no_source'> {
  const src = await sourceFor(bookingId);
  if (!src) return 'no_source';
  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.warranty.findUnique({ where: { bookingId } });
      if (!existing) {
        const b = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { oemId: true, dealerId: true, chargerSkuId: true, chargerSku: { select: { warrantyPeriodDays: true } } } });
        const days = b.chargerSku.warrantyPeriodDays;
        const w = await tx.warranty.create({
          data: {
            bookingId, oemId: b.oemId, dealerId: b.dealerId, chargerSkuId: b.chargerSkuId,
            source: 'COMMISSIONING', commissioningId: src.commissioningId, serialNumber: src.serialNumber, chargerId: src.chargerId,
            commissionedOn: src.commissionedOn, startDate: src.commissionedOn, warrantyPeriodDays: days, endDate: warrantyEndDate(src.commissionedOn, days),
          },
        });
        await tx.auditLog.create({ data: { action: 'warranty.create', entityType: 'warranty', entityId: w.id, after: { ...view(w), bookingId, actor: { type: 'system', job: 'WARRANTY_SYNC' } } } });
        return 'created' as const;
      }
      const sameDay = isoDay(existing.commissionedOn) === isoDay(src.commissionedOn);
      if (existing.source === 'COMMISSIONING' && existing.commissioningId === src.commissioningId && sameDay && existing.serialNumber === src.serialNumber && existing.chargerId === src.chargerId) return 'unchanged' as const;
      // Keep the period snapshot; only the start (and so the end), serial and source follow the commissioning.
      const w = await tx.warranty.update({
        where: { id: existing.id },
        data: {
          source: 'COMMISSIONING', commissioningId: src.commissioningId, serialNumber: src.serialNumber, chargerId: src.chargerId,
          commissionedOn: src.commissionedOn, startDate: src.commissionedOn, endDate: warrantyEndDate(src.commissionedOn, existing.warrantyPeriodDays), updatedById: null,
        },
      });
      const replaced = existing.source === 'MANUAL';
      await tx.auditLog.create({
        data: {
          action: replaced ? 'warranty.replace_manual' : 'warranty.update',
          entityType: 'warranty',
          entityId: w.id,
          before: view(existing),
          after: { ...view(w), actor: { type: 'system', job: 'WARRANTY_SYNC' } },
        },
      });
      return replaced ? ('replacedManual' as const) : ('updated' as const);
    });
  } catch (e) {
    // Two syncs created the same booking's row at once: the other one won, so run again as an update.
    if (isUnique(e) && attempt === 0) return syncWarranty(bookingId, 1);
    throw e;
  }
}

/** Every booking whose COMPLETED commissioning is not yet reflected in its warranty. */
export async function syncAllWarranties(): Promise<SyncResult> {
  const rows = await prisma.commissioning.findMany({
    where: { status: 'COMPLETED' },
    select: { id: true, bookingId: true, chargerId: true, booking: { select: { warranty: { select: { source: true, commissioningId: true, chargerId: true } } } } },
  });
  // Also rows made before the charger ID was kept on the warranty (filled in once, audited as warranty.update).
  const stale = (r: (typeof rows)[number]) => {
    const w = r.booking.warranty;
    return w?.source !== 'COMMISSIONING' || w.commissioningId !== r.id || w.chargerId !== (r.chargerId?.trim() || null);
  };
  const todo = [...new Set(rows.filter(stale).map((r) => r.bookingId))];
  const out: SyncResult = { checked: rows.length, created: 0, replacedManual: 0, updated: 0, failed: 0 };
  for (const bookingId of todo) {
    try {
      const r = await syncWarranty(bookingId);
      if (r === 'created' || r === 'replacedManual' || r === 'updated') out[r]++;
    } catch (e) {
      out.failed++;
      console.error('[warranty] sync failed for booking', bookingId, e instanceof Error ? e.message : e);
    }
  }
  return out;
}
