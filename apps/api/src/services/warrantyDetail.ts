/**
 * Step 7b: one booking's warranty for the side panel (staff) and the dealer portal, and the manual entry.
 * Bookings, stages and Zoho documents are only read. Every warranty write is audited.
 */
import type { Request } from 'express';
import { prisma, unscoped } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { canSeePii, maskPii } from './pii.js';
import { isoDay, istDay, parseDay, warrantyEndDate, warrantyState } from './warranty.js';
import { warrantyContext } from './warrantyList.js';

const HIDDEN = '••• hidden •••';
const TIMELINE_ACTIONS = ['warranty.create', 'warranty.update', 'warranty.replace_manual', 'warranty.manual_set'];

export async function warrantyDetail(req: Request, bookingId: string, opts: { dealerView?: boolean } = {}) {
  const ctx = await warrantyContext();
  const b = await prisma.booking.findUniqueOrThrow({
    where: { id: bookingId },
    select: {
      id: true, publicId: true, oemBookingId: true, caseId: true, status: true, createdAt: true, carModel: true,
      customerName: true, phone: true, email: true, address: true, city: true, state: true, pincode: true,
      oem: { select: { id: true, name: true, code: true } },
      dealer: { select: { id: true, name: true, dealerCode: true, city: true, gstin: true } },
      chargerSku: { select: { id: true, skuCode: true, modelName: true, chargerType: true, connectors: true, warrantyPeriodDays: true, warrantyInclusions: true, warrantyExclusions: true } },
      stages: { select: { id: true, stage: true, status: true, paidAt: true, amountPaise: true }, orderBy: { stage: 'asc' } },
      warranty: true,
      commissionings: { where: { status: 'COMPLETED' }, select: { id: true, reportNumber: true, completedAt: true, warrantyStartDate: true, chargerSerial: true, chargerId: true }, orderBy: { completedAt: 'desc' }, take: 1 },
    },
  });
  if (b.status === 'CANCELLED') throw new HttpError(404, 'BOOKING_NOT_FOUND', 'No warranty for a cancelled booking');
  const invoices = await prisma.zohoDocument.findMany({
    where: { type: 'INVOICE', bookingStage: { bookingId: b.id } },
    select: { id: true, zohoNumber: true, status: true, bookingStageId: true, pdfPath: true, amountPaise: true },
    orderBy: { createdAt: 'asc' },
  });
  const w = b.warranty;
  const pii = canSeePii(req);
  const masked = maskPii(req, { phone: b.phone, email: b.email, address: b.address, pincode: b.pincode });
  const commissioning = b.commissionings[0] ?? null;
  const duplicates = w?.chargerId ? await sameChargerElsewhere(w.chargerId, b.id) : { bookings: [], hidden: 0 };

  // Timeline: commissioned, warranty started, then every warranty change (who and when; the dealer view has no actor).
  const logs = w
    ? await prisma.auditLog.findMany({ where: { entityType: 'warranty', entityId: w.id, action: { in: TIMELINE_ACTIONS } }, orderBy: { createdAt: 'asc' }, select: { id: true, action: true, createdAt: true, before: true, after: true, actorId: true } })
    : [];
  const actors = new Map((await prisma.user.findMany({ where: { id: { in: logs.map((l) => l.actorId).filter((x): x is string => !!x) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const timeline = [
    ...(commissioning?.completedAt ? [{ at: commissioning.completedAt.toISOString(), kind: 'COMMISSIONED', text: `Commissioned${commissioning.reportNumber ? `, report ${commissioning.reportNumber}` : ''}`, by: null as string | null }] : []),
    ...(w ? [{ at: `${isoDay(w.startDate)}T00:00:00+05:30`, kind: 'WARRANTY_STARTED', text: `Warranty started (${w.warrantyPeriodDays} days, until ${isoDay(w.endDate)})`, by: null as string | null }] : []),
    ...logs.map((l) => {
      const after = (l.after ?? {}) as { commissionedOn?: string; serialNumber?: string | null };
      const before = (l.before ?? {}) as { commissionedOn?: string };
      const text =
        l.action === 'warranty.manual_set'
          ? `Manual entry: commissioned on ${after.commissionedOn}${before.commissionedOn ? ` (was ${before.commissionedOn})` : ''}`
          : l.action === 'warranty.replace_manual'
            ? `Manual date replaced by the commissioning date ${after.commissionedOn}`
            : l.action === 'warranty.update'
              ? `Updated from the commissioning: ${after.commissionedOn}`
              : 'Warranty record created from the commissioning';
      return { at: l.createdAt.toISOString(), kind: l.action, text, by: opts.dealerView ? null : l.actorId ? (actors.get(l.actorId) ?? 'User') : 'System' };
    }),
  ].sort((x, y) => x.at.localeCompare(y.at));

  return {
    booking: {
      id: b.id, publicId: b.publicId, oemBookingId: b.oemBookingId, caseId: b.caseId, createdAt: b.createdAt.toISOString(), carModel: b.carModel,
      customer: {
        name: b.customerName && !pii ? HIDDEN : b.customerName,
        city: b.city && !pii ? HIDDEN : b.city,
        state: b.state,
        ...masked,
      },
      oem: b.oem,
      dealer: { id: b.dealer.id, name: b.dealer.name, code: b.dealer.dealerCode, city: b.dealer.city, gstin: b.dealer.gstin },
    },
    sku: {
      id: b.chargerSku.id, code: b.chargerSku.skuCode, name: b.chargerSku.modelName, chargerType: b.chargerSku.chargerType,
      connectors: (Array.isArray(b.chargerSku.connectors) ? b.chargerSku.connectors : []) as { standard: string; type: string }[], currentWarrantyDays: b.chargerSku.warrantyPeriodDays,
      inclusions: b.chargerSku.warrantyInclusions, exclusions: b.chargerSku.warrantyExclusions,
    },
    warranty: w
      ? {
          id: w.publicId, source: w.source, serialNumber: w.serialNumber, chargerId: w.chargerId, commissionedOn: isoDay(w.commissionedOn), startDate: isoDay(w.startDate), endDate: isoDay(w.endDate),
          warrantyDays: w.warrantyPeriodDays, ...warrantyState(w, ctx.today, ctx.soonDays),
        }
      : { ...warrantyState(null, ctx.today, ctx.soonDays) },
    commissioning: commissioning ? { reportNumber: commissioning.reportNumber, completedAt: commissioning.completedAt?.toISOString() ?? null, warrantyStartDate: commissioning.warrantyStartDate ? isoDay(commissioning.warrantyStartDate) : null, serial: commissioning.chargerSerial, chargerId: commissioning.chargerId } : null,
    /** Other bookings with the same charger ID: a warning, never a block. `hidden` = ones outside the user's access. */
    duplicateCharger: duplicates,
    /** Manual entry is possible only while no commissioning has set the date. */
    manualAllowed: !commissioning && w?.source !== 'COMMISSIONING',
    stages: b.stages.map((s) => ({
      stage: s.stage, status: s.status, paidAt: s.paidAt?.toISOString() ?? null, amountPaise: Number(s.amountPaise),
      invoices: invoices.filter((i) => i.bookingStageId === s.id).map((i) => ({ id: i.id, number: i.zohoNumber, status: i.status, hasPdf: !!i.pdfPath, amountPaise: Number(i.amountPaise) })),
    })),
    timeline,
    expiringSoonDays: ctx.soonDays,
  };
}

/**
 * Manual commissioning date (and optional serial) for a booking the commissioning app has not covered.
 * The date may not be in the future (IST) or before the booking date. Refused once a commissioning sets it.
 */
/** Other (not cancelled) bookings whose warranty has this charger ID; ones the user may not see are only counted. */
export async function sameChargerElsewhere(chargerId: string, bookingId: string) {
  const where = { chargerId: { equals: chargerId, mode: 'insensitive' as const }, bookingId: { not: bookingId }, booking: { status: { not: 'CANCELLED' as const } } };
  const [visible, total] = await Promise.all([
    prisma.warranty.findMany({ where, select: { booking: { select: { oemBookingId: true, publicId: true } } }, take: 10 }),
    unscoped(() => prisma.warranty.count({ where })),
  ]);
  return { bookings: visible.map((v) => v.booking), hidden: Math.max(0, total - visible.length) };
}

export async function setManualWarranty(req: Request, bookingId: string, input: { commissionedOn: string; serialNumber?: string | null; chargerId?: string | null }) {
  const user = req.user!;
  const day = parseDay(input.commissionedOn);
  const serial = input.serialNumber?.trim() ? input.serialNumber.trim().toUpperCase() : null;
  const chargerId = input.chargerId?.trim() ? input.chargerId.trim() : null;
  return prisma.$transaction(async (tx) => {
    const b = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { id: true, status: true, createdAt: true, oemId: true, dealerId: true, chargerSkuId: true, chargerSku: { select: { warrantyPeriodDays: true } } } });
    if (b.status === 'CANCELLED') throw new HttpError(409, 'BOOKING_CANCELLED', 'This booking is cancelled');
    if (day > istDay()) throw new HttpError(422, 'DATE_IN_FUTURE', 'The commissioning date cannot be in the future');
    if (day < istDay(b.createdAt)) throw new HttpError(422, 'DATE_BEFORE_BOOKING', `The commissioning date cannot be before the booking date (${isoDay(istDay(b.createdAt))})`);
    const done = await tx.commissioning.count({ where: { bookingId, status: 'COMPLETED' } });
    const existing = await tx.warranty.findUnique({ where: { bookingId } });
    if (done || existing?.source === 'COMMISSIONING') {
      throw new HttpError(409, 'WARRANTY_FROM_COMMISSIONING', 'The commissioning app has recorded this charger; its date and serial cannot be changed here');
    }
    // The period snapshot is taken once, when the warranty first starts.
    const days = existing?.warrantyPeriodDays ?? b.chargerSku.warrantyPeriodDays;
    const data = { source: 'MANUAL' as const, commissioningId: null, serialNumber: serial, chargerId, commissionedOn: day, startDate: day, endDate: warrantyEndDate(day, days), updatedById: user.id };
    const w = existing
      ? await tx.warranty.update({ where: { id: existing.id }, data })
      : await tx.warranty.create({ data: { ...data, bookingId, oemId: b.oemId, dealerId: b.dealerId, chargerSkuId: b.chargerSkuId, warrantyPeriodDays: days, createdById: user.id } });
    const v = (x: { commissionedOn: Date; endDate: Date; serialNumber: string | null; chargerId: string | null; warrantyPeriodDays: number }) => ({ commissionedOn: isoDay(x.commissionedOn), endDate: isoDay(x.endDate), serialNumber: x.serialNumber, chargerId: x.chargerId, warrantyPeriodDays: x.warrantyPeriodDays });
    await tx.auditLog.create({
      data: { actorId: user.id, actorRole: user.role, action: 'warranty.manual_set', entityType: 'warranty', entityId: w.id, before: existing ? v(existing) : undefined, after: { ...v(w), source: 'MANUAL', bookingId }, ip: req.ip ?? null },
    });
    return w;
  });
}

/**
 * The warranty block on Booking Detail (staff and dealer portal): the commissioned charger ID, serial, dates and
 * status. null when the user lacks warranty.view; `{ status: 'NOT_STARTED' }` before commissioning.
 */
export async function bookingWarrantySummary(req: Request, bookingId: string) {
  if (!req.permissions?.has('warranty.view')) return null;
  const [w, ctx] = await Promise.all([prisma.warranty.findUnique({ where: { bookingId } }), warrantyContext()]);
  const st = warrantyState(w, ctx.today, ctx.soonDays);
  if (!w) return { ...st, chargerId: null, serialNumber: null, source: null, commissionedOn: null, startDate: null, endDate: null, warrantyDays: null, duplicateCharger: null };
  return {
    ...st,
    chargerId: w.chargerId,
    serialNumber: w.serialNumber,
    source: w.source,
    commissionedOn: isoDay(w.commissionedOn),
    startDate: isoDay(w.startDate),
    endDate: isoDay(w.endDate),
    warrantyDays: w.warrantyPeriodDays,
    duplicateCharger: w.chargerId ? await sameChargerElsewhere(w.chargerId, bookingId) : null,
  };
}
