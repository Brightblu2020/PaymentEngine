import { expectedSettlementDateFor } from './settlementDates.js';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { toPaise } from '../lib/money.js';
import { enqueueJob } from './jobs.js';
import { batchForOrder, captureBatch } from './paymentBatches.js';
import { cancelRequestTx, lockStages, OPEN_STATUSES, touchBooking } from './paymentRequests.js';
import { verifyWebhookSignature } from './razorpay/index.js';
import { applyRefundResult } from './refunds.js';

type Tx = Prisma.TransactionClient;

/* ---------- payload shapes (only the fields we use) ---------- */

const PaymentEntity = z
  .object({
    id: z.string(),
    amount: z.number().int(),
    status: z.string().optional(),
    method: z.string().nullish(),
    vpa: z.string().nullish(),
    fee: z.number().nullish(),
    tax: z.number().nullish(),
    error_code: z.string().nullish(),
    error_description: z.string().nullish(),
    error_reason: z.string().nullish(),
    created_at: z.number().nullish(),
    order_id: z.string().nullish(),
    notes: z.union([z.record(z.string()), z.array(z.unknown())]).nullish(),
  })
  .passthrough();

const Envelope = z
  .object({
    event: z.string(),
    created_at: z.number().optional(),
    payload: z
      .object({
        payment: z.object({ entity: PaymentEntity }).optional(),
        payment_link: z.object({ entity: z.object({ id: z.string() }).passthrough() }).optional(),
        order: z.object({ entity: z.object({ id: z.string() }).passthrough() }).optional(),
        refund: z.object({ entity: z.object({ id: z.string(), payment_id: z.string(), amount: z.number().int(), status: z.string().optional() }).passthrough() }).optional(),
      })
      .passthrough(),
  })
  .passthrough();
type Envelope = z.infer<typeof Envelope>;

export type WebhookResult = { status: number; body: Record<string, unknown> };

/**
 * Entry point for POST /webhooks/razorpay. Verifies the signature on the raw body, stores the
 * event (event ID = idempotency key), then processes it. Returns 500 on a processing error so
 * Razorpay retries; a stored-but-unprocessed event is processed again on the retry.
 */
