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
/** The REFUND_PROCESSED email waits up to this long for the credit note PDF, then goes without it (Step 6d). */
export const REFUND_EMAIL_GRACE_MS = 30 * 60 * 1000;

/** Refunds that still count against the payment's balance. */
const ACTIVE = ['REQUESTED', 'APPROVED', 'PROCESSING', 'PROCESSED'] as const;

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * The allocation a refund on this payment is for (Step 5i: refunds are per paid request). A link payment
 * has one allocation, used when none is given; a bulk payment needs `allocationId`.
 */
async function pickAllocation(db: Tx | typeof prisma, paymentId: string, allocationId?: string | null) {
  const all = await db.paymentAllocation.findMany({ where: { paymentId }, include: { bookingStage: true }, orderBy: { createdAt: 'asc' } });
  if (allocationId) {
    const a = all.find((x) => x.id === allocationId);
    if (!a) throw new HttpError(422, 'INVALID_ALLOCATION', 'This allocation does not belong to the payment');
    return a;
  }
  if (all.length !== 1) throw new HttpError(422, 'ALLOCATION_REQUIRED', 'This payment covers several requests: choose which one to refund');
  return all[0]!;
}

/** Unrefunded balance of one allocation (active refunds count against it). */
async function allocationBalance(db: Tx | typeof prisma, allocation: { id: string; amountPaise: bigint }) {
  const agg = await db.refund.aggregate({ where: { allocationId: allocation.id, status: { in: [...ACTIVE] } }, _sum: { amountPaise: true } });
  return toPaise(allocation.amountPaise) - toPaise(agg._sum.amountPaise);
}

export async function refundableBalance(paymentId: string, allocationId?: string | null) {
  await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
  return allocationBalance(prisma, await pickAllocation(prisma, paymentId, allocationId));
}

/**
 * Admin, Manager or Ops raise a refund for one allocation (one paid request). Never more than its
 * unrefunded balance; on a bulk payment this becomes a partial Razorpay refund of that payment.
 */
