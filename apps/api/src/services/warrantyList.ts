/**
 * Step 7b: Warranty Tracker queries. One row per booking that is not CANCELLED; a booking without a warranty row is
 * NOT_STARTED. Status and days left are worked out on read (IST, services/warranty.ts) and turned into end-date
 * conditions here, so filters, counts and paging stay in SQL. The central OEM / dealer scope (lib/db.ts) applies to
 * every query on bookings and warranties. Bookings are only read.
 */
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { addDays, getExpiringSoonDays, isoDay, istDay, isValidDay, parseDay, warrantyState, WARRANTY_STATUSES, type WarrantyStatus } from './warranty.js';

const Day = z.string().refine(isValidDay, 'Use a real date as YYYY-MM-DD');
export const WarrantyFilters = z
  .object({
    oemId: z.string().uuid().optional(),
    dealerId: z.string().uuid().optional(),
    skuId: z.string().uuid().optional(),
    status: z.enum(WARRANTY_STATUSES as [WarrantyStatus, ...WarrantyStatus[]]).optional(),
    startFrom: Day.optional(),
    startTo: Day.optional(),
    endFrom: Day.optional(),
    endTo: Day.optional(),
    /** Started warranties whose last day is within the next N days (today counted). */
    expiringWithin: z.coerce.number().int().min(1).max(3650).optional(),
    q: z.string().trim().min(1).max(80).optional(),
  })
  .strict();
export type WarrantyFilterInput = z.infer<typeof WarrantyFilters>;
export const WarrantyListQuery = WarrantyFilters.extend({ page: z.coerce.number().int().min(1).max(10_000).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(50) }).strict();

type Ctx = { today: Date; soonDays: number };
export async function warrantyContext(now = new Date()): Promise<Ctx> {
  return { today: istDay(now), soonDays: await getExpiringSoonDays() };
}

/** End-date condition for a status (today and the end day both count as days left). */
function endFor(status: Exclude<WarrantyStatus, 'NOT_STARTED'>, { today, soonDays }: Ctx): Prisma.DateTimeFilter {
  if (status === 'EXPIRED') return { lt: today };
  if (status === 'EXPIRING_SOON') return { gte: today, lte: addDays(today, soonDays - 1) };
  return { gte: addDays(today, soonDays) };
}

/** Filters that only a started warranty can match. */
const needsWarranty = (f: WarrantyFilterInput) => !!(f.startFrom || f.startTo || f.endFrom || f.endTo || f.expiringWithin);

/** The booking-level where for the list. `status` is passed separately so KPI counts can reuse the rest. */
export function warrantyWhere(f: WarrantyFilterInput, ctx: Ctx, status = f.status): Prisma.BookingWhereInput {
  const and: Prisma.BookingWhereInput[] = [{ status: { not: 'CANCELLED' } }];
  if (f.oemId) and.push({ oemId: f.oemId });
  if (f.dealerId) and.push({ dealerId: f.dealerId });
  if (f.skuId) and.push({ chargerSkuId: f.skuId });
  if (f.q) {
    const q = { contains: f.q, mode: 'insensitive' as const };
    and.push({ OR: [{ oemBookingId: q }, { publicId: q }, { customerName: q }, { dealer: { name: q } }, { warranty: { serialNumber: q } }, { warranty: { chargerId: q } }] });
  }
  if (status === 'NOT_STARTED') {
    if (needsWarranty(f)) return { id: { in: [] } };
    and.push({ warranty: null });
    return { AND: and };
  }
  const w: Prisma.WarrantyWhereInput[] = [];
  if (status) w.push({ endDate: endFor(status, ctx) });
  if (f.startFrom || f.startTo) w.push({ startDate: { ...(f.startFrom ? { gte: parseDay(f.startFrom) } : {}), ...(f.startTo ? { lte: parseDay(f.startTo) } : {}) } });
  if (f.endFrom || f.endTo) w.push({ endDate: { ...(f.endFrom ? { gte: parseDay(f.endFrom) } : {}), ...(f.endTo ? { lte: parseDay(f.endTo) } : {}) } });
  if (f.expiringWithin) w.push({ endDate: { gte: ctx.today, lte: addDays(ctx.today, f.expiringWithin - 1) } });
  if (w.length) and.push({ warranty: { is: { AND: w } } });
  return { AND: and };
}

const ROW_SELECT = {
  id: true,
  publicId: true,
  oemBookingId: true,
  customerName: true,
  city: true,
  createdAt: true,
  oem: { select: { id: true, name: true, code: true } },
  dealer: { select: { id: true, name: true, dealerCode: true } },
  chargerSku: { select: { id: true, skuCode: true, modelName: true } },
  warranty: { select: { publicId: true, serialNumber: true, chargerId: true, source: true, commissionedOn: true, startDate: true, endDate: true, warrantyPeriodDays: true } },
} satisfies Prisma.BookingSelect;
type RowSource = Prisma.BookingGetPayload<{ select: typeof ROW_SELECT }>;

