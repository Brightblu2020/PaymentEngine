import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { getOemScope, scopeSql, scopeWhere } from '../services/oemScope.js';
import { toPaise } from '../lib/money.js';
import { none, validate } from '../lib/validate.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
export const FOLLOW_UP_DAYS = 7;

/** Start of today and of this month in IST, returned as UTC Date objects. */
export function istBoundaries(now = new Date()) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const startOfDay = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_OFFSET_MS;
  const startOfMonth = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_OFFSET_MS;
  return { startOfDay: new Date(startOfDay), startOfMonth: new Date(startOfMonth) };
}

const requestInclude = {
  bookingStage: {
    select: {
      stage: true,
      status: true,
      paidAt: true,
      booking: {
        select: { publicId: true, oemBookingId: true, oem: { select: { name: true, code: true } }, customerName: true, carModel: true, city: true, dealer: { select: { name: true, dealerCode: true } } },
      },
    },
  },
  createdBy: { select: { name: true } },
} as const;

type Num = bigint | number | null;
const n = (v: Num) => (v == null ? 0 : Number(v));

/**
 * All dashboard counters in one SQL statement. Day and month boundaries are Asia/Kolkata:
 * start of IST day = date_trunc('day', now AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'.
 *  - today / thisMonth: requests sent, payments received, collected (net of processed refunds),
 *    refunds processed, new bookings.
 *  - now (point in time): pending requests, pending > 7 days, open reconciliation mismatches,
 *    refunds awaiting approval.
 */
export async function periodBlocks(now = new Date(), oemIds: string[] | null = null) {
  const [r] = await prisma.$queryRaw<Record<string, Num>[]>(Prisma.sql`
    WITH b AS (
      SELECT
        (date_trunc('day',   ${now}::timestamptz AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata') AS d0,
        (date_trunc('month', ${now}::timestamptz AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata') AS m0,
        ${now}::timestamptz AS t1
    ),
    -- OEM scope (switcher + user access): every figure below reads these scoped sets.
    sb AS (SELECT id FROM bookings WHERE ${scopeSql(oemIds, 'oem_id')}),
    ss AS (SELECT id FROM booking_stages WHERE booking_id IN (SELECT id FROM sb)),
    pr AS (SELECT * FROM payment_requests WHERE booking_stage_id IN (SELECT id FROM ss)),
    -- Link payments by their stage; bulk payments (no stage) through their allocations.
    pa AS (SELECT * FROM payments WHERE booking_stage_id IN (SELECT id FROM ss) OR id IN (SELECT payment_id FROM payment_allocations WHERE booking_stage_id IN (SELECT id FROM ss))),
    rf AS (SELECT * FROM refunds WHERE payment_id IN (SELECT id FROM pa)),
    bk AS (SELECT * FROM bookings WHERE id IN (SELECT id FROM sb)),
    ri AS (SELECT * FROM reconciliation_items WHERE ${oemIds ? Prisma.sql`booking_id IN (SELECT id FROM sb)` : Prisma.sql`TRUE`})
    SELECT
      (SELECT count(*) FROM pr, b WHERE send_count > 0 AND created_at >= d0 AND created_at <= t1) AS req_today,
      (SELECT count(*) FROM pr, b WHERE send_count > 0 AND created_at >= m0 AND created_at <= t1) AS req_month,
      (SELECT count(*) FROM pa, b WHERE status <> 'FAILED' AND captured_at >= d0 AND captured_at <= t1) AS pay_today_n,
      (SELECT coalesce(sum(amount_paise), 0) FROM pa, b WHERE status <> 'FAILED' AND captured_at >= d0 AND captured_at <= t1) AS pay_today,
      (SELECT count(*) FROM pa, b WHERE status <> 'FAILED' AND captured_at >= m0 AND captured_at <= t1) AS pay_month_n,
      (SELECT coalesce(sum(amount_paise), 0) FROM pa, b WHERE status <> 'FAILED' AND captured_at >= m0 AND captured_at <= t1) AS pay_month,
      (SELECT count(*) FROM rf, b WHERE status = 'PROCESSED' AND processed_at >= d0 AND processed_at <= t1) AS ref_today_n,
      (SELECT coalesce(sum(amount_paise), 0) FROM rf, b WHERE status = 'PROCESSED' AND processed_at >= d0 AND processed_at <= t1) AS ref_today,
      (SELECT count(*) FROM rf, b WHERE status = 'PROCESSED' AND processed_at >= m0 AND processed_at <= t1) AS ref_month_n,
      (SELECT coalesce(sum(amount_paise), 0) FROM rf, b WHERE status = 'PROCESSED' AND processed_at >= m0 AND processed_at <= t1) AS ref_month,
      (SELECT count(*) FROM bk, b WHERE created_at >= d0 AND created_at <= t1) AS book_today,
      (SELECT count(*) FROM bk, b WHERE created_at >= m0 AND created_at <= t1) AS book_month,
      (SELECT count(*) FROM pr WHERE status = 'SENT') AS pend_n,
      (SELECT coalesce(sum(amount_paise), 0) FROM pr WHERE status = 'SENT') AS pend,
      (SELECT count(*) FROM pr, b WHERE status = 'SENT' AND created_at < t1 - interval '7 days') AS old_n,
      (SELECT coalesce(sum(amount_paise), 0) FROM pr, b WHERE status = 'SENT' AND created_at < t1 - interval '7 days') AS old,
      (SELECT count(*) FROM ri WHERE status = 'OPEN') AS recon_open,
      (SELECT count(*) FROM rf WHERE status = 'REQUESTED') AS ref_wait_n,
      (SELECT coalesce(sum(amount_paise), 0) FROM rf WHERE status = 'REQUESTED') AS ref_wait
    FROM b`);
  const v = (k: string) => n(r?.[k] ?? 0);
  const period = (p: 'today' | 'month') => ({
    requestsSent: { count: v(`req_${p}`) },
    paymentsReceived: { count: v(`pay_${p}_n`), amountPaise: v(`pay_${p}`) },
    collected: { amountPaise: v(`pay_${p}`) - v(`ref_${p}`) },
    refunds: { count: v(`ref_${p}_n`), amountPaise: v(`ref_${p}`) },
    newBookings: { count: v(`book_${p}`) },
  });
  return {
    today: period('today'),
    thisMonth: period('month'),
    now: {
      pending: { count: v('pend_n'), amountPaise: v('pend') },
      pendingOver7Days: { count: v('old_n'), amountPaise: v('old') },
      openMismatches: { count: v('recon_open') },
      refundsAwaitingApproval: { count: v('ref_wait_n'), amountPaise: v('ref_wait') },
    },
  };
}

