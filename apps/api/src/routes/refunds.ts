import type { Prisma } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import {can, requirePermission } from '../auth/middleware.js';
import { HttpError } from '../lib/errors.js';
import { prisma } from '../lib/db.js';
import { getOemScope, scopeWhere } from '../services/oemScope.js';
import { assertAccessTo } from '../services/bookingRef.js';
import { toPaise } from '../lib/money.js';
import { none, validate } from '../lib/validate.js';
import { canDecideRefund, decideRefund, refundableBalance, requestRefund, submitRefund } from '../services/refunds.js';
import { REFUND_DOCS_SELECT, refundDocsView, retryRefundDocuments } from '../services/creditNotes.js';
import { readStored } from '../services/storage.js';

/** Manager (not own) or Admin (own only); decideRefund checks the rest. */
const IdParams = z.object({ id: z.string().uuid() });
const RequestBody = z
  .object({
    amountPaise: z.number().int().positive(),
    reason: z.string().trim().min(5, 'Give a reason (5+ characters)').max(500),
    /** Which paid request to refund; needed only for a bulk payment (several allocations). */
    allocationId: z.string().uuid().optional(),
  })
  .strict();
const RefundableQuery = z.object({ allocationId: z.string().uuid().optional() }).strict();
const DecisionBody = z.object({ note: z.string().trim().max(500).optional() }).strict();
const ListQuery = z
  .object({
    tab: z.enum(['all', 'awaiting', 'closed']).default('all'),
    status: z.enum(['REQUESTED', 'APPROVED', 'REJECTED', 'PROCESSING', 'PROCESSED', 'FAILED']).optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
  })
  .strict();

/** Mounted under /api/v1/payments */
export const paymentRefundRouter = Router();

paymentRefundRouter.get('/:id/refundable', requirePermission('refunds.request'), validate({ params: IdParams, query: RefundableQuery }), async (req, res) => {
  await assertAccessTo(req, 'payment', String(req.params.id));
  res.json({ balancePaise: await refundableBalance(String(req.params.id), RefundableQuery.parse(req.query).allocationId) });
});

paymentRefundRouter.post('/:id/refunds', requirePermission('refunds.request'), validate({ params: IdParams, body: RequestBody, query: none }), async (req, res) => {
  await assertAccessTo(req, 'payment', String(req.params.id));
  const b = req.body as z.infer<typeof RequestBody>;
  const r = await requestRefund(String(req.params.id), b.amountPaise, b.reason, req.user!, req.ip, b.allocationId);
  res.status(201).json({ id: r.id, kitAlreadyPaid: r.kitAlreadyPaid });
});

/** "Awaiting my approval": a Manager sees others' requests, an Admin sees their own. */
const awaitingFor = (me: { id: string; role: string }, canApprove: boolean): Prisma.RefundWhereInput =>
  !canApprove
    ? { id: { in: [] } }
    : me.role === 'ADMIN'
      ? { OR: [{ requestedById: me.id }, { requestedBy: { isService: true } }] }
      : { requestedById: { not: me.id } };

/** Mounted under /api/v1/refunds */
export const refundRouter = Router();

refundRouter.get('/', requirePermission('refunds.view'), validate({ query: ListQuery }), async (req, res) => {
  const q = ListQuery.parse(req.query);
  const me = req.user!;
  const scope = await getOemScope(req);
  const inScope = scopeWhere.refund(scope.ids);
  const tabWhere: Prisma.RefundWhereInput =
    q.tab === 'awaiting'
      ? { status: 'REQUESTED', ...awaitingFor(me, can(req, 'refunds.approve')) }
      : q.tab === 'closed'
        ? { status: { in: ['PROCESSED', 'REJECTED'] } }
        : q.status
          ? { status: q.status }
          : {};
  const where: Prisma.RefundWhereInput = { AND: [tabWhere, inScope] };
  const [total, rows, counts, processedSum] = await Promise.all([
    prisma.refund.count({ where }),
    prisma.refund.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (q.page - 1) * 20,
      take: 20,
      include: {
        requestedBy: { select: { id: true, name: true, role: true, isService: true } },
        approvedBy: { select: { name: true } },
        payment: { select: { razorpayPaymentId: true, amountPaise: true } },
        // The paid request this refund is for (null only for bulk-payment excess).
        zohoDocuments: REFUND_DOCS_SELECT,
        allocation: { select: { amountPaise: true, bookingStage: { select: { stage: true, booking: { select: { publicId: true, oemBookingId: true, oem: { select: { name: true } }, customerName: true, dealer: { select: { name: true } } } } } } } },
      },
    }),
    prisma.refund.groupBy({ by: ['status'], where: inScope, _count: true, _sum: { amountPaise: true } }),
    prisma.refund.aggregate({ where: { status: 'PROCESSED', ...inScope }, _sum: { amountPaise: true }, _count: true }),
  ]);
  const awaitingMine = can(req, 'refunds.approve') ? await prisma.refund.count({ where: { AND: [{ status: 'REQUESTED', ...awaitingFor(me, true) }, inScope] } }) : 0;
  const c = (s: string) => counts.find((x) => x.status === s);
  res.json({
    page: q.page,
    pageSize: 20,
    total,
    totalPages: Math.max(1, Math.ceil(total / 20)),
    summary: {
      all: counts.reduce((n, x) => n + x._count, 0),
      awaitingMine,
      closed: (c('PROCESSED')?._count ?? 0) + (c('REJECTED')?._count ?? 0),
      requestedPaise: toPaise(c('REQUESTED')?._sum.amountPaise),
      requestedCount: c('REQUESTED')?._count ?? 0,
      processedPaise: toPaise(processedSum._sum.amountPaise),
      processedCount: processedSum._count,
    },
    items: rows.map((r) => ({
      id: r.id,
      status: r.status,
      amountPaise: toPaise(r.amountPaise),
      reason: r.reason,
      kitAlreadyPaid: r.kitAlreadyPaid,
      razorpayRefundId: r.razorpayRefundId,
      failureReason: r.failureReason,
      decisionNote: r.decisionNote,
      zoho: refundDocsView(r.zohoDocuments),
      createdAt: r.createdAt,
      decidedAt: r.decidedAt,
      processedAt: r.processedAt,
      requestedBy: r.requestedBy,
      approvedBy: r.approvedBy?.name ?? null,
      razorpayPaymentId: r.payment.razorpayPaymentId,
      paymentAmountPaise: toPaise(r.payment.amountPaise),
      allocationAmountPaise: r.allocation ? toPaise(r.allocation.amountPaise) : null,
      stage: r.allocation?.bookingStage.stage ?? null,
      bookingId: r.allocation?.bookingStage.booking.oemBookingId ?? null,
      publicId: r.allocation?.bookingStage.booking.publicId ?? null,
      oemName: r.allocation?.bookingStage.booking.oem.name ?? null,
      customerName: r.allocation?.bookingStage.booking.customerName ?? null,
      dealerName: r.allocation?.bookingStage.booking.dealer.name ?? null,
      selfApproved: r.selfApproved,
      canDecide: r.status === 'REQUESTED' && can(req, 'refunds.approve') && canDecideRefund(me, r.requestedById, r.requestedBy.isService),
    })),
  });
});

