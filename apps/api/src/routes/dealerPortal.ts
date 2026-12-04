import { paymentSettlement } from '../services/settlements.js';
import { INVOICE_OF_ALLOCATION, invoiceLabel } from '../services/invoices.js';
import type { Prisma } from '@prisma/client';
import { Router } from 'express';
import { requirePermission } from '../auth/middleware.js';
import { z } from 'zod';
import { env } from '../env.js';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { toPaise } from '../lib/money.js';
import { none, validate } from '../lib/validate.js';
import { captureBatch, createBatch, MAX_BATCH_ITEMS } from '../services/paymentBatches.js';
import { mockPaymentId } from '../services/razorpay/mock.js';
import { previewReport, ReportFilters, streamCsv, streamPdf } from '../services/reports.js';
import { readStored } from '../services/storage.js';
import { maskPii } from '../services/pii.js';
import { bookingWarrantySummary } from '../services/warrantyDetail.js';

const IdParams = z.object({ id: z.string().uuid() }).strict();
const CreateBody = z
  .object({
    items: z
      .array(z.object({ requestId: z.string().uuid(), amountPaise: z.number().int().positive() }).strict())
      .min(1, 'Select at least one payment')
      .max(MAX_BATCH_ITEMS, `At most ${MAX_BATCH_ITEMS} payments at once`),
  })
  .strict();
const SimulateBody = z.object({ outcome: z.enum(['success', 'failure']).default('success') }).strict();

/**
 * /api/v1/dealer: the dealer portal API (Step 5i). Mounted with requireAuth + requireRole('DEALER_USER');
 * every query runs in the dealer's scope (only this dealer's rows). The only dealer writes are the
 * bulk-payment calls here.
 */
export const dealerPortalRouter = Router();

const batchView = (b: { id: string; publicId: string; status: string; totalPaise: bigint; itemCount: number; excessPaise: bigint; razorpayOrderId: string | null; expiresAt: Date; paidAt: Date | null; createdAt: Date }) => ({
  id: b.id,
  publicId: b.publicId,
  status: b.status,
  totalPaise: toPaise(b.totalPaise),
  itemCount: b.itemCount,
  excessPaise: toPaise(b.excessPaise),
  razorpayOrderId: b.razorpayOrderId,
  expiresAt: b.expiresAt,
  paidAt: b.paidAt,
  createdAt: b.createdAt,
});

