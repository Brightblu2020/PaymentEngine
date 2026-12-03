import { INVOICE_OF_ALLOCATION, invoiceLabel } from './invoices.js';
import { Prisma, type FollowUpType, type Role } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { resolveBooking } from './bookingRef.js';
import { scopeSql, scopeWhere } from './oemScope.js';
import { HttpError } from '../lib/errors.js';
import { toPaise } from '../lib/money.js';

export const DuesFilters = z
  .object({
    q: z.string().trim().max(100).optional(),
    stage: z.enum(['SURVEY', 'INSTALLATION_KIT']).optional(),
    ageing: z.enum(['0-7', '8-15', '16-30', '30+']).optional(),
    hasPending: z.enum(['true', 'false']).optional(),
    dealerId: z.string().uuid().optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
  })
  .strict();
export type DuesFilters = z.infer<typeof DuesFilters>;

type Num = bigint | number | null;
const n = (v: Num) => (v == null ? 0 : Number(v));

export type DuesRow = {
  dealerId: string;
  dealerName: string;
  dealerCode: string;
  oemName: string;
  city: string | null;
  active: boolean;
  openRequests: number;
  surveyPendingPaise: number;
  kitPendingPaise: number;
  totalPendingPaise: number;
  oldestPendingDays: number | null;
  age0to7Paise: number;
  age8to15Paise: number;
  age16to30Paise: number;
  age30plusPaise: number;
  kitUnlockedNotRequested: number;
  followUps: number;
  lastFollowUpAt: string | null;
  lastFollowUpType: string | null;
  lastPaymentAt: string | null;
  lastPaymentPaise: number | null;
  collectedThisMonthPaise: number;
};

const AGE_COLUMN = { '0-7': 'b0_7', '8-15': 'b8_15', '16-30': 'b16_30', '30+': 'b30p' } as const;

/**
 * One row per dealer, aggregated in SQL. Pending = payment requests in status SENT (not paid, not
 * cancelled); amount = the request total as saved (GST included). Age = days since the request was
 * created (a resend does not reset it). Ageing buckets: 0-7, 8-15, 16-30, 30+ days.
 */
