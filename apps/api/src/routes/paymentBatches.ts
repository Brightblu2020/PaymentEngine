import { INVOICE_OF_ALLOCATION, invoiceLabel } from '../services/invoices.js';
import type { Prisma } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { toPaise } from '../lib/money.js';
import { none, validate } from '../lib/validate.js';

const IdParams = z.object({ id: z.string() }).strict();
const ListQuery = z
  .object({
    status: z.enum(['CREATED', 'PAID', 'FAILED', 'EXPIRED', 'PARTIALLY_APPLIED']).optional(),
    dealerId: z.string().uuid().optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
  })
  .strict();

/** /api/v1/payment-batches (Admin, Manager, Accountant): dealer bulk payments and their items. OEM-scoped. */
export const paymentBatchRouter = Router();

paymentBatchRouter.get('/', validate({ query: ListQuery }), async (req, res) => {
  const q = ListQuery.parse(req.query);
  const where: Prisma.PaymentBatchWhereInput = { ...(q.status ? { status: q.status } : {}), ...(q.dealerId ? { dealerId: q.dealerId } : {}) };
  const [total, rows] = await Promise.all([
    prisma.paymentBatch.count({ where }),
    prisma.paymentBatch.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (q.page - 1) * 20,
      take: 20,
      include: { dealer: { select: { id: true, name: true, dealerCode: true } }, oem: { select: { name: true } }, createdBy: { select: { name: true } }, payment: { select: { razorpayPaymentId: true } } },
    }),
  ]);
  res.json({
    page: q.page,
    total,
    totalPages: Math.max(1, Math.ceil(total / 20)),
    items: rows.map((b) => ({
      id: b.id,
      publicId: b.publicId,
      status: b.status,
      oemName: b.oem.name,
      dealer: b.dealer,
      createdBy: b.createdBy.name,
      itemCount: b.itemCount,
      totalPaise: toPaise(b.totalPaise),
      excessPaise: toPaise(b.excessPaise),
      razorpayOrderId: b.razorpayOrderId,
      razorpayPaymentId: b.payment?.razorpayPaymentId ?? null,
      createdAt: b.createdAt,
      paidAt: b.paidAt,
      expiresAt: b.expiresAt,
    })),
  });
});

/** One batch with its items: booking, stage, amount, status, allocation and invoice. By id or BTCH- public id. */
paymentBatchRouter.get('/:id', validate({ params: IdParams, query: none }), async (req, res) => {
  const ref = String(req.params.id);
  const b = await prisma.paymentBatch.findFirst({
    where: /^[0-9a-f-]{36}$/i.test(ref) ? { id: ref } : { publicId: ref.toUpperCase() },
    include: {
      dealer: { select: { id: true, name: true, dealerCode: true } },
      oem: { select: { name: true } },
      createdBy: { select: { name: true, email: true } },
      payment: { include: { refunds: { select: { id: true, amountPaise: true, status: true, reason: true, allocationId: true } } } },
      items: { include: { paymentRequest: { include: { bookingStage: { include: { booking: { select: { id: true, publicId: true, oemBookingId: true } } } } } }, allocation: { include: { zohoDocuments: { ...INVOICE_OF_ALLOCATION, select: { id: true, zohoNumber: true, rawResponse: true, status: true } } } } } },
    },
  });
  if (!b) throw new HttpError(404, 'NOT_FOUND', 'Payment batch not found');
  res.json({
    id: b.id,
    publicId: b.publicId,
    status: b.status,
    oemName: b.oem.name,
    dealer: b.dealer,
    createdBy: b.createdBy,
    totalPaise: toPaise(b.totalPaise),
    excessPaise: toPaise(b.excessPaise),
    itemCount: b.itemCount,
    razorpayOrderId: b.razorpayOrderId,
    payment: b.payment ? { id: b.payment.id, razorpayPaymentId: b.payment.razorpayPaymentId, amountPaise: toPaise(b.payment.amountPaise), status: b.payment.status, method: b.payment.method } : null,
    excessRefunds: (b.payment?.refunds ?? []).filter((r) => !r.allocationId).map((r) => ({ id: r.id, amountPaise: toPaise(r.amountPaise), status: r.status, reason: r.reason })),
    createdAt: b.createdAt,
    paidAt: b.paidAt,
    expiresAt: b.expiresAt,
    items: b.items.map((i) => ({
      id: i.id,
      status: i.status,
      amountPaise: toPaise(i.amountPaise),
      requestId: i.paymentRequestId,
      requestStatus: i.paymentRequest.status,
      booking: i.paymentRequest.bookingStage.booking,
      stage: i.paymentRequest.bookingStage.stage,
      allocationId: i.allocationId,
      invoice: i.allocation?.zohoDocuments[0] ? { id: i.allocation.zohoDocuments[0].id, invoiceNumber: invoiceLabel(i.allocation.zohoDocuments[0]), zohoNumber: i.allocation.zohoDocuments[0].zohoNumber, status: i.allocation.zohoDocuments[0].status } : null,
    })),
  });
});