/** Start a bulk payment: returns the Razorpay order for Standard Checkout (mock mode: use /simulate). */
dealerPortalRouter.post('/payment-batches', requirePermission('dealer_portal.pay'), validate({ body: CreateBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof CreateBody>;
  const batch = await createBatch(req.user!, b.items, req.ip);
  const dealer = await prisma.dealer.findUniqueOrThrow({ where: { id: batch.dealerId }, select: { name: true } });
  res.status(201).json({
    batch: batchView(batch),
    checkout: {
      mode: env.RAZORPAY_MODE,
      // The public key id only; the secret never leaves the server.
      keyId: env.RAZORPAY_MODE === 'mock' ? null : env.RAZORPAY_KEY_ID,
      orderId: batch.razorpayOrderId,
      amountPaise: toPaise(batch.totalPaise),
      currency: 'INR',
      name: 'BRIGHTBLU',
      description: `${batch.itemCount} payment(s) – ${batch.publicId}`,
      prefill: { name: dealer.name, email: req.user!.email },
      notes: { batch_public_id: batch.publicId },
    },
  });
});

/** Status of a batch (the portal polls it after Checkout: confirmation comes only from Razorpay). */
dealerPortalRouter.get('/payment-batches/:id', requirePermission('dealer_portal.pay', 'payments.view'), validate({ params: IdParams, query: none }), async (req, res) => {
  const batch = await prisma.paymentBatch.findUnique({
    where: { id: String(req.params.id) },
    include: { items: { include: { paymentRequest: { include: { bookingStage: { include: { booking: { select: { publicId: true, oemBookingId: true } } } } } }, allocation: { include: { zohoDocuments: { ...INVOICE_OF_ALLOCATION, select: { id: true, zohoNumber: true, rawResponse: true } } } } } } },
  });
  if (!batch) throw new HttpError(404, 'NOT_FOUND', 'Payment not found');
  res.json({
    ...batchView(batch),
    items: batch.items.map((i) => ({
      requestId: i.paymentRequestId,
      status: i.status,
      amountPaise: toPaise(i.amountPaise),
      bookingId: i.paymentRequest.bookingStage.booking.oemBookingId,
      publicId: i.paymentRequest.bookingStage.booking.publicId,
      stage: i.paymentRequest.bookingStage.stage,
      invoice: i.allocation?.zohoDocuments[0] ? { id: i.allocation.zohoDocuments[0].id, invoiceNumber: invoiceLabel(i.allocation.zohoDocuments[0]) } : null,
    })),
  });
});

/** Mock mode only: stands in for Razorpay Checkout + the order.paid webhook. */
dealerPortalRouter.post('/payment-batches/:id/simulate', requirePermission('dealer_portal.pay'), validate({ params: IdParams, body: SimulateBody, query: none }), async (req, res) => {
  if (env.RAZORPAY_MODE !== 'mock') throw new HttpError(404, 'NOT_FOUND', 'Not available');
  const batch = await prisma.paymentBatch.findUnique({ where: { id: String(req.params.id) } });
  if (!batch?.razorpayOrderId) throw new HttpError(404, 'NOT_FOUND', 'Payment not found');
  const { outcome } = req.body as z.infer<typeof SimulateBody>;
  if (outcome === 'failure') {
    await prisma.auditLog.create({ data: { action: 'PAYMENT_BATCH_ATTEMPT_FAILED', entityType: 'payment_batch', entityId: batch.id, after: { simulated: true } } });
    return res.json({ outcome: 'batch_attempt_failed' });
  }
  // Same code path as the webhook; it runs outside the dealer's scope like the webhook does.
  const result = await captureBatch(batch.razorpayOrderId, { id: mockPaymentId(), amount: toPaise(batch.totalPaise), method: 'upi', status: 'captured' } as Parameters<typeof captureBatch>[1], 'simulator');
  res.json({ outcome: result });
});

/* ---------- read-only portal screens (everything below runs in the dealer's scope) ---------- */

const IST_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Start of today and of this month in IST, as UTC instants. */
function istBounds(now = new Date()) {
  const ist = new Date(now.getTime() + IST_MS);
  const day = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_MS;
  const month = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_MS;
  return { dayStart: new Date(day), monthStart: new Date(month) };
}
const Page = z.coerce.number().int().min(1).max(10_000).default(1);
const PAGE_SIZE = 20;
/** Requests that can be paid now: sent, unpaid (and the stage not paid another way). */
const OPEN_REQUEST: Prisma.PaymentRequestWhereInput = { status: 'SENT', bookingStage: { paidAt: null } };
const activeItemNow = (): Prisma.PaymentBatchItemWhereInput => ({ status: 'PENDING', batch: { status: 'CREATED', expiresAt: { gt: new Date() } } });

dealerPortalRouter.get('/dashboard', requirePermission('dashboard.view'), validate({ query: none }), async (_req, res) => {
  const { dayStart, monthStart } = istBounds();
  const [open, today, month, lastPayment, inProgress] = await Promise.all([
    prisma.paymentRequest.findMany({ where: OPEN_REQUEST, select: { amountPaise: true, createdAt: true, bookingStage: { select: { stage: true } } } }),
    prisma.paymentAllocation.aggregate({ where: { payment: { status: { not: 'FAILED' }, capturedAt: { gte: dayStart } } }, _sum: { amountPaise: true }, _count: true }),
    prisma.paymentAllocation.aggregate({ where: { payment: { status: { not: 'FAILED' }, capturedAt: { gte: monthStart } } }, _sum: { amountPaise: true }, _count: true }),
    prisma.payment.findFirst({ where: { status: { not: 'FAILED' } }, orderBy: { capturedAt: 'desc' }, include: { batch: { select: { publicId: true, itemCount: true } }, allocations: { select: { id: true } } } }),
    prisma.paymentBatch.count({ where: { status: 'CREATED', expiresAt: { gt: new Date() } } }),
  ]);
  const now = Date.now();
  const bucket = { d0_7: { count: 0, amountPaise: 0 }, d8_15: { count: 0, amountPaise: 0 }, d16_30: { count: 0, amountPaise: 0 }, d30plus: { count: 0, amountPaise: 0 } };
  const split = { SURVEY: { count: 0, amountPaise: 0 }, INSTALLATION_KIT: { count: 0, amountPaise: 0 } };
  for (const r of open) {
    const amt = toPaise(r.amountPaise);
    const age = Math.floor((now - r.createdAt.getTime()) / DAY_MS);
    const b = age <= 7 ? bucket.d0_7 : age <= 15 ? bucket.d8_15 : age <= 30 ? bucket.d16_30 : bucket.d30plus;
    b.count++;
    b.amountPaise += amt;
    split[r.bookingStage.stage].count++;
    split[r.bookingStage.stage].amountPaise += amt;
  }
  res.json({
    outstanding: { count: open.length, amountPaise: open.reduce((n, r) => n + toPaise(r.amountPaise), 0) },
    byStage: split,
    ageing: bucket,
    paidToday: { count: today._count, amountPaise: toPaise(today._sum.amountPaise) },
    paidThisMonth: { count: month._count, amountPaise: toPaise(month._sum.amountPaise) },
    lastPayment: lastPayment ? { id: lastPayment.id, amountPaise: toPaise(lastPayment.amountPaise), capturedAt: lastPayment.capturedAt, method: lastPayment.method, requests: lastPayment.allocations.length, batch: lastPayment.batch } : null,
    paymentsInProgress: inProgress,
  });
});

const BookingsQuery = z.object({ q: z.string().trim().max(60).optional(), page: Page }).strict();
dealerPortalRouter.get('/bookings', requirePermission('bookings.view'), validate({ query: BookingsQuery }), async (req, res) => {
  const q = BookingsQuery.parse(req.query);
  const where: Prisma.BookingWhereInput = q.q ? { OR: [{ oemBookingId: { contains: q.q, mode: 'insensitive' } }, { publicId: { contains: q.q, mode: 'insensitive' } }, { customerName: { contains: q.q, mode: 'insensitive' } }] } : {};
  const [total, rows] = await Promise.all([
    prisma.booking.count({ where }),
    prisma.booking.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * PAGE_SIZE, take: PAGE_SIZE, include: { chargerSku: { select: { skuCode: true, modelName: true } }, stages: { select: { stage: true, status: true, amountPaise: true, paidAt: true } } } }),
  ]);
  res.json({
    page: q.page,
    total,
    totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    items: rows.map((b) => ({
      id: b.id,
      publicId: b.publicId,
      oemBookingId: b.oemBookingId,
      customerName: b.customerName,
      chargerSku: b.chargerSku,
      createdAt: b.createdAt,
      stages: b.stages.map((s) => ({ stage: s.stage, status: s.status, amountPaise: toPaise(s.amountPaise), paidAt: s.paidAt })),
    })),
  });
});

