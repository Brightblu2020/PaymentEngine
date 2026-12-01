import { Router } from 'express';
import { z } from 'zod';
import { env } from '../env.js';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { toPaise } from '../lib/money.js';
import { none, validate } from '../lib/validate.js';
import { captureBatch, createBatch, MAX_BATCH_ITEMS } from '../services/paymentBatches.js';
import { mockPaymentId } from '../services/razorpay/mock.js';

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
dealerPortalRouter.post('/payment-batches', validate({ body: CreateBody, query: none }), async (req, res) => {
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
      name: 'BrightBlu',
      description: `${batch.itemCount} payment(s) – ${batch.publicId}`,
      prefill: { name: dealer.name, email: req.user!.email },
      notes: { batch_public_id: batch.publicId },
    },
  });
});

/** Status of a batch (the portal polls it after Checkout: confirmation comes only from Razorpay). */
dealerPortalRouter.get('/payment-batches/:id', validate({ params: IdParams, query: none }), async (req, res) => {
  const batch = await prisma.paymentBatch.findUnique({
    where: { id: String(req.params.id) },
    include: { items: { include: { paymentRequest: { include: { bookingStage: { include: { booking: { select: { publicId: true, oemBookingId: true } } } } } }, allocation: { include: { invoice: { select: { id: true, invoiceNumber: true } } } } } } },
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
      invoice: i.allocation?.invoice ?? null,
    })),
  });
});

/** Mock mode only: stands in for Razorpay Checkout + the order.paid webhook. */
dealerPortalRouter.post('/payment-batches/:id/simulate', validate({ params: IdParams, body: SimulateBody, query: none }), async (req, res) => {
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