export async function handleWebhook(rawBody: Buffer, signature: string | undefined, eventIdHeader: string | undefined): Promise<WebhookResult> {
  const valid = verifyWebhookSignature(rawBody, signature);
  let json: unknown;
  try {
    json = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return { status: 400, body: { error: 'Invalid JSON' } };
  }
  const eventName = typeof (json as { event?: unknown })?.event === 'string' ? (json as { event: string }).event : 'unknown';

  if (!valid) {
    // Kept for investigation under a random key so it can never block the real event ID.
    await prisma.webhookEvent.create({ data: { eventId: `invalid:${randomUUID()}`, event: eventName, payload: json as Prisma.InputJsonValue, signatureValid: false } });
    return { status: 400, body: { error: 'Invalid signature' } };
  }

  const eventId = eventIdHeader || `body:${createHash('sha256').update(rawBody).digest('hex')}`;
  const existing = await prisma.webhookEvent.findUnique({ where: { eventId } });
  if (existing?.processedAt) return { status: 200, body: { ok: true, duplicate: true } };
  if (!existing) {
    try {
      await prisma.webhookEvent.create({ data: { eventId, event: eventName, payload: json as Prisma.InputJsonValue, signatureValid: true } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return { status: 200, body: { ok: true, duplicate: true } };
      throw e;
    }
  }

  try {
    const parsed = Envelope.safeParse(json);
    if (!parsed.success) throw new Error(`Unexpected payload: ${parsed.error.issues[0]?.message}`);
    const outcome = await processEvent(parsed.data);
    await prisma.webhookEvent.update({ where: { eventId }, data: { processedAt: new Date(), error: null } });
    return { status: 200, body: { ok: true, outcome } };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await prisma.webhookEvent.update({ where: { eventId }, data: { error: msg.slice(0, 2000) } });
    console.error('[webhook]', eventName, msg);
    return { status: 500, body: { error: 'Processing failed' } };
  }
}

async function processEvent(ev: Envelope): Promise<string> {
  const p = ev.payload;
  switch (ev.event) {
    case 'payment_link.paid':
      if (!p.payment || !p.payment_link) throw new Error('payment_link.paid without payment/payment_link');
      return capturePayment({ linkId: p.payment_link.entity.id }, p.payment.entity);
    // Dealer bulk payment (Step 5i): an Order paid in Checkout. Either event may arrive first; both are idempotent.
    case 'order.paid':
    case 'payment.captured': {
      if (!p.payment) throw new Error(`${ev.event} without payment`);
      const orderId = p.order?.entity.id ?? p.payment.entity.order_id;
      // Payment links also use orders internally: only our batch orders are handled here.
      if (!(await batchForOrder(orderId))) return 'ignored';
      return captureBatch(orderId!, p.payment.entity);
    }
    case 'payment.failed':
      if (!p.payment) throw new Error('payment.failed without payment');
    {
      const batch = await batchForOrder(p.payment.entity.order_id);
      if (batch) {
        // The batch stays open until it expires, so the dealer can try again in Checkout.
        await prisma.auditLog.create({ data: { action: 'PAYMENT_BATCH_ATTEMPT_FAILED', entityType: 'payment_batch', entityId: batch.id, after: { razorpayPaymentId: p.payment.entity.id, reason: p.payment.entity.error_description ?? null } } });
        return 'batch_attempt_failed';
      }
      return paymentFailed(p.payment.entity);
    }
    case 'refund.processed':
    case 'refund.failed':
      if (!p.refund) throw new Error(`${ev.event} without refund`);
      return refundUpdate(p.refund.entity.id, ev.event === 'refund.processed', p.refund.entity.amount);
    default:
      // Includes qr_code.* (UPI QR was removed): answer 200 so Razorpay does not retry.
      return 'ignored';
  }
}

export type PaymentEntity = z.infer<typeof PaymentEntity>;

async function findRequestId(tx: Tx, ref: { linkId?: string; requestId?: string }) {
  const r = await tx.paymentRequest.findFirst({
    where: ref.linkId ? { razorpayLinkId: ref.linkId } : { id: ref.requestId },
    select: { id: true, bookingStage: { select: { bookingId: true } } },
  });
  return r;
}

/**
 * Payment captured. One transaction: lock the stages and the request, record the payment, mark
 * the request PAID, cancel the stage's other open request (first payment wins), move the stage
 * statuses, and queue invoice + receipt jobs.
 */
export async function capturePayment(ref: { linkId?: string }, pay: PaymentEntity, source: 'webhook' | 'poller' = 'webhook'): Promise<string> {
  return prisma.$transaction(async (tx) => {
    const found = await findRequestId(tx, ref);
    if (!found) throw new Error(`No payment request for ${ref.linkId}`);
    const bookingId = found.bookingStage.bookingId;
    await lockStages(tx, bookingId);
    await tx.$queryRaw`SELECT id FROM payment_requests WHERE id = ${found.id}::uuid FOR UPDATE`;

    if (await tx.payment.findUnique({ where: { razorpayPaymentId: pay.id } })) return 'duplicate_payment';

    const req = await tx.paymentRequest.findUniqueOrThrow({ where: { id: found.id }, include: { bookingStage: true } });
    const stage = req.bookingStage;
    const capturedAt = pay.created_at ? new Date(pay.created_at * 1000) : new Date();
    const payment = await tx.payment.create({
      data: {
        paymentRequestId: req.id,
        bookingStageId: stage.id,
        channel: req.channel,
        status: 'CAPTURED',
        amountPaise: BigInt(pay.amount),
        razorpayPaymentId: pay.id,
        method: pay.method ?? null,
        vpa: pay.vpa ?? null,
        feePaise: pay.fee != null ? BigInt(pay.fee) : null,
        taxPaise: pay.tax != null ? BigInt(pay.tax) : null,
        capturedAt,
        // T+2 working days (Step 6e); checked against Razorpay's settlements.
        expectedSettlementDate: await expectedSettlementDateFor(capturedAt, tx),
      },
    });
    await tx.auditLog.create({ data: { action: 'PAYMENT_CAPTURED', entityType: 'payment_request', entityId: req.id, after: { paymentId: payment.id, razorpayPaymentId: pay.id, amountPaise: pay.amount, method: pay.method ?? null, source } } });
    const outcome = await applyAllocation(tx, { paymentId: payment.id, requestId: req.id, amountPaise: BigInt(pay.amount), capturedAt });
    return outcome === 'applied' ? 'captured' : 'duplicate_stage_payment';
  });
}

/**
 * Applies money from a captured payment to one payment request (Step 5i: a link payment has one
 * allocation, a bulk payment one per request). Call inside the capture transaction with the booking's
 * stages locked. Creates the allocation; if the stage was not paid yet: marks the request PAID, cancels
 * the stage's other open requests (no email), moves the stage on (Survey -> INITIATE_SURVEY + kit unlocks;
 * Kit -> INITIATE_INSTALLATION) and queues invoice and receipt jobs for this allocation.
 * If the stage was already paid, the money stays on record (allocation without invoice) for a refund.
 */
export async function applyAllocation(
  tx: Prisma.TransactionClient,
  a: { paymentId: string; requestId: string; amountPaise: bigint; capturedAt: Date },
): Promise<'applied' | 'stage_already_paid'> {
  const req = await tx.paymentRequest.findUniqueOrThrow({ where: { id: a.requestId }, include: { bookingStage: true } });
  const stage = req.bookingStage;
  const bookingId = stage.bookingId;
  const allocation = await tx.paymentAllocation.create({ data: { paymentId: a.paymentId, paymentRequestId: req.id, bookingStageId: stage.id, amountPaise: a.amountPaise } });
  const audit = (action: string, entityType: string, entityId: string, after: Prisma.InputJsonValue) => tx.auditLog.create({ data: { action, entityType, entityId, after } });

  if (stage.paidAt) {
    // The stage was already paid through another request. Keep the money on record for a refund.
    await audit('DUPLICATE_PAYMENT', 'booking_stage', stage.id, { paymentId: a.paymentId, allocationId: allocation.id, amountPaise: Number(a.amountPaise) });
    await tx.paymentRequest.update({ where: { id: req.id }, data: { status: 'PAID' } });
    return 'stage_already_paid';
  }
  if (a.amountPaise !== req.amountPaise) {
    await audit('AMOUNT_MISMATCH', 'payment_request', req.id, { expectedPaise: toPaise(req.amountPaise), receivedPaise: Number(a.amountPaise) });
  }

  await tx.paymentRequest.update({ where: { id: req.id }, data: { status: 'PAID' } });
  const others = await tx.paymentRequest.findMany({ where: { bookingStageId: stage.id, id: { not: req.id }, status: { in: [...OPEN_STATUSES] } }, select: { id: true } });
  for (const o of others) await cancelRequestTx(tx, o.id, 'OTHER_REQUEST_PAID', null);

  if (stage.stage === 'SURVEY') {
    await tx.bookingStage.update({ where: { id: stage.id }, data: { status: 'INITIATE_SURVEY', paidAt: a.capturedAt } });
    const kit = await tx.bookingStage.update({
      where: { bookingId_stage: { bookingId, stage: 'INSTALLATION_KIT' } },
      data: { status: 'KIT_PAYMENT_PENDING', unlockedAt: new Date() },
    });
    await audit('STAGE_PAID', 'booking_stage', stage.id, { status: 'INITIATE_SURVEY', paymentId: a.paymentId, allocationId: allocation.id });
    await audit('KIT_UNLOCKED', 'booking_stage', kit.id, { status: 'KIT_PAYMENT_PENDING' });
    // Partner site readiness already OK: the Kit request goes out by itself (after this transaction commits).
    const b = await tx.booking.findUnique({ where: { id: bookingId }, select: { siteReadinessStatus: true, status: true } });
    if (b?.siteReadinessStatus === 'OK' && b.status === 'ACTIVE') await enqueueJob(tx, 'AUTO_KIT_REQUEST', bookingId);
  } else {
    await tx.bookingStage.update({ where: { id: stage.id }, data: { status: 'INITIATE_INSTALLATION', paidAt: a.capturedAt } });
    await audit('STAGE_PAID', 'booking_stage', stage.id, { status: 'INITIATE_INSTALLATION', paymentId: a.paymentId, allocationId: allocation.id });
  }
  await touchBooking(tx, bookingId);

  await enqueueJob(tx, 'CREATE_TAX_INVOICE', allocation.id);
  // Fallback for the 30-minute rule: if the invoice is still not ready then, send "payment received".
  await enqueueJob(tx, 'SEND_RECEIPT', allocation.id, new Date(a.capturedAt.getTime() + 30 * 60 * 1000));
  return 'applied';
}

/** A failed attempt: record it, show it on the booking, and email a same-thread notice. */
async function paymentFailed(pay: PaymentEntity): Promise<string> {
  const notes = pay.notes && !Array.isArray(pay.notes) ? pay.notes : {};
  const requestId = notes.payment_request_id;
  if (!requestId) return 'ignored_unknown_request'; // TODO(real mode): map via order_id if Razorpay omits our notes
  return prisma.$transaction(async (tx) => {
    const r = await tx.paymentRequest.findUnique({ where: { id: requestId } });
    if (!r) return 'ignored_unknown_request';
    if (await tx.payment.findUnique({ where: { razorpayPaymentId: pay.id } })) return 'duplicate_payment';
    const p = await tx.payment.create({
      data: {
        paymentRequestId: r.id,
        bookingStageId: r.bookingStageId,
        channel: r.channel,
        status: 'FAILED',
        amountPaise: BigInt(pay.amount),
        razorpayPaymentId: pay.id,
        method: pay.method ?? null,
        vpa: pay.vpa ?? null,
        errorCode: pay.error_code ?? null,
        errorReason: pay.error_description ?? pay.error_reason ?? null,
      },
    });
    await tx.auditLog.create({ data: { action: 'PAYMENT_FAILED', entityType: 'payment_request', entityId: r.id, after: { paymentId: p.id, errorCode: p.errorCode, errorReason: p.errorReason } } });
    await enqueueJob(tx, 'SEND_FAILED_NOTICE', p.id);
    return 'failure_recorded';
  });
}

/** refund.processed / refund.failed from Razorpay. */
async function refundUpdate(razorpayRefundId: string, processed: boolean, amountPaise: number): Promise<string> {
  return applyRefundResult(razorpayRefundId, processed, amountPaise);
}