/** One booking for the dealer: stages, its requests and payments, and a dealer-facing timeline (no internal audit data). */
dealerPortalRouter.get('/bookings/:ref', requirePermission('bookings.view'), validate({ params: z.object({ ref: z.string().min(1).max(60) }).strict(), query: none }), async (req, res) => {
  const ref = String(req.params.ref);
  const b = await prisma.booking.findFirst({
    where: { OR: [{ publicId: ref.toUpperCase() }, { oemBookingId: ref.toUpperCase() }, ...(/^[0-9a-f-]{36}$/i.test(ref) ? [{ id: ref }] : [])] },
    include: {
      chargerSku: { select: { skuCode: true, modelName: true, chargerType: true } },
      stages: {
        orderBy: { stage: 'asc' },
        include: {
          paymentRequests: { orderBy: { createdAt: 'desc' } },
          allocations: { orderBy: { createdAt: 'desc' }, include: { payment: { include: { batch: { select: { id: true, publicId: true } } } }, zohoDocuments: { ...INVOICE_OF_ALLOCATION, select: { id: true, zohoNumber: true, rawResponse: true, pdfPath: true } }, refunds: { orderBy: { createdAt: 'desc' } } } },
        },
      },
    },
  });
  if (!b) throw new HttpError(404, 'NOT_FOUND', 'Booking not found');
  type Ev = { at: Date; kind: string; text: string };
  const timeline: Ev[] = [{ at: b.createdAt, kind: 'BOOKING', text: 'Booking created' }];
  for (const s of b.stages) {
    const label = s.stage === 'SURVEY' ? 'Survey' : 'Installation Kit';
    for (const r of s.paymentRequests) {
      if (r.lastSentAt) timeline.push({ at: r.lastSentAt, kind: 'REQUEST', text: `${label} payment request sent (₹${(toPaise(r.amountPaise) / 100).toLocaleString('en-IN')})` });
      if (r.status === 'CANCELLED' && r.cancelledAt) timeline.push({ at: r.cancelledAt, kind: 'REQUEST', text: `${label} payment request closed` });
    }
    for (const a of s.allocations) {
      timeline.push({ at: a.payment.capturedAt ?? a.createdAt, kind: 'PAYMENT', text: `${label} paid (₹${(toPaise(a.amountPaise) / 100).toLocaleString('en-IN')})${a.payment.batch ? ` in bulk payment ${a.payment.batch.publicId}` : ''}` });
      for (const r of a.refunds.filter((x) => x.status === 'PROCESSED')) timeline.push({ at: r.processedAt ?? r.createdAt, kind: 'REFUND', text: `${label} refund processed (₹${(toPaise(r.amountPaise) / 100).toLocaleString('en-IN')})` });
    }
  }
  res.json({
    booking: maskPii(req, { id: b.id, publicId: b.publicId, oemBookingId: b.oemBookingId, customerName: b.customerName, phone: b.phone, email: b.email, address: b.address, city: b.city, state: b.state, pincode: b.pincode, carModel: b.carModel, chargerSku: b.chargerSku, createdAt: b.createdAt }),
    stages: b.stages.map((s) => ({
      stage: s.stage,
      status: s.status,
      amountPaise: toPaise(s.amountPaise),
      paidAt: s.paidAt,
      openRequest: s.paymentRequests.find((r) => r.status === 'SENT') ? { id: s.paymentRequests.find((r) => r.status === 'SENT')!.id, amountPaise: toPaise(s.paymentRequests.find((r) => r.status === 'SENT')!.amountPaise) } : null,
      payments: s.allocations.map((a) => ({
        paymentId: a.paymentId,
        amountPaise: toPaise(a.amountPaise),
        refundedPaise: toPaise(a.amountRefundedPaise),
        capturedAt: a.payment.capturedAt,
        method: a.payment.method,
        batch: a.payment.batch,
        invoice: a.zohoDocuments[0] ? { id: a.zohoDocuments[0].id, invoiceNumber: invoiceLabel(a.zohoDocuments[0]), hasPdf: !!a.zohoDocuments[0].pdfPath } : null,
      })),
    })),
    timeline: timeline.sort((x, y) => y.at.getTime() - x.at.getTime()),
    // Step 7b: commissioned charger ID and warranty (own dealer only, through the central scope).
    warranty: await bookingWarrantySummary(req, b.id),
  });
});

