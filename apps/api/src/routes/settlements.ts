import { Router } from 'express';
import { z } from 'zod';
import { requirePermission } from '../auth/middleware.js';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { toPaise } from '../lib/money.js';
import { none, validate } from '../lib/validate.js';
import { invoiceLabel } from '../services/invoices.js';
import { runSettlementCheck } from '../services/settlements.js';

/**
 * Razorpay settlements (Step 6e). Settlements are not split by OEM (one bank account), so the screen is for
 * BrightBlu staff with settlements.view: Admin, Manager and Accountant by default.
 */
export const settlementRouter = Router();

const IST_MS = 330 * 60_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ListQuery = z
  .object({ from: z.string().regex(DAY).optional(), to: z.string().regex(DAY).optional(), status: z.enum(['ON_TIME', 'LATE']).optional(), page: z.coerce.number().int().min(1).max(10_000).default(1) })
  .strict();
const IdParams = z.object({ id: z.string().trim().min(1).max(60) }).strict();
const PAGE = 20;

const istDay = (d: Date) => new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);
/** On time when it reached the bank on or before the expected date (IST); Late after it. */
export function settlementTiming(s: { settledAt: Date | null; expectedDate: Date | null }): 'ON_TIME' | 'LATE' | 'UNKNOWN' {
  if (!s.settledAt || !s.expectedDate) return 'UNKNOWN';
  return istDay(s.settledAt) <= s.expectedDate.toISOString().slice(0, 10) ? 'ON_TIME' : 'LATE';
}
const view = (s: { id: string; amountPaise: bigint; grossPaise: bigint; feesPaise: bigint; taxPaise: bigint; utr: string | null; status: string; settledAt: Date | null; expectedDate: Date | null; zohoExpenseId: string | null; fetchedAt: Date }, items?: number) => ({
  id: s.id,
  expectedDate: s.expectedDate?.toISOString().slice(0, 10) ?? null,
  settledAt: s.settledAt,
  grossPaise: toPaise(s.grossPaise),
  feesPaise: toPaise(s.feesPaise),
  taxPaise: toPaise(s.taxPaise),
  netPaise: toPaise(s.amountPaise),
  utr: s.utr,
  status: s.status,
  timing: settlementTiming(s),
  zohoExpenseId: s.zohoExpenseId,
  fetchedAt: s.fetchedAt,
  ...(items != null ? { items } : {}),
});

settlementRouter.get('/', requirePermission('settlements.view'), validate({ query: ListQuery }), async (req, res) => {
  const q = ListQuery.parse(req.query);
  const where = {
    ...(q.from || q.to ? { settledAt: { ...(q.from ? { gte: new Date(Date.parse(`${q.from}T00:00:00Z`) - IST_MS) } : {}), ...(q.to ? { lt: new Date(Date.parse(`${q.to}T00:00:00Z`) - IST_MS + 86_400_000) } : {}) } } : {}),
  };
  const rows = await prisma.razorpaySettlement.findMany({ where, orderBy: { settledAt: 'desc' }, include: { _count: { select: { items: true } } }, take: 2000 });
  const all = rows.map((s) => view(s, s._count.items)).filter((s) => !q.status || s.timing === q.status);
  // Payments still waiting for their settlement (Pending), and how many are past their expected date.
  const today = istDay(new Date());
  const pending = await prisma.payment.findMany({ where: { status: { not: 'FAILED' }, settlementId: null, expectedSettlementDate: { not: null } }, select: { amountPaise: true, expectedSettlementDate: true } });
  res.json({
    page: q.page,
    total: all.length,
    totalPages: Math.max(1, Math.ceil(all.length / PAGE)),
    summary: {
      settlements: all.length,
      grossPaise: all.reduce((n, s) => n + s.grossPaise, 0),
      feesPaise: all.reduce((n, s) => n + s.feesPaise, 0),
      taxPaise: all.reduce((n, s) => n + s.taxPaise, 0),
      netPaise: all.reduce((n, s) => n + s.netPaise, 0),
      late: all.filter((s) => s.timing === 'LATE').length,
      pendingPayments: pending.length,
      pendingPaise: pending.reduce((n, p) => n + toPaise(p.amountPaise), 0),
      overduePayments: pending.filter((p) => p.expectedSettlementDate!.toISOString().slice(0, 10) < today).length,
    },
    items: all.slice((q.page - 1) * PAGE, q.page * PAGE),
  });
});

/** One settlement with every payment and refund in it: booking, dealer and the Zoho tax invoice number. */
settlementRouter.get('/:id', requirePermission('settlements.view'), validate({ params: IdParams, query: none }), async (req, res) => {
  const s = await prisma.razorpaySettlement.findUnique({
    where: { id: String(req.params.id) },
    include: {
      items: {
        orderBy: { createdAt: 'asc' },
        include: {
          payment: {
            select: {
              id: true,
              razorpayPaymentId: true,
              capturedAt: true,
              expectedSettlementDate: true,
              batch: { select: { publicId: true } },
              allocations: {
                select: {
                  amountPaise: true,
                  bookingStage: { select: { stage: true, booking: { select: { publicId: true, oemBookingId: true, oem: { select: { name: true } }, dealer: { select: { name: true } } } } } },
                  zohoDocuments: { where: { type: 'INVOICE' }, take: 1, select: { zohoNumber: true, rawResponse: true } },
                },
              },
            },
          },
          refund: { select: { id: true, razorpayRefundId: true, allocation: { select: { bookingStage: { select: { stage: true, booking: { select: { publicId: true, oemBookingId: true, dealer: { select: { name: true } } } } } } } } } },
        },
      },
    },
  });
  if (!s) throw new HttpError(404, 'NOT_FOUND', 'Settlement not found');
  res.json({
    settlement: view(s, s.items.length),
    items: s.items.map((it) => ({
      id: it.id,
      type: it.type,
      entityId: it.entityId,
      amountPaise: toPaise(it.amountPaise),
      feePaise: toPaise(it.feePaise),
      taxPaise: toPaise(it.taxPaise),
      matched: !!(it.paymentId || it.refundId),
      payment: it.payment
        ? {
            id: it.payment.id,
            capturedAt: it.payment.capturedAt,
            expectedDate: it.payment.expectedSettlementDate?.toISOString().slice(0, 10) ?? null,
            batch: it.payment.batch?.publicId ?? null,
            // A bulk payment covers several bookings: one line per paid request.
            covers: it.payment.allocations.map((a) => ({
              bookingId: a.bookingStage.booking.oemBookingId,
              publicId: a.bookingStage.booking.publicId,
              oem: a.bookingStage.booking.oem.name,
              dealer: a.bookingStage.booking.dealer.name,
              stage: a.bookingStage.stage,
              amountPaise: toPaise(a.amountPaise),
              invoiceNumber: a.zohoDocuments[0] ? invoiceLabel(a.zohoDocuments[0]) : null,
            })),
          }
        : null,
      refund: it.refund ? { id: it.refund.id, bookingId: it.refund.allocation?.bookingStage.booking.oemBookingId ?? null, publicId: it.refund.allocation?.bookingStage.booking.publicId ?? null, dealer: it.refund.allocation?.bookingStage.booking.dealer.name ?? null } : null,
    })),
  });
});

/** "Fetch now": pull the last 7 days from Razorpay, match them and flag late settlements. Audited. */
settlementRouter.post('/fetch', requirePermission('settlements.fetch'), validate({ query: none }), async (req, res) => {
  res.json(await runSettlementCheck(req.user!, req.ip));
});