export async function requestRefund(paymentId: string, amountPaise: number, reason: string, actor: { id: string; role: Role }, ip?: string | null, allocationId?: string | null) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ status: string; amount_paise: bigint }[]>`SELECT status, amount_paise FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;
    const p = rows[0];
    if (!p) throw new HttpError(404, 'NOT_FOUND', 'Payment not found');
    if (p.status !== 'CAPTURED' && p.status !== 'PARTIALLY_REFUNDED') throw new HttpError(409, 'NOT_REFUNDABLE', `A ${p.status.toLowerCase()} payment cannot be refunded`);
    const alloc = await pickAllocation(tx, paymentId, allocationId);
    const balance = await allocationBalance(tx, alloc);
    if (amountPaise > balance) throw new HttpError(422, 'AMOUNT_TOO_HIGH', `Refund cannot exceed the unrefunded balance of ₹${(balance / 100).toLocaleString('en-IN')}`);
    if (!PARTIAL_REFUNDS_ENABLED && amountPaise !== balance) {
      throw new HttpError(422, 'PARTIAL_REFUND_PARKED', `Partial refunds are not available for now. Refund the full balance of ₹${(balance / 100).toLocaleString('en-IN')}.`);
    }
    // A survey refund while the kit is already paid is allowed, but flagged so the approver sees it.
    const stage = alloc.bookingStage;
    const kit = stage.stage === 'SURVEY' ? await tx.bookingStage.findUnique({ where: { bookingId_stage: { bookingId: stage.bookingId, stage: 'INSTALLATION_KIT' } } }) : null;
    const kitAlreadyPaid = !!kit?.paidAt;
    const refund = await tx.refund.create({ data: { paymentId, allocationId: alloc.id, amountPaise: BigInt(amountPaise), reason, requestedById: actor.id, kitAlreadyPaid } });
    await tx.auditLog.create({
      data: { actorId: actor.id, actorRole: actor.role, action: 'REFUND_REQUESTED', entityType: 'refund', entityId: refund.id, after: { paymentId, allocationId: alloc.id, amountPaise, reason, kitAlreadyPaid, bookingId: stage.bookingId }, ip: ip ?? null },
    });
    return refund;
  });
}

/**
 * Who may approve or reject a refund request:
 * - a Manager, for any request except their own;
 * - an Admin, for a request they raised themselves (saved as self-approved), or one raised by a partner API
 *   service user (e.g. a Tata Power cancel; nobody approves their own request there);
 * Ops and Accountant never.
 */
export const canDecideRefund = (actor: { id: string; role: Role }, requestedById: string, requesterIsService = false) =>
  // Callers check the refunds.approve permission first (Step 5i). Maker-checker stays: an Admin decides only
  // the requests they raised (self-approved); anyone else (a Manager, or a user granted refunds.approve)
  // decides only other people's requests.
  actor.role === 'ADMIN' ? requestedById === actor.id || requesterIsService : requestedById !== actor.id;

export async function decideRefund(refundId: string, approve: boolean, note: string | null, actor: { id: string; role: Role }, ip?: string | null) {
  const refund = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ status: string; requested_by: string; is_service: boolean }[]>`
      SELECT r.status, r.requested_by, u.is_service FROM refunds r JOIN users u ON u.id = r.requested_by WHERE r.id = ${refundId}::uuid FOR UPDATE OF r`;
    const r = rows[0];
    if (!r) throw new HttpError(404, 'NOT_FOUND', 'Refund not found');
    if (!canDecideRefund(actor, r.requested_by, r.is_service)) {
      if (actor.role === 'ADMIN') throw new HttpError(403, 'NOT_YOUR_REFUND', 'An Admin can only decide refund requests they raised or a partner API raised; a Manager decides the rest');
      throw new HttpError(403, 'SELF_APPROVAL', 'You cannot approve or reject your own refund request');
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
      // Zoho refund documents start at initiation: sales return (if ON) → credit note → PDF (Step 6d).
      prisma.job.create({ data: { type: 'CREATE_SALES_RETURN', refId: r.id } }),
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
 * Webhook result. On PROCESSED: add to the allocation's and the payment's refunded totals. When an
 * allocation is fully refunded and its stage has no other live money, the stage goes back to unpaid; a
 * fully refunded survey (kit not paid) locks the kit again and cancels any open kit request.
 * A refund without an allocation (bulk-payment excess) only changes the payment's totals.
 */
export async function applyRefundResult(razorpayRefundId: string, processed: boolean, amountPaise: number): Promise<string> {
  return prisma.$transaction(async (tx) => {
    const r = await tx.refund.findUnique({ where: { razorpayRefundId }, include: { payment: true, allocation: { include: { bookingStage: true } } } });
    if (!r) throw new Error(`No refund for ${razorpayRefundId}`);
    if (r.status === 'PROCESSED' || (!processed && r.status === 'FAILED')) return 'duplicate';

    if (!processed) {
      await tx.refund.update({ where: { id: r.id }, data: { status: 'FAILED', failureReason: 'Razorpay reported the refund as failed' } });
      await tx.auditLog.create({ data: { action: 'REFUND_FAILED', entityType: 'refund', entityId: r.id, after: { razorpayRefundId } } });
      return 'refund_failed';
    }

    const stage = r.allocation?.bookingStage ?? null;
    if (stage) await lockStages(tx, stage.bookingId);
    const refunded = toPaise(r.payment.amountRefundedPaise) + amountPaise;
    const full = refunded >= toPaise(r.payment.amountPaise);
    await tx.refund.update({ where: { id: r.id }, data: { status: 'PROCESSED', processedAt: new Date() } });
    await tx.payment.update({ where: { id: r.paymentId }, data: { amountRefundedPaise: BigInt(refunded), status: full ? 'REFUNDED' : 'PARTIALLY_REFUNDED' } });
    let allocationFull = false;
    if (r.allocation) {
      const allocRefunded = toPaise(r.allocation.amountRefundedPaise) + amountPaise;
      allocationFull = allocRefunded >= toPaise(r.allocation.amountPaise);
      await tx.paymentAllocation.update({ where: { id: r.allocation.id }, data: { amountRefundedPaise: BigInt(allocRefunded), version: { increment: 1 } } });
    }
    await tx.auditLog.create({ data: { action: 'REFUND_PROCESSED', entityType: 'refund', entityId: r.id, after: { amountPaise, totalRefundedPaise: refunded, full, allocationId: r.allocationId, allocationFull } } });
    // Zoho (Step 6d): make sure the refund documents exist (idempotent; normally done at initiation), record
    // the refund on the credit note, and email the dealer with the credit note PDF (30-minute rule).
    await enqueueJob(tx, 'CREATE_SALES_RETURN', r.id);
    await enqueueJob(tx, 'RECORD_CREDIT_NOTE_REFUND', r.id);
    await enqueueJob(tx, 'SEND_REFUND_PROCESSED', r.id);
    await enqueueJob(tx, 'SEND_REFUND_PROCESSED', r.id, new Date(Date.now() + REFUND_EMAIL_GRACE_MS));
    if (!stage) return 'refund_processed';

    // Other money still applied to this stage (another allocation not fully refunded)?
    const live = await tx.paymentAllocation.findMany({ where: { bookingStageId: stage.id, payment: { status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'] } } }, select: { amountPaise: true, amountRefundedPaise: true } });
    const liveLeft = live.filter((a) => a.amountRefundedPaise < a.amountPaise).length;
    if (allocationFull && liveLeft === 0 && stage.paidAt) {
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