/** Follow-ups whose next date is today or earlier (IST) and that no later follow-up for the same dealer has replaced. */
export async function followUpsDue(now = new Date(), oemIds: string[] | null = null) {
  const rows = await prisma.$queryRaw<{ id: string; dealer_id: string; dealer_name: string; booking_id: string | null; public_id: string | null; type: string; note: string | null; next_follow_up_date: Date; created_by: string | null }[]>(Prisma.sql`
    SELECT f.id, f.dealer_id, d.name AS dealer_name, b.oem_booking_id AS booking_id, b.public_id, f.type, f.note, f.next_follow_up_date, u.name AS created_by
    FROM follow_ups f
    JOIN dealers d ON d.id = f.dealer_id
    LEFT JOIN users u ON u.id = f.created_by
    LEFT JOIN bookings b ON b.id = f.booking_id
    WHERE f.next_follow_up_date <= (${now}::timestamptz AT TIME ZONE 'Asia/Kolkata')::date
      AND NOT EXISTS (SELECT 1 FROM follow_ups g WHERE g.dealer_id = f.dealer_id AND g.created_at > f.created_at)
      -- In an OEM scope: follow-ups on that OEM's bookings, or dealer-level ones for dealers linked to it.
      AND (${oemIds ? Prisma.sql`(b.oem_id = ANY(${oemIds}::uuid[]) OR (f.booking_id IS NULL AND d.oem_id = ANY(${oemIds}::uuid[])))` : Prisma.sql`TRUE`})
    ORDER BY f.next_follow_up_date ASC
    LIMIT 10`);
  return rows.map((r) => ({ id: r.id, dealerId: r.dealer_id, dealerName: r.dealer_name, bookingId: r.booking_id, publicId: r.public_id, type: r.type, note: r.note, dueDate: r.next_follow_up_date.toISOString().slice(0, 10), createdBy: r.created_by }));
}