export type WarrantyRow = {
  bookingId: string;
  publicId: string;
  oemBookingId: string;
  oem: { id: string; name: string; code: string };
  customerName: string | null;
  city: string | null;
  dealer: { id: string; name: string; code: string };
  sku: { id: string; code: string; name: string };
  warrantyId: string | null;
  serialNumber: string | null;
  chargerId: string | null;
  source: 'COMMISSIONING' | 'MANUAL' | null;
  commissionedOn: string | null;
  startDate: string | null;
  endDate: string | null;
  warrantyDays: number | null;
  status: WarrantyStatus;
  daysLeft: number | null;
  expiredDaysAgo: number | null;
  used: number | null;
  piiHidden?: boolean;
};

const HIDDEN = '••• hidden •••';
export function toRow(b: RowSource, ctx: Ctx, canSeePii: boolean): WarrantyRow {
  const w = b.warranty;
  const st = warrantyState(w, ctx.today, ctx.soonDays);
  return {
    bookingId: b.id,
    publicId: b.publicId,
    oemBookingId: b.oemBookingId,
    oem: b.oem,
    // Name and city follow the customer PII rule on this page (masked without customer_pii.view).
    customerName: b.customerName && !canSeePii ? HIDDEN : b.customerName,
    city: b.city && !canSeePii ? HIDDEN : b.city,
    dealer: { id: b.dealer.id, name: b.dealer.name, code: b.dealer.dealerCode },
    sku: { id: b.chargerSku.id, code: b.chargerSku.skuCode, name: b.chargerSku.modelName },
    warrantyId: w?.publicId ?? null,
    serialNumber: w?.serialNumber ?? null,
    chargerId: w?.chargerId ?? null,
    source: w?.source ?? null,
    commissionedOn: w ? isoDay(w.commissionedOn) : null,
    startDate: w ? isoDay(w.startDate) : null,
    endDate: w ? isoDay(w.endDate) : null,
    warrantyDays: w?.warrantyPeriodDays ?? null,
    ...st,
    ...(canSeePii ? {} : { piiHidden: true }),
  };
}

/**
 * Rows sorted by fewest days left first: started warranties by end date (expired first), then bookings that have
 * not started, newest first. Paged across both parts.
 */
export async function listWarrantyRows(f: WarrantyFilterInput, ctx: Ctx, canSeePii: boolean, skip: number, take: number): Promise<WarrantyRow[]> {
  const started: Prisma.BookingWhereInput = { AND: [warrantyWhere(f, ctx), { warranty: { isNot: null } }] };
  const notStarted: Prisma.BookingWhereInput = { AND: [warrantyWhere(f, ctx), { warranty: null }] };
  const startedCount = f.status === 'NOT_STARTED' ? 0 : await prisma.booking.count({ where: started });
  const out: RowSource[] = [];
  if (skip < startedCount) {
    out.push(...(await prisma.booking.findMany({ where: started, select: ROW_SELECT, orderBy: [{ warranty: { endDate: 'asc' } }, { publicId: 'asc' }], skip, take })));
  }
  const left = take - out.length;
  if (left > 0 && (!f.status || f.status === 'NOT_STARTED')) {
    out.push(...(await prisma.booking.findMany({ where: notStarted, select: ROW_SELECT, orderBy: [{ createdAt: 'desc' }, { publicId: 'asc' }], skip: Math.max(0, skip - startedCount), take: left })));
  }
  return out.map((b) => toRow(b, ctx, canSeePii));
}

export const countWarranties = (f: WarrantyFilterInput, ctx: Ctx) => prisma.booking.count({ where: warrantyWhere(f, ctx) });

/** KPI tiles: counts per status for the current filters (the status filter itself is ignored). */
export async function warrantyKpis(f: WarrantyFilterInput, ctx: Ctx): Promise<Record<WarrantyStatus, number>> {
  const counts = await Promise.all(WARRANTY_STATUSES.map((s) => prisma.booking.count({ where: warrantyWhere({ ...f, status: undefined }, ctx, s) })));
  return Object.fromEntries(WARRANTY_STATUSES.map((s, i) => [s, counts[i]!])) as Record<WarrantyStatus, number>;
}

export const STATUS_TEXT: Record<WarrantyStatus, string> = { ACTIVE: 'Active', EXPIRING_SOON: 'Expiring soon', EXPIRED: 'Expired', NOT_STARTED: 'Not started' };
