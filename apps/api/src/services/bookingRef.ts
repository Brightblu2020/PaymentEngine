import type { Prisma } from '@prisma/client';
import type { Request } from 'express';
import { prisma, unscoped } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { assertOemAllowed, getOemScope } from './oemScope.js';

type Db = Prisma.TransactionClient | typeof prisma;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const BOOKING_PUBLIC_ID_RE = /^BK-\d{2}-\d{6,}$/i;

/**
 * Finds a booking by any of its references: internal uuid, public_id (BK-26-000123) or the OEM's
 * booking ID. An OEM booking ID used by more than one OEM gives 409 AMBIGUOUS_BOOKING_ID.
 * Returns the booking's uuid and display references; callers use `id` for every query.
 */
export async function resolveBooking(ref: string, db: Db = prisma, opts: { oemId?: string; oemIds?: string[] | null } = {}) {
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
  const rows = await db.booking.findMany({ where: { oemBookingId: v.toUpperCase(), ...(opts.oemId ? { oemId: opts.oemId } : opts.oemIds ? { oemId: { in: opts.oemIds } } : {}) }, select: { ...select, oem: { select: { name: true } } }, take: 10 });
  if (rows.length === 0) throw new HttpError(404, 'NOT_FOUND', 'Booking not found');
  if (rows.length > 1) {
    throw new HttpError(409, 'AMBIGUOUS_BOOKING_ID', `Booking ID ${v.toUpperCase()} exists for more than one OEM. Use the booking reference (BK-…).`, {
      candidates: rows.map((r) => ({ publicId: r.publicId, oem: r.oem.name })),
    });
  }
  const { oem: _oem, ...b } = rows[0]!;
  return b;
}

/** The single OEM new bookings default to when none is given: the only ACTIVE OEM (among `allowed`, if restricted). */
export async function defaultOemId(db: Db = prisma, allowed: string[] | null = null) {
  const active = await db.oem.findMany({ where: { status: 'ACTIVE', ...(allowed ? { id: { in: allowed } } : {}) }, select: { id: true }, take: 2 });
  if (active.length !== 1) throw new HttpError(422, 'OEM_REQUIRED', active.length ? 'Select the OEM for this booking' : 'No active OEM. An Admin must unlock one first.');
  return active[0]!.id;
}

/** resolveBooking for a staff request: only among the user's allowed OEMs, and 403 outside them. */
export async function resolveBookingFor(req: Request, ref: string, db: Db = prisma) {
  const scope = await getOemScope(req);
  // Looked up without the OEM scope so a booking of another OEM gives 403 OEM_FORBIDDEN, not 404.
  const b = await unscoped(() => resolveBooking(ref, db, { oemIds: scope.allowed }));
  assertOemAllowed(scope, b.oemId);
  return b;
}

/** 403 unless the record's booking belongs to an OEM the user may access. */
export async function assertBookingAccess(req: Request, bookingId: string, db: Db = prisma) {
  const b = await unscoped(() => db.booking.findUnique({ where: { id: bookingId }, select: { oemId: true } }));
  if (b) assertOemAllowed(await getOemScope(req), b.oemId);
}

/** 403 unless the record (by id) belongs to an OEM the user may access. Missing records pass (the route 404s). */
export async function assertAccessTo(req: Request, kind: 'request' | 'payment' | 'refund' | 'invoice' | 'commissioning', id: string) {
  const viaStage = { select: { booking: { select: { oemId: true } } } } as const;
  // Unscoped lookup: the point is to tell "another OEM" (403) from "missing" (404).
  const oemId = await unscoped(async (): Promise<string | undefined> => {
    if (kind === 'request') return (await prisma.paymentRequest.findUnique({ where: { id }, select: { bookingStage: viaStage } }))?.bookingStage.booking.oemId;
    // A bulk payment has no stage: its allocations give the OEM (one batch = one OEM).
    const paymentOem = (p: { bookingStage: { booking: { oemId: string } } | null; allocations: { bookingStage: { booking: { oemId: string } } }[] } | null | undefined) =>
      p?.bookingStage?.booking.oemId ?? p?.allocations[0]?.bookingStage.booking.oemId;
    const paymentSel = { bookingStage: viaStage, allocations: { take: 1, select: { bookingStage: viaStage } } } as const;
    if (kind === 'payment') return paymentOem(await prisma.payment.findUnique({ where: { id }, select: paymentSel }));
    if (kind === 'refund') return paymentOem((await prisma.refund.findUnique({ where: { id }, select: { payment: { select: paymentSel } } }))?.payment);
    if (kind === 'invoice') return (await prisma.zohoDocument.findUnique({ where: { id }, select: { oemId: true } }))?.oemId;
    return (await prisma.commissioning.findUnique({ where: { id }, select: { booking: { select: { oemId: true } } } }))?.booking.oemId;
  });
  if (oemId) assertOemAllowed(await getOemScope(req), oemId);
}