export async function getDashboard(now = new Date(), oemIds: string[] | null = null) {
  const inScope = scopeWhere.request(oemIds);
  const followUpCutoff = new Date(now.getTime() - FOLLOW_UP_DAYS * DAY_MS);

  const [blocks, followUps, recent, stageCounts, overdueCount, dueFollowUps, excess] = await Promise.all([
    periodBlocks(now, oemIds),
    prisma.paymentRequest.findMany({
      where: { status: 'SENT', lastSentAt: { lt: followUpCutoff }, ...inScope },
      orderBy: { lastSentAt: 'asc' },
      take: 20,
      include: requestInclude,
    }),
    prisma.paymentRequest.findMany({
      // Requests that actually went out (not still being created, not failed at the quote or link step).
      where: { status: { notIn: ['CREATED', 'FAILED_QUOTE', 'FAILED_LINK'] }, ...inScope },
      orderBy: [{ lastSentAt: 'desc' }, { createdAt: 'desc' }],
      take: 10,
      include: requestInclude,
    }),
    prisma.bookingStage.groupBy({ by: ['stage', 'status'], where: scopeWhere.stage(oemIds), _count: true }),
    prisma.paymentRequest.count({ where: { status: 'SENT', lastSentAt: { lt: followUpCutoff }, ...inScope } }),
    followUpsDue(now, oemIds),
    bulkExcessOpen(oemIds),
  ]);

  const countOf = (stage: string, status: string) =>
    stageCounts.find((c) => c.stage === stage && c.status === status)?._count ?? 0;

  const row = (r: (typeof followUps)[number]) => ({
    id: r.id,
    bookingId: r.bookingStage.booking.oemBookingId,
    publicId: r.bookingStage.booking.publicId,
    oemName: r.bookingStage.booking.oem.name,
    customerName: r.bookingStage.booking.customerName,
    carModel: r.bookingStage.booking.carModel,
    dealerName: r.bookingStage.booking.dealer.name,
    dealerCode: r.bookingStage.booking.dealer.dealerCode,
    city: r.bookingStage.booking.city,
    stage: r.bookingStage.stage,
    stageStatus: r.bookingStage.status,
    channel: r.channel,
    status: r.status,
    amountPaise: toPaise(r.amountPaise),
    lastSentAt: r.lastSentAt?.toISOString() ?? null,
    paidAt: r.status === 'PAID' ? (r.bookingStage.paidAt?.toISOString() ?? null) : null,
    createdBy: r.createdBy?.name ?? null,
  });

  return {
    generatedAt: now.toISOString(),
    ...blocks,
    now: { ...blocks.now, bulkExcessNotRefunded: excess },
    pipeline: {
      awaitingSurvey: countOf('SURVEY', 'PAUSE'),
      surveyPaid: countOf('SURVEY', 'INITIATE_SURVEY'),
      kitLocked: countOf('INSTALLATION_KIT', 'LOCKED'),
      kitUnlocked: countOf('INSTALLATION_KIT', 'KIT_PAYMENT_PENDING'),
      kitPaid: countOf('INSTALLATION_KIT', 'INITIATE_INSTALLATION'),
      overdue: overdueCount,
    },
    followUpsDue: dueFollowUps,
    pendingFollowUps: followUps.map(row),
    recentPayments: recent.map(row),
  };
}

/**
 * Dealer bulk payments with EXCESS money (items already paid another way) not yet refunded (Step 5i).
 * Shown on the Admin dashboard next to open mismatches.
 */
async function bulkExcessOpen(oemIds: string[] | null) {
  const batches = await prisma.paymentBatch.findMany({
    where: { excessPaise: { gt: 0 }, ...(oemIds ? { oemId: { in: oemIds } } : {}) },
    select: { excessPaise: true, payment: { select: { refunds: { where: { allocationId: null, status: 'PROCESSED' }, select: { amountPaise: true } } } } },
  });
  let count = 0;
  let amountPaise = 0;
  for (const b of batches) {
    const left = toPaise(b.excessPaise) - (b.payment?.refunds ?? []).reduce((n, r) => n + toPaise(r.amountPaise), 0);
    if (left > 0) {
      count++;
      amountPaise += left;
    }
  }
  return { count, amountPaise };
}

export type DashboardPayload = Awaited<ReturnType<typeof getDashboard>>;

export const dashboardRouter = Router();

dashboardRouter.get('/', validate({ query: none }), async (req, res) => {
  res.json(await getDashboard(new Date(), (await getOemScope(req)).ids));
});
