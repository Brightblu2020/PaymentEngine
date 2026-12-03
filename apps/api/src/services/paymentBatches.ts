import { expectedSettlementDateFor } from './settlementDates.js';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { toPaise } from '../lib/money.js';
import { enqueueJob } from './jobs.js';
import { applyAllocation, type PaymentEntity } from './payments.js';
import { lockStages, OPEN_STATUSES } from './paymentRequests.js';
import { gatewayErrorMessage, razorpay } from './razorpay/index.js';

type Tx = Prisma.TransactionClient;

/** A batch can be paid in Checkout for 30 minutes; then its items are free to be selected again. */
export const BATCH_TTL_MS = 30 * 60 * 1000;
export const MAX_BATCH_ITEMS = 100;
export const EXCESS_REFUND_REASON = 'Already paid via link';

/** Items of a CREATED, not yet expired batch block those requests from any other batch. */
const activeItem = (now = new Date()): Prisma.PaymentBatchItemWhereInput => ({ status: 'PENDING', batch: { status: 'CREATED', expiresAt: { gt: now } } });

/**
 * A dealer user selects open payment requests and gets one Razorpay Order for the total (Step 5i).
 * Runs inside the dealer's request scope, so requests of other dealers are simply not found.
 * Every item is re-checked under a row lock: still SENT and unpaid, this dealer's, the amount the dealer
 * saw, and not in another active batch.
 */