/** Open payment requests the dealer can pay, with GST breakdown, age and "payment in progress". */
dealerPortalRouter.get('/pending', requirePermission('dealer_portal.pay', 'payments.view'), validate({ query: none }), async (_req, res) => {
  const rows = await prisma.paymentRequest.findMany({
    where: OPEN_REQUEST,
    orderBy: { createdAt: 'asc' },
    include: {
      bookingStage: { include: { booking: { select: { id: true, publicId: true, oemBookingId: true, customerName: true } } } },
      batchItems: { where: activeItemNow(), select: { batch: { select: { id: true, publicId: true, expiresAt: true } } } },
      zohoDocuments: { where: { type: 'QUOTE' }, orderBy: { createdAt: 'desc' }, take: 1, select: { zohoNumber: true, pdfPath: true } },
    },
  });
  const now = Date.now();
  res.json({
    items: rows.map((r) => ({
      requestId: r.id,
      booking: r.bookingStage.booking,
      stage: r.bookingStage.stage,
      amountPaise: toPaise(r.amountPaise),
      taxablePaise: r.taxablePaise != null ? toPaise(r.taxablePaise) : null,
      gstPaise: r.gstPaise != null ? toPaise(r.gstPaise) : null,
      gstRate: r.gstRate != null ? Number(r.gstRate) : null,
      sentAt: r.lastSentAt ?? r.createdAt,
      ageDays: Math.floor((now - r.createdAt.getTime()) / DAY_MS),
      shortUrl: r.shortUrl,
      inProgress: r.batchItems[0]?.batch ?? null,
      quote: r.zohoDocuments[0] ? { number: r.zohoDocuments[0].zohoNumber, hasPdf: !!r.zohoDocuments[0].pdfPath } : null,
    })),
  });
});