export async function dealerDues(f: DuesFilters, opts: { limit?: number; offset?: number; now?: Date; oemIds?: string[] | null } = {}) {
  const now = opts.now ?? new Date();
  // OEM scope: only bookings of these OEMs count; only dealers linked to one of them are listed.
  const oemIds = opts.oemIds ?? null;
  const bScope = scopeSql(oemIds, 'b.oem_id');
  const limit = opts.limit ?? 20;
  const offset = opts.offset ?? (f.page - 1) * limit;
  const stageCond = f.stage ? Prisma.sql`AND bs.stage = ${f.stage}::"StageType"` : Prisma.empty;
  const where: Prisma.Sql[] = [Prisma.sql`(d.active OR coalesce(a.total, 0) > 0)`];
  if (f.q) where.push(Prisma.sql`(d.name ILIKE ${`%${f.q}%`} OR d.dealer_code ILIKE ${`%${f.q}%`} OR d.city ILIKE ${`%${f.q}%`})`);
  if (f.hasPending === 'true') where.push(Prisma.sql`coalesce(a.total, 0) > 0`);
  if (f.hasPending === 'false') where.push(Prisma.sql`coalesce(a.total, 0) = 0`);
  if (f.ageing) where.push(Prisma.sql`coalesce(${Prisma.raw(`a.${AGE_COLUMN[f.ageing]}`)}, 0) > 0`);
  if (f.dealerId) where.push(Prisma.sql`d.id = ${f.dealerId}::uuid`);
  if (oemIds) where.push(Prisma.sql`d.oem_id = ANY(${oemIds}::uuid[])`);

  const rows = await prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    WITH t AS (
      SELECT ${now}::timestamptz AS t1,
             (date_trunc('month', ${now}::timestamptz AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata') AS m0
    ),
    open_req AS (
      SELECT b.dealer_id, bs.stage, pr.amount_paise, floor(extract(epoch FROM (t.t1 - pr.created_at)) / 86400)::int AS age
      FROM payment_requests pr
      JOIN booking_stages bs ON bs.id = pr.booking_stage_id
      JOIN bookings b ON b.id = bs.booking_id, t
      WHERE pr.status = 'SENT' AND ${bScope} ${stageCond}
    ),
    a AS (
      SELECT dealer_id,
        count(*) AS open_n,
        coalesce(sum(amount_paise) FILTER (WHERE stage = 'SURVEY'), 0) AS survey,
        coalesce(sum(amount_paise) FILTER (WHERE stage = 'INSTALLATION_KIT'), 0) AS kit,
        coalesce(sum(amount_paise), 0) AS total,
        max(age) AS oldest,
        coalesce(sum(amount_paise) FILTER (WHERE age <= 7), 0) AS b0_7,
        coalesce(sum(amount_paise) FILTER (WHERE age BETWEEN 8 AND 15), 0) AS b8_15,
        coalesce(sum(amount_paise) FILTER (WHERE age BETWEEN 16 AND 30), 0) AS b16_30,
        coalesce(sum(amount_paise) FILTER (WHERE age > 30), 0) AS b30p
      FROM open_req GROUP BY dealer_id
    ),
    ku AS (
      SELECT b.dealer_id, count(*) AS n
      FROM booking_stages bs JOIN bookings b ON b.id = bs.booking_id
      WHERE bs.stage = 'INSTALLATION_KIT' AND bs.status = 'KIT_PAYMENT_PENDING' AND ${bScope}
        AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.booking_stage_id = bs.id AND pr.status IN ('CREATED', 'SENT'))
      GROUP BY b.dealer_id
    ),
    fu AS (
      SELECT f.dealer_id, count(*) AS n, max(f.created_at) AS last_at,
             (array_agg(f.type::text ORDER BY f.created_at DESC))[1] AS last_type
      FROM follow_ups f LEFT JOIN bookings b ON b.id = f.booking_id
      WHERE ${oemIds ? Prisma.sql`(f.booking_id IS NULL OR ${bScope})` : Prisma.sql`TRUE`}
      GROUP BY f.dealer_id
    ),
    -- Money per paid request (allocation), so a bulk payment counts for each of its bookings.
    lp AS (
      SELECT DISTINCT ON (b.dealer_id) b.dealer_id, p.captured_at, pa.amount_paise
      FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id JOIN booking_stages bs ON bs.id = pa.booking_stage_id JOIN bookings b ON b.id = bs.booking_id
      WHERE p.status <> 'FAILED' AND p.captured_at IS NOT NULL AND ${bScope}
      ORDER BY b.dealer_id, p.captured_at DESC
    ),
    mc AS (
      SELECT b.dealer_id, coalesce(sum(pa.amount_paise), 0) AS amt
      FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id JOIN booking_stages bs ON bs.id = pa.booking_stage_id JOIN bookings b ON b.id = bs.booking_id, t
      WHERE p.status <> 'FAILED' AND p.captured_at >= t.m0 AND p.captured_at <= t.t1 AND ${bScope}
      GROUP BY b.dealer_id
    )
    SELECT d.id, d.name, d.dealer_code, (SELECT o.name FROM oems o WHERE o.id = d.oem_id) AS oem_name, d.city, d.active,
      coalesce(a.open_n, 0) AS open_n, coalesce(a.survey, 0) AS survey, coalesce(a.kit, 0) AS kit, coalesce(a.total, 0) AS total,
      a.oldest, coalesce(a.b0_7, 0) AS b0_7, coalesce(a.b8_15, 0) AS b8_15, coalesce(a.b16_30, 0) AS b16_30, coalesce(a.b30p, 0) AS b30p,
      coalesce(ku.n, 0) AS ku_n, coalesce(fu.n, 0) AS fu_n, fu.last_at AS fu_last_at, fu.last_type AS fu_last_type,
      lp.captured_at AS lp_at, lp.amount_paise AS lp_amt, coalesce(mc.amt, 0) AS month_amt,
      count(*) OVER () AS total_rows,
      sum(coalesce(a.open_n, 0)) OVER () AS t_open, sum(coalesce(a.survey, 0)) OVER () AS t_survey, sum(coalesce(a.kit, 0)) OVER () AS t_kit,
      sum(coalesce(a.total, 0)) OVER () AS t_total, sum(coalesce(a.b0_7, 0)) OVER () AS t_b0_7, sum(coalesce(a.b8_15, 0)) OVER () AS t_b8_15,
      sum(coalesce(a.b16_30, 0)) OVER () AS t_b16_30, sum(coalesce(a.b30p, 0)) OVER () AS t_b30p, sum(coalesce(ku.n, 0)) OVER () AS t_ku,
      sum(coalesce(fu.n, 0)) OVER () AS t_fu, sum(coalesce(mc.amt, 0)) OVER () AS t_month
    FROM dealers d
    LEFT JOIN a ON a.dealer_id = d.id
    LEFT JOIN ku ON ku.dealer_id = d.id
    LEFT JOIN fu ON fu.dealer_id = d.id
    LEFT JOIN lp ON lp.dealer_id = d.id
    LEFT JOIN mc ON mc.dealer_id = d.id
    WHERE ${Prisma.join(where, ' AND ')}
    ORDER BY coalesce(a.total, 0) DESC, d.name ASC
    LIMIT ${limit} OFFSET ${offset}`);

  const items: DuesRow[] = rows.map((r) => ({
    dealerId: String(r.id),
    dealerName: String(r.name),
    dealerCode: String(r.dealer_code ?? ''),
    oemName: String(r.oem_name ?? ''),
    city: (r.city as string | null) ?? null,
    active: Boolean(r.active),
    openRequests: n(r.open_n as Num),
    surveyPendingPaise: n(r.survey as Num),
    kitPendingPaise: n(r.kit as Num),
    totalPendingPaise: n(r.total as Num),
    oldestPendingDays: r.oldest == null ? null : n(r.oldest as Num),
    age0to7Paise: n(r.b0_7 as Num),
    age8to15Paise: n(r.b8_15 as Num),
    age16to30Paise: n(r.b16_30 as Num),
    age30plusPaise: n(r.b30p as Num),
    kitUnlockedNotRequested: n(r.ku_n as Num),
    followUps: n(r.fu_n as Num),
    lastFollowUpAt: r.fu_last_at ? (r.fu_last_at as Date).toISOString() : null,
    lastFollowUpType: (r.fu_last_type as string | null) ?? null,
    lastPaymentAt: r.lp_at ? (r.lp_at as Date).toISOString() : null,
    lastPaymentPaise: r.lp_amt == null ? null : n(r.lp_amt as Num),
    collectedThisMonthPaise: n(r.month_amt as Num),
  }));
  const first = rows[0] ?? {};
  const t = (k: string) => n((first as Record<string, Num>)[k] ?? 0);
  return {
    total: t('total_rows'),
    totals: {
      openRequests: t('t_open'),
      surveyPendingPaise: t('t_survey'),
      kitPendingPaise: t('t_kit'),
      totalPendingPaise: t('t_total'),
      age0to7Paise: t('t_b0_7'),
      age8to15Paise: t('t_b8_15'),
      age16to30Paise: t('t_b16_30'),
      age30plusPaise: t('t_b30p'),
      kitUnlockedNotRequested: t('t_ku'),
      followUps: t('t_fu'),
      collectedThisMonthPaise: t('t_month'),
    },
    items,
  };
}

/** Drill-down for one dealer. */
export async function dealerDuesDetail(dealerId: string, oemIds: string[] | null = null) {
  const dealer = await prisma.dealer.findUnique({ where: { id: dealerId }, include: { oem: { select: { name: true } } } });
  if (!dealer) throw new HttpError(404, 'NOT_FOUND', 'Dealer not found');
  const [summary, pending, followUps, payments] = await Promise.all([
    dealerDues({ dealerId, page: 1 }, { limit: 1, oemIds }),
    prisma.paymentRequest.findMany({
      where: { status: 'SENT', bookingStage: { booking: { dealerId, ...scopeWhere.booking(oemIds) } } },
      orderBy: { createdAt: 'asc' },
      include: { zohoDocuments: { where: { type: 'QUOTE' }, orderBy: { createdAt: 'desc' }, take: 1, select: { zohoNumber: true } }, bookingStage: { include: { booking: { select: { id: true, publicId: true, oemBookingId: true, customerName: true, chargerSku: { select: { skuCode: true, modelName: true } } } } } } },
    }),
    prisma.followUp.findMany({ where: { dealerId }, orderBy: { createdAt: 'desc' }, take: 50, include: { createdBy: { select: { name: true } } } }),
    // Paid requests (allocations): a bulk payment shows one row per booking it paid.
    prisma.paymentAllocation.findMany({
      where: { payment: { status: { not: 'FAILED' } }, bookingStage: { booking: { dealerId, ...scopeWhere.booking(oemIds) } } },
      orderBy: { payment: { capturedAt: 'desc' } },
      take: 10,
      include: { payment: true, bookingStage: { select: { stage: true, booking: { select: { publicId: true, oemBookingId: true } } } }, zohoDocuments: { ...INVOICE_OF_ALLOCATION, select: { zohoNumber: true, rawResponse: true } } },
    }),
  ]);
  const DAY = 86_400_000;
  return {
    dealer: { id: dealer.id, name: dealer.name, dealerCode: dealer.dealerCode, oemName: dealer.oem.name, gstin: dealer.gstin, emails: dealer.emails, phone: dealer.phone, city: dealer.city, state: dealer.state, active: dealer.active },
    summary: summary.items[0] ?? null,
    pending: pending.map((r) => ({
      requestId: r.id,
      bookingId: r.bookingStage.booking.oemBookingId,
      publicId: r.bookingStage.booking.publicId,
      customerName: r.bookingStage.booking.customerName,
      chargerSku: r.bookingStage.booking.chargerSku,
      stage: r.bookingStage.stage,
      amountPaise: toPaise(r.amountPaise),
      createdAt: r.createdAt,
      lastSentAt: r.lastSentAt,
      sendCount: r.sendCount,
      quoteNumber: r.zohoDocuments[0]?.zohoNumber ?? null,
      ageDays: Math.floor((Date.now() - r.createdAt.getTime()) / DAY),
    })),
    followUps: followUps.map((f) => ({
      id: f.id,
      type: f.type,
      note: f.note,
      bookingId: f.bookingId,
      nextFollowUpDate: f.nextFollowUpDate ? f.nextFollowUpDate.toISOString().slice(0, 10) : null,
      createdAt: f.createdAt,
      createdBy: f.createdBy?.name ?? 'System',
    })),
    payments: payments.map((a) => ({
      id: a.paymentId,
      allocationId: a.id,
      razorpayPaymentId: a.payment.razorpayPaymentId,
      bookingId: a.bookingStage.booking.oemBookingId,
      publicId: a.bookingStage.booking.publicId,
      stage: a.bookingStage.stage,
      amountPaise: toPaise(a.amountPaise),
      capturedAt: a.payment.capturedAt,
      invoiceNumber: a.zohoDocuments[0] ? invoiceLabel(a.zohoDocuments[0]) : null,
    })),
  };
}

export const FollowUpBody = z
  .object({
    dealerId: z.string().uuid(),
    bookingId: z.string().trim().min(1).max(40).optional().nullable(),
    paymentRequestId: z.string().uuid().optional().nullable(),
    // RESEND rows are written by the system on every resend, not by hand.
    type: z.enum(['CALL', 'WHATSAPP', 'EMAIL', 'VISIT']),
    note: z.string().trim().min(3, 'Write a short note').max(1000),
    nextFollowUpDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .nullable(),
  })
  .strict();

/** Writes a follow-up and its audit entry. Used by POST /follow-ups and by every resend (type RESEND). */
export async function logFollowUp(
  input: { dealerId: string; bookingId?: string | null; paymentRequestId?: string | null; type: FollowUpType; note?: string | null; nextFollowUpDate?: string | null },
  actor: { id: string; role: Role } | null,
  ip?: string | null,
  db: Prisma.TransactionClient | typeof prisma = prisma,
) {
  const dealer = await db.dealer.findUnique({ where: { id: input.dealerId }, select: { id: true } });
  if (!dealer) throw new HttpError(422, 'INVALID_DEALER', 'Dealer not found');
  let bookingUuid: string | null = null;
  if (input.bookingId) {
    // Accepts the booking's uuid, public_id or OEM booking ID.
    const ref = await resolveBooking(input.bookingId, db).catch(() => null);
    const b = ref && (await db.booking.findUnique({ where: { id: ref.id }, select: { id: true, dealerId: true } }));
    if (!b || b.dealerId !== input.dealerId) throw new HttpError(422, 'INVALID_BOOKING', 'Booking not found for this dealer');
    bookingUuid = b.id;
  }
  const f = await db.followUp.create({
    data: {
      dealerId: input.dealerId,
      bookingId: bookingUuid,
      paymentRequestId: input.paymentRequestId ?? null,
      type: input.type,
      note: input.note ?? null,
      nextFollowUpDate: input.nextFollowUpDate ? new Date(`${input.nextFollowUpDate}T00:00:00Z`) : null,
      createdById: actor?.id ?? null,
    },
  });
  await db.auditLog.create({
    data: {
      actorId: actor?.id ?? null,
      actorRole: actor?.role ?? null,
      action: 'FOLLOW_UP_LOGGED',
      entityType: 'follow_up',
      entityId: f.id,
      after: { dealerId: f.dealerId, bookingId: f.bookingId, paymentRequestId: f.paymentRequestId, type: f.type, note: f.note, nextFollowUpDate: input.nextFollowUpDate ?? null },
      ip: ip ?? null,
    },
  });
  return f;
}