refundRouter.post('/:id/approve', requirePermission('refunds.approve'), validate({ params: IdParams, body: DecisionBody, query: none }), async (req, res) => {
  await assertAccessTo(req, 'refund', String(req.params.id));
  const r = await decideRefund(String(req.params.id), true, (req.body as z.infer<typeof DecisionBody>).note ?? null, req.user!, req.ip);
  res.json({ id: r.id, status: r.status });
});

refundRouter.post('/:id/reject', requirePermission('refunds.approve'), validate({ params: IdParams, body: DecisionBody, query: none }), async (req, res) => {
  await assertAccessTo(req, 'refund', String(req.params.id));
  const r = await decideRefund(String(req.params.id), false, (req.body as z.infer<typeof DecisionBody>).note ?? null, req.user!, req.ip);
  res.json({ id: r.id, status: r.status });
});

/** Retry a FAILED refund. Same people as approval (a Manager, or the Admin who raised it). */
/** The Zoho credit note PDF of a refund; only through the API. */
refundRouter.get('/:id/credit-note.pdf', requirePermission('invoices.download'), validate({ params: IdParams, query: none }), async (req, res) => {
  await assertAccessTo(req, 'refund', String(req.params.id));
  const cn = await prisma.zohoDocument.findFirst({ where: { refundId: String(req.params.id), type: 'CREDIT_NOTE', pdfPath: { not: null } } });
  if (!cn?.pdfPath) throw new HttpError(404, 'NOT_FOUND', 'No credit note PDF for this refund');
  res.type('application/pdf').attachment(`${(cn.zohoNumber ?? cn.publicId).replace(/[/\\ ]/g, '-')}.pdf`).send(await readStored(cn.pdfPath));
});

/** Retry the Zoho refund documents (sales return, credit note, refund entry) of a refund (Step 6d). Audited. */
refundRouter.post('/:id/zoho-retry', requirePermission('invoices.retry'), validate({ params: IdParams, query: none }), async (req, res) => {
  await assertAccessTo(req, 'refund', String(req.params.id));
  const id = String(req.params.id);
  if (!(await prisma.refund.findUnique({ where: { id }, select: { id: true } }))) throw new HttpError(404, 'NOT_FOUND', 'Refund not found');
  await retryRefundDocuments(id);
  await prisma.auditLog.create({ data: { actorId: req.user!.id, actorRole: req.user!.role, action: 'REFUND_DOCUMENTS_RETRIED', entityType: 'refund', entityId: id, ip: req.ip } });
  res.json({ ok: true });
});

refundRouter.post('/:id/retry', requirePermission('refunds.approve'), validate({ params: IdParams, query: none }), async (req, res) => {
  await assertAccessTo(req, 'refund', String(req.params.id));
  const existing = await prisma.refund.findUnique({ where: { id: String(req.params.id) }, select: { requestedById: true, requestedBy: { select: { isService: true } } } });
  if (!existing) throw new HttpError(404, 'NOT_FOUND', 'Refund not found');
  if (!canDecideRefund(req.user!, existing.requestedById, existing.requestedBy.isService)) throw new HttpError(403, 'FORBIDDEN', 'You cannot retry this refund');
  await submitRefund(String(req.params.id), req.user!, req.ip);
  const r = await prisma.refund.findUniqueOrThrow({ where: { id: String(req.params.id) } });
  res.json({ id: r.id, status: r.status });
});
