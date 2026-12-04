import { settlementTiming } from './settlements.js';
import { invoiceLabel } from './invoices.js';
import type { Prisma } from '@prisma/client';
import type { Response } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { toPaise } from '../lib/money.js';
import { dealerDues } from './dealerDues.js';
import { countWarranties, listWarrantyRows, STATUS_TEXT, warrantyContext, type WarrantyFilterInput } from './warrantyList.js';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY = 86_400_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const REPORT_TYPES = ['collections', 'invoices', 'refunds', 'settlements', 'pending', 'dues', 'statement', 'warranty'] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

const DateParam = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const ReportFilters = z
  .object({
    from: DateParam.optional(),
    to: DateParam.optional(),
    stage: z.enum(['SURVEY', 'INSTALLATION_KIT']).optional(),
    /** Charger SKU of the booking. */
    skuId: z.string().uuid().optional(),
    dealerId: z.string().uuid().optional(),
  })
  .strict();
/** Report filters plus the caller's OEM scope (switcher + user access; null = all OEMs). */
export type Filters = z.infer<typeof ReportFilters> & {
  oemIds?: string[] | null;
  /** Warranty register (Step 7b): the Warranty Tracker's own filters, and whether customer name/city may be shown. */
  warranty?: WarrantyFilterInput;
  pii?: boolean;
};

type ColType = 'text' | 'date' | 'datetime' | 'money' | 'number';
type Col = { key: string; label: string; type: ColType };
type Row = Record<string, string | number | null>;

/* ---------- formatting (IST, Indian rupees) ---------- */

const ist = (d: Date) => new Date(d.getTime() + IST_OFFSET_MS);
export const fmtDate = (d: Date) => {
  const x = ist(d);
  return `${String(x.getUTCDate()).padStart(2, '0')} ${MONTHS[x.getUTCMonth()]} ${x.getUTCFullYear()}`;
};
const fmtDateTime = (d: Date) => {
  const x = ist(d);
  return `${fmtDate(d)} ${String(x.getUTCHours()).padStart(2, '0')}:${String(x.getUTCMinutes()).padStart(2, '0')}`;
};
const rupees = (paise: number) => (paise / 100).toFixed(2);
const inr = (paise: number) => `Rs. ${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(paise / 100)}`;

/** Default range: 1st of this month (IST) to today. Returned as UTC bounds [from, to). */
export function range(f: Filters, now = new Date()) {
  const today = ist(now);
  const monthStart = `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, '0')}-01`;
  const fromStr = f.from ?? monthStart;
  const toStr = f.to ?? today.toISOString().slice(0, 10);
  return { fromStr, toStr, from: new Date(Date.parse(`${fromStr}T00:00:00Z`) - IST_OFFSET_MS), to: new Date(Date.parse(`${toStr}T00:00:00Z`) - IST_OFFSET_MS + DAY) };
}

/* ---------- report definitions ---------- */

type Def = {
  title: string;
  note?: string;
  /** Replaces the "Period" line of the PDF header (reports that are not about a date range). */
  periodText?: (f: Filters) => string;
  columns: Col[];
  totalKeys: string[];
  count(f: Filters): Promise<number>;
  rows(f: Filters, skip: number, take: number): Promise<Row[]>;
};

const stageName = (s: string) => (s === 'SURVEY' ? 'Survey' : 'Installation Kit');
/** Booking-level filters (dealer, charger SKU). */
const bookingWhere = (f: Filters): Prisma.BookingWhereInput | undefined =>
  f.dealerId || f.skuId || f.oemIds
    ? { ...(f.dealerId ? { dealerId: f.dealerId } : {}), ...(f.skuId ? { chargerSkuId: f.skuId } : {}), ...(f.oemIds ? { oemId: { in: f.oemIds } } : {}) }
    : undefined;
const BOOKING_SKU = { include: { oem: { select: { name: true } }, dealer: { select: { name: true } }, chargerSku: { select: { skuCode: true, modelName: true } } } } as const;
const skuLabel = (s: { skuCode: string; modelName: string }) => `${s.skuCode} – ${s.modelName}`;

/** Collections are per paid request (allocation), so a bulk payment shows one row per booking it paid. */
function allocationWhere(f: Filters): Prisma.PaymentAllocationWhereInput {
  const r = range(f);
  return {
    payment: { status: { not: 'FAILED' }, capturedAt: { gte: r.from, lt: r.to } },
    bookingStage: { ...(f.stage ? { stage: f.stage } : {}), ...(bookingWhere(f) ? { booking: bookingWhere(f) } : {}) },
  };
}