export async function createBatch(user: { id: string; oemId: string | null; dealerId: string | null }, items: { requestId: string; amountPaise: number }[], ip?: string | null) {
  if (!user.dealerId || !user.oemId) throw new HttpError(403, 'FORBIDDEN', 'Only dealer users can create bulk payments');
  const ids = [...new Set(items.map((i) => i.requestId))];
  if (ids.length !== items.length) throw new HttpError(422, 'DUPLICATE_ITEMS', 'A request is selected twice');
  if (ids.length === 0 || ids.length > MAX_BATCH_ITEMS) throw new HttpError(422, 'BATCH_SIZE', `Select 1 to ${MAX_BATCH_ITEMS} payments`);

  const batch = await prisma.$transaction(async (tx) => {
    // Lock in a fixed order so two concurrent batches cannot deadlock.
    await tx.$queryRaw`SELECT id FROM payment_requests WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
    const reqs = await tx.paymentRequest.findMany({ where: { id: { in: ids } }, include: { bookingStage: { include: { booking: { select: { dealerId: true, oemId: true, oemBookingId: true } } } } } });
    const problems: { requestId: string; reason: string }[] = [];
    for (const it of items) {
      const r = reqs.find((x) => x.id === it.requestId);
      if (!r || r.bookingStage.booking.dealerId !== user.dealerId) problems.push({ requestId: it.requestId, reason: 'NOT_FOUND' });
      else if (r.status !== 'SENT' || r.bookingStage.paidAt) problems.push({ requestId: it.requestId, reason: 'NOT_OPEN' });
      else if (toPaise(r.amountPaise) !== it.amountPaise) problems.push({ requestId: it.requestId, reason: 'AMOUNT_CHANGED' });
    }
    const busy = await tx.paymentBatchItem.findMany({ where: { paymentRequestId: { in: ids }, ...activeItem() }, select: { paymentRequestId: true } });
    for (const b of busy) problems.push({ requestId: b.paymentRequestId, reason: 'PAYMENT_IN_PROGRESS' });
    if (problems.length) throw new HttpError(409, 'ITEMS_NOT_PAYABLE', 'Some selected payments cannot be paid now. Refresh the list and try again.', { problems });

    const total = reqs.reduce((n, r) => n + r.amountPaise, 0n);
    const created = await tx.paymentBatch.create({
      data: {
        oemId: user.oemId!,
        dealerId: user.dealerId!,
        createdById: user.id,
        totalPaise: total,
        itemCount: reqs.length,
        expiresAt: new Date(Date.now() + BATCH_TTL_MS),
        items: { create: reqs.map((r) => ({ paymentRequestId: r.id, amountPaise: r.amountPaise })) },
      },
    });
    await tx.auditLog.create({ data: { actorId: user.id, actorRole: 'DEALER_USER', action: 'PAYMENT_BATCH_CREATED', entityType: 'payment_batch', entityId: created.id, after: { publicId: created.publicId, totalPaise: Number(total), items: reqs.length, requestIds: ids }, ip: ip ?? null } });
    await enqueueJob(tx, 'EXPIRE_PAYMENT_BATCH', created.id, created.expiresAt);
    return created;
  });

  // The order is created after the commit (no external call inside the lock). If it fails, the batch is
  // closed at once so its items are free again.
  try {
    const order = await razorpay().createOrder({ amountPaise: Number(batch.totalPaise), receipt: batch.publicId, notes: { batch_id: batch.id, batch_public_id: batch.publicId, dealer_id: user.dealerId } });
    return await prisma.$transaction(async (tx) => {
      await tx.auditLog.create({ data: { action: 'PAYMENT_BATCH_ORDER_CREATED', entityType: 'payment_batch', entityId: batch.id, after: { razorpayOrderId: order.id } } });
      return tx.paymentBatch.update({ where: { id: batch.id }, data: { razorpayOrderId: order.id } });
    });
  } catch (e) {
    await prisma.$transaction([
      prisma.paymentBatch.update({ where: { id: batch.id }, data: { status: 'FAILED' } }),
      prisma.paymentBatchItem.updateMany({ where: { batchId: batch.id, status: 'PENDING' }, data: { status: 'RELEASED' } }),
      prisma.auditLog.create({ data: { action: 'PAYMENT_BATCH_FAILED', entityType: 'payment_batch', entityId: batch.id, after: { reason: gatewayErrorMessage(e) } } }),
    ]);
    throw new HttpError(502, 'GATEWAY_ERROR', 'Could not start the payment. Please try again.');
  }
}

/**
 * Order paid (webhook order.paid / payment.captured, poller or reconciliation). One transaction:
 * record the payment, then for every item that is still open create an allocation (its request becomes
 * PAID, the stage moves on, invoice + receipt jobs are queued) and cancel the item's own payment link at
 * Razorpay (no email). An item already paid or cancelled meanwhile is EXCESS: the batch becomes
 * PARTIALLY_APPLIED and a refund request for the excess is raised for normal approval.
 * Idempotent by the Razorpay payment ID and by the batch's payment.
 */
export async function captureBatch(orderId: string, pay: PaymentEntity, source: 'webhook' | 'poller' | 'reconciliation' | 'simulator' = 'webhook'): Promise<string> {
  return prisma.$transaction(
    async (tx) => {
      const [locked] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM payment_batches WHERE razorpay_order_id = ${orderId} FOR UPDATE`;
      if (!locked) throw new Error(`No payment batch for order ${orderId}`);
      if (await tx.payment.findUnique({ where: { razorpayPaymentId: pay.id } })) return 'duplicate_payment';
      const batch = await tx.paymentBatch.findUniqueOrThrow({ where: { id: locked.id }, include: { items: { include: { paymentRequest: { include: { bookingStage: true } } } } } });
      if (batch.paymentId) return 'duplicate_batch_payment';

      const capturedAt = pay.created_at ? new Date(pay.created_at * 1000) : new Date();
      const payment = await tx.payment.create({
        data: {
          channel: 'RAZORPAY_ORDER',
          status: 'CAPTURED',
          amountPaise: BigInt(pay.amount),
          razorpayPaymentId: pay.id,
          method: pay.method ?? null,
          vpa: pay.vpa ?? null,
          feePaise: pay.fee != null ? BigInt(pay.fee) : null,
          taxPaise: pay.tax != null ? BigInt(pay.tax) : null,
          capturedAt,
          expectedSettlementDate: await expectedSettlementDateFor(capturedAt, tx),
        },
      });
      await tx.auditLog.create({ data: { action: 'PAYMENT_CAPTURED', entityType: 'payment_batch', entityId: batch.id, after: { paymentId: payment.id, razorpayPaymentId: pay.id, razorpayOrderId: orderId, amountPaise: pay.amount, method: pay.method ?? null, source } } });
      if (pay.amount !== toPaise(batch.totalPaise)) {
        await tx.auditLog.create({ data: { action: 'AMOUNT_MISMATCH', entityType: 'payment_batch', entityId: batch.id, after: { expectedPaise: toPaise(batch.totalPaise), receivedPaise: pay.amount } } });
      }

      let excess = 0n;
      let applied = 0;
      // Lock bookings in a fixed order (same rule as everywhere: stages first).
      const items = [...batch.items].sort((a, b) => a.paymentRequest.bookingStage.bookingId.localeCompare(b.paymentRequest.bookingStage.bookingId));
      for (const it of items) {
        await lockStages(tx, it.paymentRequest.bookingStage.bookingId);
        const req = await tx.paymentRequest.findUniqueOrThrow({ where: { id: it.paymentRequestId }, include: { bookingStage: true } });
        const open = (OPEN_STATUSES as readonly string[]).includes(req.status) && !req.bookingStage.paidAt;
        if (!open) {
          excess += it.amountPaise;
          await tx.paymentBatchItem.update({ where: { id: it.id }, data: { status: 'EXCESS' } });
          await tx.auditLog.create({ data: { action: 'PAYMENT_BATCH_ITEM_EXCESS', entityType: 'payment_request', entityId: req.id, after: { batchId: batch.id, paymentId: payment.id, amountPaise: Number(it.amountPaise), requestStatus: req.status } } });
          continue;
        }
        await applyAllocation(tx, { paymentId: payment.id, requestId: req.id, amountPaise: it.amountPaise, capturedAt });
        const allocation = await tx.paymentAllocation.findUniqueOrThrow({ where: { paymentId_bookingStageId: { paymentId: payment.id, bookingStageId: req.bookingStageId } } });
        await tx.paymentBatchItem.update({ where: { id: it.id }, data: { status: 'APPLIED', allocationId: allocation.id } });
        // The item's own link must not be paid again: cancel it at Razorpay (no cancellation email).
        if (req.razorpayLinkId) await enqueueJob(tx, 'CANCEL_GATEWAY_REQUEST', req.id);
        applied++;
      }

      const status = excess > 0n ? 'PARTIALLY_APPLIED' : 'PAID';
      await tx.paymentBatch.update({ where: { id: batch.id }, data: { status, paymentId: payment.id, paidAt: capturedAt, excessPaise: excess, version: { increment: 1 } } });
      await tx.auditLog.create({ data: { action: status === 'PAID' ? 'PAYMENT_BATCH_PAID' : 'PAYMENT_BATCH_PARTIALLY_APPLIED', entityType: 'payment_batch', entityId: batch.id, before: { status: batch.status }, after: { status, applied, excessPaise: Number(excess) } } });
      if (excess > 0n) {
        // Money for items paid another way goes back to the dealer: a normal refund request (maker-checker).
        const refund = await tx.refund.create({ data: { paymentId: payment.id, allocationId: null, amountPaise: excess, reason: `${EXCESS_REFUND_REASON} (bulk payment ${batch.publicId})`, requestedById: batch.createdById } });
        await tx.auditLog.create({ data: { action: 'REFUND_REQUESTED', entityType: 'refund', entityId: refund.id, after: { paymentId: payment.id, batchId: batch.id, amountPaise: Number(excess), reason: refund.reason, automatic: true } } });
      }
      return status === 'PAID' ? 'batch_paid' : 'batch_partially_applied';
    },
    { timeout: 120_000, maxWait: 30_000 },
  );
}