/** The Zoho quote PDF of one of the dealer's requests (dealer-scoped: another dealer's quote is not found). */
dealerPortalRouter.get('/requests/:id/quote.pdf', requirePermission('dealer_portal.pay', 'payments.view'), validate({ params: IdParams, query: none }), async (req, res) => {
  const q = await prisma.zohoDocument.findFirst({ where: { type: 'QUOTE', paymentRequestId: String(req.params.id) }, orderBy: { createdAt: 'desc' } });
  if (!q) throw new HttpError(404, 'NOT_FOUND', 'Quote not found');
  if (!q.pdfPath) throw new HttpError(409, 'PDF_NOT_READY', 'The quote PDF is not ready yet');
  res.type('application/pdf').attachment(`${(q.zohoNumber ?? q.publicId).replace(/[/\\ ]/g, '-')}.pdf`).send(await readStored(q.pdfPath));
});

dealerPortalRouter.get('/payments', requirePermission('payments.view'), validate({ query: z.object({ page: Page }).strict() }), async (req, res) => {
  const { page } = z.object({ page: Page }).parse(req.query);
  const where: Prisma.PaymentWhereInput = { status: { not: 'FAILED' } };
  const [total, rows] = await Promise.all([
    prisma.payment.count({ where }),
    prisma.payment.findMany({
      where,
      orderBy: { capturedAt: 'desc' },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: { batch: { select: { id: true, publicId: true, excessPaise: true } }, settlement: { select: { settledAt: true, utr: true } }, allocations: { include: { bookingStage: { include: { booking: { select: { publicId: true, oemBookingId: true } } } }, zohoDocuments: { ...INVOICE_OF_ALLOCATION, select: { id: true, zohoNumber: true, rawResponse: true } } } } },
    }),
  ]);
  res.json({
    page,
    total,
    totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    items: rows.map((p) => ({
      id: p.id,
      razorpayPaymentId: p.razorpayPaymentId,
      kind: p.batch ? 'BULK' : 'SINGLE',
      batch: p.batch ? { id: p.batch.id, publicId: p.batch.publicId, excessPaise: toPaise(p.batch.excessPaise) } : null,
      settlement: paymentSettlement(p),
      status: p.status,
      method: p.method,
      amountPaise: toPaise(p.amountPaise),
      refundedPaise: toPaise(p.amountRefundedPaise),
      capturedAt: p.capturedAt,
      covers: p.allocations.map((a) => ({ bookingId: a.bookingStage.booking.oemBookingId, publicId: a.bookingStage.booking.publicId, stage: a.bookingStage.stage, amountPaise: toPaise(a.amountPaise), invoice: a.zohoDocuments[0] ? { id: a.zohoDocuments[0].id, invoiceNumber: invoiceLabel(a.zohoDocuments[0]) } : null })),
    })),
  });
});

const InvoiceQuery = z
  .object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    q: z.string().trim().max(60).optional(),
    stage: z.enum(['SURVEY', 'INSTALLATION_KIT']).optional(),
    page: Page,
  })
  .strict();
dealerPortalRouter.get('/invoices', requirePermission('invoices.view'), validate({ query: InvoiceQuery }), async (req, res) => {
  const q = InvoiceQuery.parse(req.query);
  const where: Prisma.ZohoDocumentWhereInput = {
    type: 'INVOICE',
    ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: new Date(Date.parse(`${q.from}T00:00:00Z`) - IST_MS) } : {}), ...(q.to ? { lt: new Date(Date.parse(`${q.to}T00:00:00Z`) - IST_MS + DAY_MS) } : {}) } } : {}),
    ...(q.stage || q.q ? { bookingStage: { ...(q.stage ? { stage: q.stage } : {}), ...(q.q ? { booking: { OR: [{ oemBookingId: { contains: q.q, mode: 'insensitive' } }, { publicId: { contains: q.q, mode: 'insensitive' } }] } } : {}) } } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.zohoDocument.count({ where }),
    prisma.zohoDocument.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * PAGE_SIZE, take: PAGE_SIZE, include: { bookingStage: { include: { booking: { select: { publicId: true, oemBookingId: true } } } }, payment: { include: { batch: { select: { publicId: true } } } } } }),
  ]);
  res.json({
    page: q.page,
    total,
    totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    items: rows.map((i) => ({
      id: i.id,
      invoiceNumber: invoiceLabel(i),
      zohoNumber: i.zohoNumber,
      createdAt: i.documentDate ?? i.createdAt,
      bookingId: i.bookingStage?.booking.oemBookingId ?? '',
      publicId: i.bookingStage?.booking.publicId ?? '',
      stage: i.bookingStage?.stage ?? null,
      taxablePaise: toPaise(i.taxablePaise),
      gstPaise: toPaise(i.cgstPaise) + toPaise(i.sgstPaise) + toPaise(i.igstPaise),
      totalPaise: toPaise(i.amountPaise),
      hasPdf: !!i.pdfPath,
      batch: i.payment?.batch ?? null,
    })),
  });
});

