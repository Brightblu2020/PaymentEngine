import type { Role } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { toPaise } from '../lib/money.js';
import { loadTemplates } from './email.js';
import { enqueueJob } from './jobs.js';
import { cancelRequestTx, lockStages, OPEN_STATUSES, touchBooking, type Actor } from './paymentRequests.js';
import { gatewayErrorMessage, razorpay } from './razorpay/index.js';

/**
 * Partial refunds are parked (business decision, 2026-11-28): a refund must be for the full
 * refundable balance. The partial-refund code paths (PARTIALLY_REFUNDED etc.) stay in place;
 * set this to true to allow them again.
 */
export const PARTIAL_REFUNDS_ENABLED = false;

/** Refunds that still count against the payment's balance. */
const ACTIVE = ['REQUESTED', 'APPROVED', 'PROCESSING', 'PROCESSED'] as const;

export async function refundableBalance(paymentId: string) {
  const p = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
  const agg = await prisma.refund.aggregate({ where: { paymentId, status: { in: [...ACTIVE] } }, _sum: { amountPaise: true } });
  return toPaise(p.amountPaise) - toPaise(agg._sum.amountPaise);
}

/** Admin, Manager or Ops raise a refund. Never more than the unrefunded balance. */
export async function requestRefund(paymentId: string, amountPaise: number, reason: string, actor: { id: string; role: Role }, ip?: string | null) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ status: string; amount_paise: bigint }[]>`SELECT status, amount_paise FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;
    const p = rows[0];
    if (!p) throw new HttpError(404, 'NOT_FOUND', 'Payment not found');
    if (p.status !== 'CAPTURED' && p.status !== 'PARTIALLY_REFUNDED') throw new HttpError(409, 'NOT_REFUNDABLE', `A ${p.status.toLowerCase()} payment cannot be refunded`);
    const agg = await tx.refund.aggregate({ where: { paymentId, status: { in: [...ACTIVE] } }, _sum: { amountPaise: true } });
    const balance = toPaise(p.amount_paise) - toPaise(agg._sum.amountPaise);
    if (amountPaise > balance) throw new HttpError(422, 'AMOUNT_TOO_HIGH', `Refund cannot exceed the unrefunded balance of ₹${(balance / 100).toLocaleString('en-IN')}`);
    if (!PARTIAL_REFUNDS_ENABLED && amountPaise !== balance) {
      throw new HttpError(422, 'PARTIAL_REFUND_PARKED', `Partial refunds are not available for now. Refund the full balance of ₹${(balance / 100).toLocaleString('en-IN')}.`);
    }
    // A survey refund while the kit is already paid is allowed, but flagged so the approver sees it.
    const pay = await tx.payment.findUniqueOrThrow({ where: { id: paymentId }, include: { bookingStage: true } });
    const kit = pay.bookingStage.stage === 'SURVEY' ? await tx.bookingStage.findUnique({ where: { bookingId_stage: { bookingId: pay.bookingStage.bookingId, stage: 'INSTALLATION_KIT' } } }) : null;
    const kitAlreadyPaid = !!kit?.paidAt;
    const refund = await tx.refund.create({ data: { paymentId, amountPaise: BigInt(amountPaise), reason, requestedById: actor.id, kitAlreadyPaid } });
    await tx.auditLog.create({
      data: { actorId: actor.id, actorRole: actor.role, action: 'REFUND_REQUESTED', entityType: 'refund', entityId: refund.id, after: { paymentId, amountPaise, reason, kitAlreadyPaid, bookingId: pay.bookingStage.bookingId }, ip: ip ?? null },
    });
    return refund;
  });
}

/**
 * Who may approve or reject a refund request:
 * - a Manager, for any request except their own;
 * - an Admin, only for a request they raised themselves (saved as self-approved).
 * Ops and Accountant never.
 */
export const canDecideRefund = (actor: { id: string; role: Role }, requestedById: string) =>
  (actor.role === 'MANAGER' && requestedById !== actor.id) || (actor.role === 'ADMIN' && requestedById === actor.id);

export async function decideRefund(refundId: string, approve: boolean, note: string | null, actor: { id: string; role: Role }, ip?: string | null) {
  const refund = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ status: string; requested_by: string }[]>`SELECT status, requested_by FROM refunds WHERE id = ${refundId}::uuid FOR UPDATE`;
    const r = rows[0];
    if (!r) throw new HttpError(404, 'NOT_FOUND', 'Refund not found');
    if (!canDecideRefund(actor, r.requested_by)) {
      if (actor.role === 'MANAGER') throw new HttpError(403, 'SELF_APPROVAL', 'You cannot approve or reject your own refund request');
      if (actor.role === 'ADMIN') throw new HttpError(403, 'NOT_YOUR_REFUND', 'An Admin can only decide refund requests they raised; a Manager decides the rest');
      throw new HttpError(403, 'FORBIDDEN', 'You cannot approve or reject refunds');
    }
    const selfApproved = approve && r.requested_by === actor.id;
    if (r.status !== 'REQUESTED') throw new HttpError(409, 'ALREADY_DECIDED', `This refund is already ${r.status.toLowerCase()}`);
    const updated = await tx.refund.update({
      where: { id: refundId },
      data: { status: approve ? 'APPROVED' : 'REJECTED', approvedById: actor.id, decisionNote: note, decidedAt: new Date(), selfApproved },
    });
    await tx.auditLog.create({
      data: { actorId: actor.id, actorRole: actor.role, action: approve ? 'REFUND_APPROVED' : 'REFUND_REJECTED', entityType: 'refund', entityId: refundId, before: { status: 'REQUESTED' }, after: { status: updated.status, note, selfApproved }, ip: ip ?? null },
    });
    return updated;
  });
  if (approve) await submitRefund(refund.id, actor, ip);
  return prisma.refund.findUniqueOrThrow({ where: { id: refundId } });
}

/** Sends an APPROVED (or FAILED, on retry) refund to Razorpay. Result arrives by webhook. */
export async function submitRefund(refundId: string, actor: Actor, ip?: string | null) {
  const r = await prisma.refund.findUniqueOrThrow({ where: { id: refundId }, include: { payment: true } });
  if (r.status !== 'APPROVED' && r.status !== 'FAILED') throw new HttpError(409, 'NOT_RETRYABLE', `A ${r.status.toLowerCase()} refund cannot be sent`);
  try {
    const res = await razorpay().createRefund({ paymentId: r.payment.razorpayPaymentId, amountPaise: toPaise(r.amountPaise), notes: { refund_id: r.id } });
    await prisma.$transaction([
      prisma.refund.update({ where: { id: r.id }, data: { status: 'PROCESSING', razorpayRefundId: res.id, failureReason: null } }),
      // Optional "refund initiated" email (Settings > Email, off by default).
      ...((await loadTemplates()).refundInitiatedEnabled ? [prisma.job.create({ data: { type: 'SEND_REFUND_INITIATED', refId: r.id } })] : []),
      prisma.auditLog.create({ data: { actorId: actor?.id ?? null, actorRole: actor?.role ?? null, action: 'REFUND_SUBMITTED', entityType: 'refund', entityId: r.id, after: { razorpayRefundId: res.id }, ip: ip ?? null } }),
    ]);
  } catch (e) {
    const reason = gatewayErrorMessage(e);
    await prisma.$transaction([
      prisma.refund.update({ where: { id: r.id }, data: { status: 'FAILED', failureReason: reason.slice(0, 500) } }),
      prisma.auditLog.create({ data: { actorId: actor?.id ?? null, actorRole: actor?.role ?? null, action: 'REFUND_FAILED', entityType: 'refund', entityId: r.id, after: { reason }, ip: ip ?? null } }),
    ]);
  }
}

/**
 * Webhook result. On PROCESSED: add to the payment's refunded total. When a payment is fully
 * refunded, its stage goes back to unpaid; a fully refunded survey (kit not paid) locks the kit again
 * and cancels any open kit request.
 */
export async function applyRefundResult(razorpayRefundId: string, processed: boolean, amountPaise: number): Promise<string> {
  return prisma.$transaction(async (tx) => {
    const r = await tx.refund.findUnique({ where: { razorpayRefundId }, include: { payment: { include: { bookingStage: true } } } });
    if (!r) throw new Error(`No refund for ${razorpayRefundId}`);
    if (r.status === 'PROCESSED' || (!processed && r.status === 'FAILED')) return 'duplicate';

    if (!processed) {
      await tx.refund.update({ where: { id: r.id }, data: { status: 'FAILED', failureReason: 'Razorpay reported the refund as failed' } });
      await tx.auditLog.create({ data: { action: 'REFUND_FAILED', entityType: 'refund', entityId: r.id, after: { razorpayRefundId } } });
      return 'refund_failed';
    }

    const stage = r.payment.bookingStage;
    await lockStages(tx, stage.bookingId);
    const refunded = toPaise(r.payment.amountRefundedPaise) + amountPaise;
    const full = refunded >= toPaise(r.payment.amountPaise);
    await tx.refund.update({ where: { id: r.id }, data: { status: 'PROCESSED', processedAt: new Date() } });
    await tx.payment.update({ where: { id: r.paymentId }, data: { amountRefundedPaise: BigInt(refunded), status: full ? 'REFUNDED' : 'PARTIALLY_REFUNDED' } });
    await tx.auditLog.create({ data: { action: 'REFUND_PROCESSED', entityType: 'refund', entityId: r.id, after: { amountPaise, totalRefundedPaise: refunded, full } } });
    // Credit note in Zoho through the adapter (mock: no-op until Step 4), and the dealer email.
    await enqueueJob(tx, 'CREATE_CREDIT_NOTE', r.id);
    await enqueueJob(tx, 'SEND_REFUND_PROCESSED', r.id);

    const capturedLeft = await tx.payment.count({ where: { bookingStageId: stage.id, status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED'] } } });
    if (full && capturedLeft === 0 && stage.paidAt) {
      const kit = await tx.bookingStage.findUniqueOrThrow({ where: { bookingId_stage: { bookingId: stage.bookingId, stage: 'INSTALLATION_KIT' } } });
      if (stage.stage === 'SURVEY' && !kit.paidAt) {
        await tx.bookingStage.update({ where: { id: stage.id }, data: { status: 'PAUSE', paidAt: null } });
        await tx.bookingStage.update({ where: { id: kit.id }, data: { status: 'LOCKED', unlockedAt: null } });
        const open = await tx.paymentRequest.findMany({ where: { bookingStageId: kit.id, status: { in: [...OPEN_STATUSES] } }, select: { id: true } });
        for (const o of open) await cancelRequestTx(tx, o.id, 'SURVEY_REFUNDED', null);
        await tx.auditLog.create({ data: { action: 'KIT_RELOCKED', entityType: 'booking_stage', entityId: kit.id, after: { reason: 'Survey fully refunded before kit payment' } } });
      } else if (stage.stage === 'INSTALLATION_KIT') {
        await tx.bookingStage.update({ where: { id: stage.id }, data: { status: 'KIT_PAYMENT_PENDING', paidAt: null } });
        await tx.auditLog.create({ data: { action: 'STAGE_UNPAID', entityType: 'booking_stage', entityId: stage.id, after: { reason: 'Kit fully refunded' } } });
      }
      // A survey refunded after the kit is paid leaves both stages as they are (handled manually).
    }
    await touchBooking(tx, stage.bookingId);
    return 'refund_processed';
  });
}