/** Job EXPIRE_PAYMENT_BATCH: an unpaid batch closes after 30 minutes and frees its items. */
export async function expireBatch(batchId: string) {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM payment_batches WHERE id = ${batchId}::uuid FOR UPDATE`;
    const b = await tx.paymentBatch.findUnique({ where: { id: batchId } });
    if (!b || b.status !== 'CREATED' || b.expiresAt > new Date()) return;
    await tx.paymentBatch.update({ where: { id: b.id }, data: { status: 'EXPIRED', version: { increment: 1 } } });
    await tx.paymentBatchItem.updateMany({ where: { batchId: b.id, status: 'PENDING' }, data: { status: 'RELEASED' } });
    await tx.auditLog.create({ data: { action: 'PAYMENT_BATCH_EXPIRED', entityType: 'payment_batch', entityId: b.id, before: { status: 'CREATED' }, after: { status: 'EXPIRED' } } });
  });
}

/** The batch paid with this Razorpay order, if any (links also use orders internally). */
export const batchForOrder = (orderId: string | null | undefined) => (orderId ? prisma.paymentBatch.findUnique({ where: { razorpayOrderId: orderId }, select: { id: true } }) : Promise.resolve(null));

/** Payment batches whose order may still get a payment: the poller checks them (safety net for a missed webhook). */
export async function pollOpenBatches() {
  const open = await prisma.paymentBatch.findMany({ where: { status: { in: ['CREATED', 'EXPIRED'] }, razorpayOrderId: { not: null }, createdAt: { gt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) } }, select: { razorpayOrderId: true } });
  let captured = 0;
  for (const b of open) {
    const payments = await razorpay().fetchOrderPayments(b.razorpayOrderId!);
    for (const p of payments.filter((x) => x.status === 'captured')) {
      const r = await captureBatch(b.razorpayOrderId!, p as PaymentEntity, 'poller');
      if (r === 'batch_paid' || r === 'batch_partially_applied') captured++;
    }
  }
  return { checked: open.length, captured };
}