dealerPortalRouter.get('/invoices/:id/pdf', requirePermission('invoices.download'), validate({ params: IdParams, query: none }), async (req, res) => {
  const inv = await prisma.zohoDocument.findUnique({ where: { id: String(req.params.id) } }); // dealer-scoped: another dealer's invoice is not found
  if (!inv || inv.type !== 'INVOICE') throw new HttpError(404, 'NOT_FOUND', 'Invoice not found');
  if (!inv.pdfPath) throw new HttpError(409, 'PDF_NOT_READY', 'The PDF is not ready yet');
  res.type('application/pdf').attachment(`${invoiceLabel(inv).replace(/[/\\ ]/g, '-')}.pdf`).send(await readStored(inv.pdfPath));
});

dealerPortalRouter.get('/refunds', requirePermission('refunds.view'), validate({ query: z.object({ page: Page }).strict() }), async (req, res) => {
  const { page } = z.object({ page: Page }).parse(req.query);
  const [total, rows] = await Promise.all([
    prisma.refund.count(),
    prisma.refund.findMany({ orderBy: { createdAt: 'desc' }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE, include: { zohoDocuments: { where: { type: 'CREDIT_NOTE', status: 'CREATED' }, select: { zohoNumber: true, pdfPath: true } }, payment: { include: { batch: { select: { publicId: true } } } }, allocation: { include: { bookingStage: { include: { booking: { select: { publicId: true, oemBookingId: true } } } } } } } }),
  ]);
  res.json({
    page,
    total,
    totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    // Dealer view: status and amounts only (no internal notes or who approved).
    items: rows.map((r) => ({
      id: r.id,
      status: r.status,
      amountPaise: toPaise(r.amountPaise),
      reason: r.allocation ? r.reason : EXCESS_REASON_DEALER,
      bookingId: r.allocation?.bookingStage.booking.oemBookingId ?? null,
      publicId: r.allocation?.bookingStage.booking.publicId ?? null,
      stage: r.allocation?.bookingStage.stage ?? null,
      batch: r.payment.batch,
      razorpayRefundId: r.razorpayRefundId,
      createdAt: r.createdAt,
      processedAt: r.processedAt,
      creditNote: r.zohoDocuments[0] ? { number: r.zohoDocuments[0].zohoNumber, hasPdf: !!r.zohoDocuments[0].pdfPath } : null,
    })),
  });
});

/** The credit note PDF of one of the dealer's refunds (dealer-scoped). */
dealerPortalRouter.get('/refunds/:id/credit-note.pdf', requirePermission('refunds.view'), validate({ params: IdParams, query: none }), async (req, res) => {
  const cn = await prisma.zohoDocument.findFirst({ where: { refundId: String(req.params.id), type: 'CREDIT_NOTE', pdfPath: { not: null } } });
  if (!cn?.pdfPath) throw new HttpError(404, 'NOT_FOUND', 'Credit note not found');
  res.type('application/pdf').attachment(`${(cn.zohoNumber ?? cn.publicId).replace(/[/\\ ]/g, '-')}.pdf`).send(await readStored(cn.pdfPath));
});
const EXCESS_REASON_DEALER = 'Already paid via link: the extra amount of a bulk payment is refunded';

const StatementQuery = ReportFilters.pick({ from: true, to: true, stage: true }).extend({ format: z.enum(['json', 'csv', 'pdf']).default('json') }).strict();
/** Dealer statement: payments, invoices, refunds in the period and open requests now (JSON, CSV or PDF). */
dealerPortalRouter.get('/statement', requirePermission('reports.view'), validate({ query: StatementQuery }), async (req, res) => {
  const q = StatementQuery.parse(req.query);
  const dealer = await prisma.dealer.findUniqueOrThrow({ where: { id: req.user!.dealerId! }, include: { oem: { select: { name: true } } } });
  const f = { from: q.from, to: q.to, stage: q.stage, dealerId: dealer.id, oemIds: [dealer.oemId] };
  if (q.format === 'csv') return void (await streamCsv('statement', f, res));
  if (q.format === 'pdf') return void (await streamPdf('statement', f, res, req.user!.name, dealer.name, null, dealer.oem.name));
  res.json(await previewReport('statement', f));
});