type StatementRow = Row & { date: string };
/**
 * Dealer statement (Step 5i): payments (per paid request), invoices and refunds in the period, plus the
 * requests still open now. Small per dealer, so it is built in memory and sorted by date.
 */
async function statementRows(f: Filters): Promise<StatementRow[]> {
  const r = range(f);
  const bw = bookingWhere(f);
  const stageW = { ...(f.stage ? { stage: f.stage } : {}), ...(bw ? { booking: bw } : {}) };
  const [allocs, invoices, refunds, open] = await Promise.all([
    prisma.paymentAllocation.findMany({ where: { payment: { status: { not: 'FAILED' }, capturedAt: { gte: r.from, lt: r.to } }, bookingStage: stageW }, include: { payment: { include: { batch: { select: { publicId: true } } } }, bookingStage: { include: { booking: { select: { oemBookingId: true } } } } } }),
    prisma.zohoDocument.findMany({ where: { type: 'INVOICE', createdAt: { gte: r.from, lt: r.to }, bookingStage: stageW }, include: { bookingStage: { include: { booking: { select: { oemBookingId: true } } } } } }),
    prisma.refund.findMany({ where: { status: 'PROCESSED', processedAt: { gte: r.from, lt: r.to }, ...(bw || f.stage ? { allocation: { bookingStage: stageW } } : {}) }, include: { payment: { include: { batch: { select: { publicId: true } } } }, allocation: { include: { bookingStage: { include: { booking: { select: { oemBookingId: true } } } } } } } }),
    prisma.paymentRequest.findMany({ where: { status: 'SENT', bookingStage: stageW }, include: { bookingStage: { include: { booking: { select: { oemBookingId: true } } } } } }),
  ]);
  const rows: StatementRow[] = [
    ...allocs.map((a) => ({ date: (a.payment.capturedAt ?? a.payment.createdAt).toISOString(), kind: 'Payment', reference: a.payment.batch ? `${a.payment.razorpayPaymentId} (${a.payment.batch.publicId})` : a.payment.razorpayPaymentId, bookingId: a.bookingStage.booking.oemBookingId, stage: stageName(a.bookingStage.stage), invoiced: null, paid: toPaise(a.amountPaise), refunded: null, outstanding: null })),
    ...invoices.map((i) => ({ date: i.createdAt.toISOString(), kind: 'Invoice', reference: invoiceLabel(i), bookingId: i.bookingStage!.booking.oemBookingId, stage: stageName(i.bookingStage!.stage), invoiced: toPaise(i.amountPaise), paid: null, refunded: null, outstanding: null })),
    ...refunds.map((x) => ({ date: (x.processedAt ?? x.createdAt).toISOString(), kind: 'Refund', reference: x.razorpayRefundId ?? x.id, bookingId: x.allocation?.bookingStage.booking.oemBookingId ?? (x.payment.batch ? `Excess of ${x.payment.batch.publicId}` : null), stage: x.allocation ? stageName(x.allocation.bookingStage.stage) : 'Excess', invoiced: null, paid: null, refunded: toPaise(x.amountPaise), outstanding: null })),
    ...open.map((q) => ({ date: (q.lastSentAt ?? q.createdAt).toISOString(), kind: 'Open request', reference: q.referenceId ?? q.id, bookingId: q.bookingStage.booking.oemBookingId, stage: stageName(q.bookingStage.stage), invoiced: null, paid: null, refunded: null, outstanding: toPaise(q.amountPaise) })),
  ];
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

/** Warranty register filters: the tracker's filters, or from the report filters (from/to = warranty start, only when set). */
const warrantyFilters = (f: Filters): WarrantyFilterInput =>
  f.warranty ?? { dealerId: f.dealerId, skuId: f.skuId, ...(f.from ? { startFrom: f.from } : {}), ...(f.to ? { startTo: f.to } : {}) };

const DEFS: Record<ReportType, Def> = {
  warranty: {
    title: 'Warranty register',
    note: 'Every booking that is not cancelled, fewest days left first. Status and days left are as of today (IST).',
    periodText: (f) => {
      const w = warrantyFilters(f);
      const parts = [
        w.startFrom || w.startTo ? `Warranty start: ${w.startFrom ?? 'any'} to ${w.startTo ?? 'any'}` : null,
        w.endFrom || w.endTo ? `Warranty end: ${w.endFrom ?? 'any'} to ${w.endTo ?? 'any'}` : null,
        w.status ? `Status: ${STATUS_TEXT[w.status]}` : null,
        w.expiringWithin ? `Expiring within ${w.expiringWithin} days` : null,
        w.q ? `Search: ${w.q}` : null,
      ].filter(Boolean);
      return parts.length ? parts.join('  •  ') : 'All warranties';
    },
    columns: [
      { key: 'oem', label: 'OEM', type: 'text' },
      { key: 'oemBookingId', label: 'OEM booking ID', type: 'text' },
      { key: 'publicId', label: 'Booking ref', type: 'text' },
      { key: 'customer', label: 'Customer', type: 'text' },
      { key: 'city', label: 'City', type: 'text' },
      { key: 'dealer', label: 'Dealer', type: 'text' },
      { key: 'sku', label: 'Charger SKU', type: 'text' },
      { key: 'chargerId', label: 'Charger ID', type: 'text' },
      { key: 'serial', label: 'Serial number', type: 'text' },
      { key: 'commissionedOn', label: 'Commissioned on', type: 'date' },
      { key: 'start', label: 'Warranty start', type: 'date' },
      { key: 'end', label: 'Warranty end', type: 'date' },
      { key: 'days', label: 'Warranty days', type: 'number' },
      { key: 'daysLeft', label: 'Days left', type: 'number' },
      { key: 'status', label: 'Status', type: 'text' },
      { key: 'source', label: 'Source', type: 'text' },
    ],
    totalKeys: [],
    count: async (f) => countWarranties(warrantyFilters(f), await warrantyContext()),
    rows: async (f, skip, take) =>
      (await listWarrantyRows(warrantyFilters(f), await warrantyContext(), f.pii === true, skip, take)).map((r) => ({
        oem: r.oem.name,
        oemBookingId: r.oemBookingId,
        publicId: r.publicId,
        customer: r.customerName,
        city: r.city,
        dealer: r.dealer.name,
        sku: `${r.sku.code} – ${r.sku.name}`,
        chargerId: r.chargerId,
        serial: r.serialNumber,
        commissionedOn: r.commissionedOn,
        start: r.startDate,
        end: r.endDate,
        days: r.warrantyDays,
        daysLeft: r.daysLeft,
        status: r.status === 'EXPIRED' ? `Expired ${r.expiredDaysAgo} days ago` : STATUS_TEXT[r.status],
        source: r.source === 'COMMISSIONING' ? 'Commissioning' : r.source === 'MANUAL' ? 'Manual' : null,
      })),
  },
  statement: {
    title: 'Dealer statement',
    note: 'Payments, invoices and refunds in the period; open requests are those still unpaid now.',
    columns: [
      { key: 'date', label: 'Date (IST)', type: 'datetime' },
      { key: 'kind', label: 'Type', type: 'text' },
      { key: 'reference', label: 'Reference', type: 'text' },
      { key: 'bookingId', label: 'Booking ID', type: 'text' },
      { key: 'stage', label: 'Stage', type: 'text' },
      { key: 'invoiced', label: 'Invoiced (₹)', type: 'money' },
      { key: 'paid', label: 'Paid (₹)', type: 'money' },
      { key: 'refunded', label: 'Refunded (₹)', type: 'money' },
      { key: 'outstanding', label: 'Outstanding (₹)', type: 'money' },
    ],
    totalKeys: ['invoiced', 'paid', 'refunded', 'outstanding'],
    count: async (f) => (await statementRows(f)).length,
    rows: async (f, skip, take) => (await statementRows(f)).slice(skip, skip + take),
  },
  dues: {
    title: 'Dealer dues',
    note: 'Open (sent, unpaid) requests as of now, per dealer. The date range and SKU filter do not apply.',
    columns: [
      { key: 'dealer', label: 'Dealer', type: 'text' },
      { key: 'code', label: 'Code', type: 'text' },
      { key: 'city', label: 'City', type: 'text' },
      { key: 'open', label: 'Open requests', type: 'number' },
      { key: 'survey', label: 'Survey pending (₹)', type: 'money' },
      { key: 'kit', label: 'Kit pending (₹)', type: 'money' },
      { key: 'total', label: 'Total pending (₹)', type: 'money' },
      { key: 'oldest', label: 'Oldest (days)', type: 'number' },
      { key: 'a0', label: '0-7 days (₹)', type: 'money' },
      { key: 'a8', label: '8-15 days (₹)', type: 'money' },
      { key: 'a16', label: '16-30 days (₹)', type: 'money' },
      { key: 'a30', label: '30+ days (₹)', type: 'money' },
      { key: 'followUps', label: 'Follow-ups', type: 'number' },
      { key: 'month', label: 'Collected this month (₹)', type: 'money' },
    ],
    totalKeys: ['open', 'survey', 'kit', 'total', 'a0', 'a8', 'a16', 'a30', 'followUps', 'month'],
    count: async (f) => (await dealerDues(duesFilters(f), { limit: 1, oemIds: f.oemIds ?? null })).total,
    rows: async (f, skip, take) =>
      (await dealerDues(duesFilters(f), { limit: take, offset: skip, oemIds: f.oemIds ?? null })).items.map((d) => ({
        dealer: d.dealerName,
        code: d.dealerCode,
        city: d.city,
        open: d.openRequests,
        survey: d.surveyPendingPaise,
        kit: d.kitPendingPaise,
        total: d.totalPendingPaise,
        oldest: d.oldestPendingDays,
        a0: d.age0to7Paise,
        a8: d.age8to15Paise,
        a16: d.age16to30Paise,
        a30: d.age30plusPaise,
        followUps: d.followUps,
        month: d.collectedThisMonthPaise,
      })),
  },
  collections: {
    title: 'Collections',
    columns: [
      { key: 'date', label: 'Date (IST)', type: 'datetime' },
      { key: 'paymentId', label: 'Razorpay payment', type: 'text' },
      { key: 'bookingId', label: 'Booking ID', type: 'text' },
      { key: 'dealer', label: 'Dealer', type: 'text' },
      { key: 'oem', label: 'OEM', type: 'text' },
      { key: 'stage', label: 'Stage', type: 'text' },
      { key: 'sku', label: 'Charger SKU', type: 'text' },
      { key: 'method', label: 'Method', type: 'text' },
      { key: 'kind', label: 'Single / batch', type: 'text' },
      { key: 'invoice', label: 'Tax invoice', type: 'text' },
      { key: 'amount', label: 'Amount (₹)', type: 'money' },
      { key: 'refunded', label: 'Refunded (₹)', type: 'money' },
      { key: 'net', label: 'Net (₹)', type: 'money' },
    ],
    totalKeys: ['amount', 'refunded', 'net'],
    count: (f) => prisma.paymentAllocation.count({ where: allocationWhere(f) }),
    rows: async (f, skip, take) =>
      (
        await prisma.paymentAllocation.findMany({
          where: allocationWhere(f),
          orderBy: [{ payment: { capturedAt: 'asc' } }, { id: 'asc' }],
          skip,
          take,
          include: { payment: { include: { batch: { select: { publicId: true } } } }, bookingStage: { include: { booking: BOOKING_SKU } }, zohoDocuments: { where: { type: 'INVOICE' }, take: 1, select: { zohoNumber: true, rawResponse: true } } },
        })
      ).map((a) => ({
        date: a.payment.capturedAt?.toISOString() ?? null,
        paymentId: a.payment.razorpayPaymentId,
        bookingId: a.bookingStage.booking.oemBookingId,
        dealer: a.bookingStage.booking.dealer.name,
        oem: a.bookingStage.booking.oem.name,
        stage: stageName(a.bookingStage.stage),
        sku: skuLabel(a.bookingStage.booking.chargerSku),
        method: a.payment.method,
        kind: a.payment.batch ? `Batch ${a.payment.batch.publicId}` : 'Single',
        invoice: a.zohoDocuments[0] ? invoiceLabel(a.zohoDocuments[0]) : null,
        amount: toPaise(a.amountPaise),
        refunded: toPaise(a.amountRefundedPaise),
        net: toPaise(a.amountPaise) - toPaise(a.amountRefundedPaise),
      })),
  },

  invoices: {
    title: 'Invoice register',
    columns: [
      { key: 'date', label: 'Date', type: 'date' },
      { key: 'invoiceNumber', label: 'Invoice number', type: 'text' },
      { key: 'bookingId', label: 'Booking ID', type: 'text' },
      { key: 'dealer', label: 'Dealer', type: 'text' },
      { key: 'gstin', label: 'Dealer GSTIN', type: 'text' },
      { key: 'state', label: 'Dealer state', type: 'text' },
      { key: 'oem', label: 'OEM', type: 'text' },
      { key: 'stage', label: 'Stage', type: 'text' },
      { key: 'sku', label: 'Charger SKU', type: 'text' },
      { key: 'taxable', label: 'Taxable (₹)', type: 'money' },
      { key: 'cgst', label: 'CGST (₹)', type: 'money' },
      { key: 'sgst', label: 'SGST (₹)', type: 'money' },
      { key: 'igst', label: 'IGST (₹)', type: 'money' },
      { key: 'total', label: 'Total (₹)', type: 'money' },
      { key: 'status', label: 'Zoho status', type: 'text' },
    ],
    totalKeys: ['taxable', 'cgst', 'sgst', 'igst', 'total'],
    count: (f) => prisma.zohoDocument.count({ where: invoiceWhere(f) }),
    rows: async (f, skip, take) =>
      (
        await prisma.zohoDocument.findMany({ where: invoiceWhere(f), orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip, take, include: { dealer: true, bookingStage: { include: { booking: BOOKING_SKU } } } })
      ).map((i) => ({
        date: (i.documentDate ?? i.createdAt).toISOString(),
        invoiceNumber: invoiceLabel(i),
        bookingId: i.bookingStage!.booking.oemBookingId,
        dealer: i.dealer.name,
        gstin: i.dealer.gstin,
        state: i.dealer.state,
        oem: i.bookingStage!.booking.oem.name,
        stage: stageName(i.bookingStage!.stage),
        sku: skuLabel(i.bookingStage!.booking.chargerSku),
        taxable: toPaise(i.taxablePaise),
        cgst: toPaise(i.cgstPaise),
        sgst: toPaise(i.sgstPaise),
        igst: toPaise(i.igstPaise),
        total: toPaise(i.amountPaise),
        status: i.status,
      })),
  },

  refunds: {
    title: 'Refunds register',
    columns: [
      { key: 'date', label: 'Requested (IST)', type: 'datetime' },
      { key: 'refundId', label: 'Razorpay refund', type: 'text' },
      { key: 'paymentId', label: 'Razorpay payment', type: 'text' },
      { key: 'bookingId', label: 'Booking ID', type: 'text' },
      { key: 'dealer', label: 'Dealer', type: 'text' },
      { key: 'oem', label: 'OEM', type: 'text' },
      { key: 'stage', label: 'Stage', type: 'text' },
      { key: 'amount', label: 'Amount (₹)', type: 'money' },
      { key: 'status', label: 'Status', type: 'text' },
      { key: 'salesReturn', label: 'Sales return', type: 'text' },
      { key: 'creditNote', label: 'Credit note', type: 'text' },
      { key: 'refundEntry', label: 'Zoho refund entry', type: 'text' },
      { key: 'reason', label: 'Reason', type: 'text' },
      { key: 'requestedBy', label: 'Requested by', type: 'text' },
      { key: 'approvedBy', label: 'Decided by', type: 'text' },
    ],
    totalKeys: ['amount'],
    count: (f) => prisma.refund.count({ where: refundWhere(f) }),
    rows: async (f, skip, take) =>
      (
        await prisma.refund.findMany({
          where: refundWhere(f),
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          skip,
          take,
          include: { zohoDocuments: { select: { type: true, zohoNumber: true, status: true } }, requestedBy: true, approvedBy: true, payment: true, allocation: { include: { bookingStage: { include: { booking: { include: { dealer: true, oem: { select: { name: true } } } } } } } } },
        })
      ).map((r) => ({
        date: r.createdAt.toISOString(),
        refundId: r.razorpayRefundId,
        paymentId: r.payment.razorpayPaymentId,
        // A refund of bulk-payment excess has no booking.
        bookingId: r.allocation?.bookingStage.booking.oemBookingId ?? null,
        dealer: r.allocation?.bookingStage.booking.dealer.name ?? null,
        oem: r.allocation?.bookingStage.booking.oem.name ?? null,
        stage: r.allocation ? stageName(r.allocation.bookingStage.stage) : 'Excess',
        amount: toPaise(r.amountPaise),
        status: r.status,
        salesReturn: zohoNo(r.zohoDocuments, 'SALES_RETURN'),
        creditNote: zohoNo(r.zohoDocuments, 'CREDIT_NOTE'),
        refundEntry: zohoNo(r.zohoDocuments, 'CREDIT_NOTE_REFUND'),
        reason: r.reason,
        requestedBy: r.requestedBy.name,
        approvedBy: r.approvedBy?.name ?? null,
      })),
  },

  settlements: {
    title: 'Razorpay settlements',
    note: 'Synced daily and by reconciliation (T+2 rule, Step 6e). Settlements span all OEMs; stage, dealer, SKU and OEM filters do not apply.',
    columns: [
      { key: 'expected', label: 'Expected', type: 'date' },
      { key: 'date', label: 'Settled (IST)', type: 'datetime' },
      { key: 'timing', label: 'On time / Late', type: 'text' },
      { key: 'id', label: 'Settlement', type: 'text' },
      { key: 'utr', label: 'UTR', type: 'text' },
      { key: 'payments', label: 'Payments', type: 'number' },
      { key: 'gross', label: 'Gross (₹)', type: 'money' },
      { key: 'fees', label: 'Fees (₹)', type: 'money' },
      { key: 'tax', label: 'GST on fees (₹)', type: 'money' },
      { key: 'amount', label: 'Net (₹)', type: 'money' },
    ],
    totalKeys: ['gross', 'fees', 'tax', 'amount', 'payments'],
    count: (f) => prisma.razorpaySettlement.count({ where: settlementWhere(f) }),
    rows: async (f, skip, take) =>
      (
        await prisma.razorpaySettlement.findMany({ where: settlementWhere(f), orderBy: [{ settledAt: 'asc' }, { id: 'asc' }], skip, take, include: { _count: { select: { payments: true } } } })
      ).map((s) => ({
        expected: s.expectedDate?.toISOString() ?? null,
        date: s.settledAt?.toISOString() ?? null,
        timing: { ON_TIME: 'On time', LATE: 'Late', UNKNOWN: '' }[settlementTiming(s)],
        id: s.id,
        utr: s.utr,
        payments: s._count.payments,
        gross: toPaise(s.grossPaise),
        amount: toPaise(s.amountPaise),
        fees: toPaise(s.feesPaise),
        tax: toPaise(s.taxPaise),
      })),
  },

  pending: {
    title: 'Pending follow-up (unpaid > 7 days)',
    note: 'All requests sent more than 7 days ago and still unpaid. The date range does not apply.',
    columns: [
      { key: 'sentAt', label: 'Last sent (IST)', type: 'datetime' },
      { key: 'days', label: 'Days unpaid', type: 'number' },
      { key: 'bookingId', label: 'Booking ID', type: 'text' },
      { key: 'customer', label: 'Customer', type: 'text' },
      { key: 'dealer', label: 'Dealer', type: 'text' },
      { key: 'oem', label: 'OEM', type: 'text' },
      { key: 'stage', label: 'Stage', type: 'text' },
      { key: 'sends', label: 'Times sent', type: 'number' },
      { key: 'quote', label: 'Zoho quote', type: 'text' },
      { key: 'amount', label: 'Amount (₹)', type: 'money' },
    ],
    totalKeys: ['amount'],
    count: (f) => prisma.paymentRequest.count({ where: pendingWhere(f) }),
    rows: async (f, skip, take) =>
      (
        await prisma.paymentRequest.findMany({
          where: pendingWhere(f),
          orderBy: [{ lastSentAt: 'asc' }, { id: 'asc' }],
          skip,
          take,
          include: { zohoDocuments: { where: { type: 'QUOTE' }, orderBy: { createdAt: 'desc' }, take: 1, select: { zohoNumber: true } }, bookingStage: { include: { booking: { include: { dealer: true, oem: { select: { name: true } } } } } } },
        })
      ).map((r) => ({
        sentAt: r.lastSentAt?.toISOString() ?? null,
        days: r.lastSentAt ? Math.floor((Date.now() - r.lastSentAt.getTime()) / DAY) : null,
        bookingId: r.bookingStage.booking.oemBookingId,
        customer: r.bookingStage.booking.customerName,
        dealer: r.bookingStage.booking.dealer.name,
        oem: r.bookingStage.booking.oem.name,
        stage: stageName(r.bookingStage.stage),
        sends: r.sendCount,
        quote: r.zohoDocuments[0]?.zohoNumber ?? null,
        amount: toPaise(r.amountPaise),
      })),
  },
};

/** Zoho number of a refund's document of one type ('skipped' when Zoho was not used). */
const zohoNo = (docs: { type: string; zohoNumber: string | null; status: string }[], type: string) => {
  const d = docs.find((x) => x.type === type);
  return d ? (d.status === 'SKIPPED' ? 'skipped' : (d.zohoNumber ?? d.status.toLowerCase())) : null;
};

function duesFilters(f: Filters) {
  return { page: 1, stage: f.stage, dealerId: f.dealerId, hasPending: 'true' as const };
}

function invoiceWhere(f: Filters): Prisma.ZohoDocumentWhereInput {
  const r = range(f);
  return {
    type: 'INVOICE',
    createdAt: { gte: r.from, lt: r.to },
    ...(f.dealerId ? { dealerId: f.dealerId } : {}),
    ...(f.oemIds ? { oemId: { in: f.oemIds } } : {}),
    ...(f.stage || f.skuId ? { bookingStage: { ...(f.stage ? { stage: f.stage } : {}), ...(f.skuId ? { booking: { chargerSkuId: f.skuId } } : {}) } } : {}),
  };
}
function refundWhere(f: Filters): Prisma.RefundWhereInput {
  const r = range(f);
  return {
    createdAt: { gte: r.from, lt: r.to },
    ...(f.stage || bookingWhere(f) ? { allocation: { bookingStage: { ...(f.stage ? { stage: f.stage } : {}), ...(bookingWhere(f) ? { booking: bookingWhere(f) } : {}) } } } : {}),
  };
}
function settlementWhere(f: Filters): Prisma.RazorpaySettlementWhereInput {
  const r = range(f);
  return { settledAt: { gte: r.from, lt: r.to } };
}
function pendingWhere(f: Filters): Prisma.PaymentRequestWhereInput {
  return {
    status: 'SENT',
    lastSentAt: { lt: new Date(Date.now() - 7 * DAY) },
    bookingStage: { ...(f.stage ? { stage: f.stage } : {}), ...(bookingWhere(f) ? { booking: bookingWhere(f) } : {}) },
  };
}

/* ---------- running a report ---------- */

const BATCH = 1000;

/** Totals over all matching rows (walks the result in batches). */
async function totalsFor(def: Def, f: Filters) {
  const totals: Record<string, number> = Object.fromEntries(def.totalKeys.map((k) => [k, 0]));
  for (let skip = 0; ; skip += BATCH) {
    const rows = await def.rows(f, skip, BATCH);
    for (const r of rows) for (const k of def.totalKeys) totals[k]! += Number(r[k] ?? 0);
    if (rows.length < BATCH) break;
  }
  return totals;
}

/** First 50 rows + totals + by-stage summary (collections). */
export async function previewReport(type: ReportType, f: Filters) {
  const def = DEFS[type];
  const [count, rows, totals] = await Promise.all([def.count(f), def.rows(f, 0, 50), totalsFor(def, f)]);
  let breakdown: { stage: string; count: number; amount: number }[] | undefined;
  if (type === 'collections') {
    const map = new Map<string, { stage: string; count: number; amount: number }>();
    for (let skip = 0; ; skip += BATCH) {
      const batch = await def.rows(f, skip, BATCH);
      for (const r of batch) {
        const key = String(r.stage);
        const e = map.get(key) ?? { stage: key, count: 0, amount: 0 };
        e.count++;
        e.amount += Number(r.net ?? 0);
        map.set(key, e);
      }
      if (batch.length < BATCH) break;
    }
    breakdown = [...map.values()];
  }
  const r = range(f);
  return { type, title: def.title, note: def.note ?? null, period: { from: r.fromStr, to: r.toStr }, columns: def.columns, count, rows, totals, breakdown };
}

const cellText = (c: Col, v: string | number | null) => {
  if (v == null) return '';
  if (c.type === 'money') return rupees(Number(v));
  if (c.type === 'date') return fmtDate(new Date(String(v)));
  if (c.type === 'datetime') return fmtDateTime(new Date(String(v)));
  return String(v);
};
const csvCell = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** Streams CSV in batches: UTF-8 with BOM (Excel shows ₹ correctly), amounts with 2 decimals, a totals row at the end. */
export async function streamCsv(type: ReportType, f: Filters, res: Response) {
  const def = DEFS[type];
  const r = range(f);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.attachment(`${type}-${r.fromStr}-to-${r.toStr}.csv`);
  res.write('﻿' + def.columns.map((c) => csvCell(c.label)).join(',') + '\r\n');
  const totals: Record<string, number> = Object.fromEntries(def.totalKeys.map((k) => [k, 0]));
  let n = 0;
  for (let skip = 0; ; skip += BATCH) {
    const rows = await def.rows(f, skip, BATCH);
    let chunk = '';
    for (const row of rows) {
      for (const k of def.totalKeys) totals[k]! += Number(row[k] ?? 0);
      chunk += def.columns.map((c) => csvCell(cellText(c, row[c.key] ?? null))).join(',') + '\r\n';
    }
    n += rows.length;
    if (chunk && !res.write(chunk)) await new Promise((ok) => res.once('drain', ok));
    if (rows.length < BATCH) break;
  }
  const totalRow = def.columns.map((c, i) => (i === 0 ? 'TOTAL' : def.totalKeys.includes(c.key) ? (c.type === 'money' ? rupees(totals[c.key]!) : String(totals[c.key])) : ''));
  res.end(totalRow.map(csvCell).join(',') + '\r\n');
  return { rows: n, totals };
}

/** Server-side PDF: header, filters, generated by/at, table, totals row, page numbers. */
export async function streamPdf(type: ReportType, f: Filters, res: Response, generatedBy: string, dealerName?: string | null, skuName?: string | null, oemName?: string | null) {
  const def = DEFS[type];
  const r = range(f);
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36, bufferPages: true });
  res.type('application/pdf').attachment(`${type}-${r.fromStr}-to-${r.toStr}.pdf`);
  doc.pipe(res);

  const width = doc.page.width - 72;
  const weights = def.columns.map((c) => (c.type === 'money' || c.type === 'number' ? 1 : c.key === 'reason' || c.key === 'dealer' ? 1.8 : 1.3));
  const unit = width / weights.reduce((a, b) => a + b, 0);
  const widths = weights.map((w) => w * unit);

  const header = () => {
    doc.rect(36, 30, width, 4).fill('#2160e6').fillColor('black');
    doc.font('Helvetica-Bold').fontSize(14).text('BLUOps Payments Engine', 36, 42);
    doc.font('Helvetica').fontSize(11).text(def.title, 36, 60);
    const filters = [
      def.periodText ? def.periodText(f) : `Period: ${fmtDate(r.from)} to ${fmtDate(new Date(r.to.getTime() - 1))}`,
      f.stage ? `Stage: ${stageName(f.stage)}` : null,
      skuName ? `Charger SKU: ${skuName}` : null,
      `OEM: ${oemName ?? 'All OEMs'}`,
      dealerName ? `Dealer: ${dealerName}` : null,
    ].filter(Boolean);
    doc.fontSize(8).fillColor('#555').text(`${filters.join('  •  ')}   |   Generated by ${generatedBy} on ${fmtDateTime(new Date())} IST`, 36, 76, { width });
    if (def.note) doc.text(def.note, 36, 88, { width });
    doc.fillColor('black');
    doc.y = 104;
  };
  const line = (cells: string[], bold = false) => {
    if (doc.y > doc.page.height - 60) {
      doc.addPage();
      header();
      line(def.columns.map((c) => c.label.replace(' (₹)', ' (Rs.)')), true);
    }
    const y = doc.y;
    let x = 36;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.5);
    cells.forEach((c, i) => {
      const col = def.columns[i]!;
      doc.text(c, x + 2, y, { width: widths[i]! - 4, lineBreak: false, ellipsis: true, align: col.type === 'money' || col.type === 'number' ? 'right' : 'left' });
      x += widths[i]!;
    });
    doc.y = y + 13;
    if (bold) doc.moveTo(36, doc.y - 2).lineTo(36 + width, doc.y - 2).strokeColor('#ccc').stroke();
  };

  header();
  line(def.columns.map((c) => c.label.replace(' (₹)', ' (Rs.)')), true);
  const totals: Record<string, number> = Object.fromEntries(def.totalKeys.map((k) => [k, 0]));
  let n = 0;
  for (let skip = 0; ; skip += BATCH) {
    const rows = await def.rows(f, skip, BATCH);
    for (const row of rows) {
      for (const k of def.totalKeys) totals[k]! += Number(row[k] ?? 0);
      line(def.columns.map((c) => (c.type === 'money' ? inr(Number(row[c.key] ?? 0)).replace('Rs. ', '') : cellText(c, row[c.key] ?? null))));
    }
    n += rows.length;
    if (rows.length < BATCH) break;
  }
  line(def.columns.map((c, i) => (i === 0 ? `TOTAL (${n} rows)` : def.totalKeys.includes(c.key) ? (c.type === 'money' ? inr(totals[c.key]!) : String(totals[c.key])) : '')), true);

  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(i);
    // Writing below the bottom margin would make pdfkit start a new page, so drop the margin for the footer.
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(8).fillColor('#777').text(`Page ${i + 1} of ${pages.count}`, 36, doc.page.height - 30, { width, align: 'right', lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
  doc.end();
  return { rows: n, totals };
}
