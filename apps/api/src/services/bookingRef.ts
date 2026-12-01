import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';

type Db = Prisma.TransactionClient | typeof prisma;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const BOOKING_PUBLIC_ID_RE = /^BK-\d{2}-\d{6,}$/i;

/**
 * Finds a booking by any of its references: internal uuid, public_id (BK-26-000123) or the OEM's
 * booking ID. An OEM booking ID used by more than one OEM gives 409 AMBIGUOUS_BOOKING_ID.
 * Returns the booking's uuid and display references; callers use `id` for every query.
 */
export async function resolveBooking(ref: string, db: Db = prisma, opts: { oemId?: string } = {}) {
  const v = ref.trim();
  const select = { id: true, publicId: true, oemBookingId: true, oemId: true } as const;
  if (UUID_RE.test(v)) {
    const b = await db.booking.findUnique({ where: { id: v }, select });
    if (b) return b;
  }
  if (BOOKING_PUBLIC_ID_RE.test(v)) {
    const b = await db.booking.findUnique({ where: { publicId: v.toUpperCase() }, select });
    if (b) return b;
  }
  const rows = await db.booking.findMany({ where: { oemBookingId: v.toUpperCase(), ...(opts.oemId ? { oemId: opts.oemId } : {}) }, select: { ...select, oem: { select: { name: true } } }, take: 10 });
  if (rows.length === 0) throw new HttpError(404, 'NOT_FOUND', 'Booking not found');
  if (rows.length > 1) {
    throw new HttpError(409, 'AMBIGUOUS_BOOKING_ID', `Booking ID ${v.toUpperCase()} exists for more than one OEM. Use the booking reference (BK-…).`, {
      candidates: rows.map((r) => ({ publicId: r.publicId, oem: r.oem.name })),
    });
  }
  const { oem: _oem, ...b } = rows[0]!;
  return b;
}

/** The single OEM new bookings default to when none is given: the only ACTIVE OEM. */
export async function defaultOemId(db: Db = prisma) {
  const active = await db.oem.findMany({ where: { status: 'ACTIVE' }, select: { id: true }, take: 2 });
  if (active.length !== 1) throw new HttpError(422, 'OEM_REQUIRED', active.length ? 'Select the OEM for this booking' : 'No active OEM. An Admin must unlock one first.');
  return active[0]!.id;
}
