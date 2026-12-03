import { settlementFindings, syncSettlements } from './settlements.js';
import { invoiceLabel } from './invoices.js';
import type { Prisma, ReconRunType, Role } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { toPaise } from '../lib/money.js';
import { batchForOrder, captureBatch } from './paymentBatches.js';
import { capturePayment, type PaymentEntity } from './payments.js';
import { pollOpenRequests } from './poller.js';
import { gatewayErrorMessage, razorpay } from './razorpay/index.js';

export const MISMATCH_KINDS = [
  'PAID_IN_RAZORPAY_NOT_IN_DB',
  'AMOUNT_MISMATCH',
  'INVOICE_MISSING',
  'RECEIPT_NOT_SENT',
  'DUPLICATE_PAYMENT_FOR_STAGE',
  'REFUND_MISMATCH',
  'SETTLEMENT_PENDING', // before Step 6e; now SETTLEMENT_LATE
  'SETTLEMENT_LATE',
  'SETTLEMENT_MISSING_PAYMENT',
  'SETTLEMENT_FEE_MISMATCH',
  // Dealer bulk payments (Step 5i)
  'BATCH_TOTAL_MISMATCH',
  'BULK_EXCESS_NOT_REFUNDED',
  // Zoho Books documents (Step 6c)
  'ZOHO_PAYMENT_MISSING',
  'ZOHO_TOTAL_MISMATCH',
  // Zoho refund documents (Step 6d)
  'REFUND_WITHOUT_CREDIT_NOTE',
  'CREDIT_NOTE_WITHOUT_REFUND',
  // Quotes (Step 6f): a request stuck at the quote or link step, or a link sent without its quote
  'QUOTE_LINK_FAILED',
] as const;
export type MismatchKind = (typeof MISMATCH_KINDS)[number];

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Grace periods before something counts as a mismatch. */
const INVOICE_GRACE_MS = 1 * HOUR;
const RECEIPT_GRACE_MS = 2 * HOUR;
const REFUND_GRACE_MS = 1 * DAY;

type Finding = { kind: MismatchKind; bookingId?: string | null; razorpayId?: string | null; expected?: Prisma.InputJsonValue; actual?: Prisma.InputJsonValue; autoResolvedNote?: string };

/** The booking of a payment: its stage (link payment) or its first allocation (bulk payment). */
const bookingOfPayment = (p: { bookingStage: { bookingId: string } | null; allocations?: { bookingStage: { bookingId: string } }[] }) =>
  p.bookingStage?.bookingId ?? p.allocations?.[0]?.bookingStage.bookingId ?? null;
const WITH_ALLOC = { bookingStage: true, allocations: { include: { bookingStage: true } } } as const;

/**
 * Compares Razorpay (payments, refunds, settlements) with our DB for [from, to).
 * 1. Runs the open-request poller first, so payments with a missed webhook are applied through the
 *    webhook code path (idempotent). Those show up as auto-resolved PAID_IN_RAZORPAY_NOT_IN_DB items.
 * 2. Syncs settlements, then records every remaining mismatch as an OPEN item (no duplicates of an
 *    item that is already open from an earlier run).
 */
export async function runReconciliation(input: { type: ReconRunType; from: Date; to: Date; actor: { id: string; role: Role } | null; ip?: string | null }) {
  const busy = await prisma.reconciliationRun.findFirst({ where: { status: 'RUNNING', createdAt: { gt: new Date(Date.now() - 30 * 60 * 1000) } } });
  if (busy) throw new HttpError(409, 'RECON_RUNNING', 'A reconciliation run is already in progress');

  const run = await prisma.reconciliationRun.create({ data: { type: input.type, periodFrom: input.from, periodTo: input.to, runById: input.actor?.id ?? null } });
  await prisma.auditLog.create({
    data: {
      actorId: input.actor?.id ?? null,
      actorRole: input.actor?.role ?? null,
      action: 'RECON_STARTED',
      entityType: 'reconciliation_run',
      entityId: run.id,
      after: { type: input.type, from: input.from.toISOString(), to: input.to.toISOString() },
      ip: input.ip ?? null,
    },
  });

  try {
    const findings: Finding[] = [];
    const gw = razorpay();
    const now = Date.now();

    // 1) Missed payments: Razorpay captured, our DB does not know the payment ID.
    const rzpBefore = await gw.listPayments(input.from, input.to);
    const captured = rzpBefore.filter((p) => p.status === 'captured' || p.status === 'refunded');
    const known = async (ids: string[]) => new Set((await prisma.payment.findMany({ where: { razorpayPaymentId: { in: ids } }, select: { razorpayPaymentId: true } })).map((p) => p.razorpayPaymentId));
    let knownIds = await known(captured.map((p) => p.id));
    if (captured.some((p) => !knownIds.has(p.id))) {
      await pollOpenRequests();
      // Bulk payments: a captured payment of a batch order is applied through the batch code path.
      for (const p of captured.filter((x) => !knownIds.has(x.id) && x.order_id)) {
        if (await batchForOrder(p.order_id)) await captureBatch(p.order_id!, p as PaymentEntity, 'reconciliation');
      }
      // Payments that carry our request ID in notes can be applied directly.
      for (const p of captured.filter((x) => !knownIds.has(x.id))) {
        const reqId = p.notes && !Array.isArray(p.notes) ? (p.notes as Record<string, string>).payment_request_id : undefined;
        if (!reqId) continue;
        const r = await prisma.paymentRequest.findUnique({ where: { id: reqId }, select: { razorpayLinkId: true } });
        if (r?.razorpayLinkId) await capturePayment({ linkId: r.razorpayLinkId }, p, 'poller');
      }
      const after = await known(captured.map((p) => p.id));
      for (const p of captured.filter((x) => !knownIds.has(x.id))) {
        const fixed = after.has(p.id);
        const dbp = fixed ? await prisma.payment.findUnique({ where: { razorpayPaymentId: p.id }, include: WITH_ALLOC }) : null;
        findings.push({
          kind: 'PAID_IN_RAZORPAY_NOT_IN_DB',
          razorpayId: p.id,
          bookingId: dbp ? bookingOfPayment(dbp) : null,
          expected: { inDb: true },
          actual: { amountPaise: p.amount, method: p.method ?? null, status: p.status },
          autoResolvedNote: fixed ? 'Processed automatically through the webhook code path' : undefined,
        });
      }
      knownIds = after;
    }

    // 2) Amount checks on payments we know.
    const dbPayments = await prisma.payment.findMany({
      where: { createdAt: { gte: input.from, lt: input.to }, status: { not: 'FAILED' } },
      include: { paymentRequest: true, bookingStage: true, allocations: { include: { zohoDocuments: { where: { type: { in: ['INVOICE', 'CUSTOMER_PAYMENT'] } }, orderBy: { createdAt: 'asc' } }, bookingStage: true } } },
    });
    const rzpById = new Map(rzpBefore.map((p) => [p.id, p]));
    let matched = 0;
    for (const p of dbPayments) {
      const g = rzpById.get(p.razorpayPaymentId);
      const expectedAmount = p.paymentRequest ? toPaise(p.paymentRequest.amountPaise) : toPaise(p.amountPaise);
      const issues: Finding[] = [];
      if (g && g.amount !== toPaise(p.amountPaise)) {
        issues.push({ kind: 'AMOUNT_MISMATCH', bookingId: bookingOfPayment(p), razorpayId: p.razorpayPaymentId, expected: { dbAmountPaise: toPaise(p.amountPaise) }, actual: { razorpayAmountPaise: g.amount } });
      } else if (toPaise(p.amountPaise) !== expectedAmount) {
        issues.push({ kind: 'AMOUNT_MISMATCH', bookingId: bookingOfPayment(p), razorpayId: p.razorpayPaymentId, expected: { requestAmountPaise: expectedAmount }, actual: { paidPaise: toPaise(p.amountPaise) } });
      }
      const age = now - (p.capturedAt ?? p.createdAt).getTime();
      // Invoices and receipts are per allocation (one per paid request, also inside a bulk payment).
      for (const a of p.allocations) {
        const inv = a.zohoDocuments.find((d) => d.type === 'INVOICE');
        const entry = a.zohoDocuments.find((d) => d.type === 'CUSTOMER_PAYMENT' && d.zohoId);
        // Invoices moved from the retired custom series (Step 6a) were never in Zoho; they are not flagged.
        const legacy = !!(inv?.rawResponse as { legacyInvoiceNumber?: string } | null)?.legacyInvoiceNumber;
        const mismatch = inv?.status === 'FAILED' && !!inv.zohoId && /differs/.test(inv.lastError ?? '');
        if (mismatch) {
          issues.push({ kind: 'ZOHO_TOTAL_MISMATCH', bookingId: a.bookingStage.bookingId, razorpayId: p.razorpayPaymentId, expected: { totalPaise: toPaise(a.amountPaise) }, actual: { invoice: invoiceLabel(inv), error: inv.lastError, allocationId: a.id } });
        } else if (!legacy && (!inv || !inv.zohoId || inv.status !== 'CREATED' || !inv.pdfPath) && age > INVOICE_GRACE_MS) {
          // "Payment without tax invoice": not created in Zoho (yet), failed, or no PDF.
          issues.push({
            kind: 'INVOICE_MISSING',
            bookingId: a.bookingStage.bookingId,
            razorpayId: p.razorpayPaymentId,
            expected: { invoice: 'Zoho tax invoice with PDF' },
            actual: { invoice: inv ? `${invoiceLabel(inv)} (${inv.status.toLowerCase()}${inv.pdfPath ? '' : ', no PDF'})` : null, error: inv?.lastError ?? null, allocationId: a.id },
          });
        } else if (!legacy && inv?.zohoId && inv.status === 'CREATED' && !entry && age > INVOICE_GRACE_MS) {
          issues.push({ kind: 'ZOHO_PAYMENT_MISSING', bookingId: a.bookingStage.bookingId, razorpayId: p.razorpayPaymentId, expected: { zohoPayment: `entry on ${invoiceLabel(inv)}` }, actual: { zohoPayment: null, error: inv.lastError, allocationId: a.id } });
        }
        if (a.paymentRequestId && age > RECEIPT_GRACE_MS) {
          const receipt = await prisma.emailLog.count({ where: { paymentRequestId: a.paymentRequestId, template: 'RECEIPT', status: 'SENT' } });
          if (!receipt) issues.push({ kind: 'RECEIPT_NOT_SENT', bookingId: a.bookingStage.bookingId, razorpayId: p.razorpayPaymentId, expected: { receipt: 'sent' }, actual: { receipt: null, allocationId: a.id } });
        }
      }
      findings.push(...issues);
      if (issues.length === 0) matched++;
    }

    // 3) A stage paid more than once (money to refund).
    const live = { status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED'] as ('CAPTURED' | 'PARTIALLY_REFUNDED')[] } };
    const dupes = await prisma.paymentAllocation.groupBy({
      by: ['bookingStageId'],
      where: { payment: { ...live, createdAt: { gte: input.from, lt: input.to } } },
      _count: true,
      having: { bookingStageId: { _count: { gt: 1 } } },
    });
    for (const d of dupes) {
      const stage = await prisma.bookingStage.findUniqueOrThrow({ where: { id: d.bookingStageId }, include: { allocations: { where: { payment: live }, include: { payment: { select: { razorpayPaymentId: true } } } } } });
      findings.push({
        kind: 'DUPLICATE_PAYMENT_FOR_STAGE',
        bookingId: stage.bookingId,
        razorpayId: stage.allocations.map((a) => a.payment.razorpayPaymentId).join(','),
        expected: { paymentsForStage: 1 },
        actual: { paymentsForStage: d._count, stage: stage.stage },
      });
    }

    // 3b) Bulk payments: the payment must equal the batch total and cover exactly its allocations plus
    //     any excess; excess must be refunded within the refund grace period.
    const batches = await prisma.paymentBatch.findMany({
      where: { status: { in: ['PAID', 'PARTIALLY_APPLIED'] }, paidAt: { gte: input.from, lt: input.to } },
      include: { payment: { include: { allocations: { select: { amountPaise: true } }, refunds: { where: { allocationId: null }, select: { status: true, amountPaise: true } } } }, items: { select: { paymentRequest: { select: { bookingStage: { select: { bookingId: true } } } } }, take: 1 } },
    });
    for (const b of batches) {
      const p = b.payment;
      if (!p) continue;
      const allocated = p.allocations.reduce((n, a) => n + toPaise(a.amountPaise), 0);
      const bookingId = b.items[0]?.paymentRequest.bookingStage.bookingId ?? null;
      if (toPaise(p.amountPaise) !== toPaise(b.totalPaise) || allocated + toPaise(b.excessPaise) !== toPaise(p.amountPaise)) {
        findings.push({ kind: 'BATCH_TOTAL_MISMATCH', bookingId, razorpayId: p.razorpayPaymentId, expected: { batch: b.publicId, totalPaise: toPaise(b.totalPaise) }, actual: { paymentPaise: toPaise(p.amountPaise), allocatedPaise: allocated, excessPaise: toPaise(b.excessPaise) } });
      }
      const refunded = p.refunds.filter((r) => r.status === 'PROCESSED').reduce((n, r) => n + toPaise(r.amountPaise), 0);
      if (toPaise(b.excessPaise) > refunded && now - (b.paidAt ?? b.createdAt).getTime() > REFUND_GRACE_MS) {
        findings.push({ kind: 'BULK_EXCESS_NOT_REFUNDED', bookingId, razorpayId: p.razorpayPaymentId, expected: { batch: b.publicId, refundPaise: toPaise(b.excessPaise) }, actual: { refundedPaise: refunded, refunds: p.refunds.map((r) => r.status) } });
      }
    }

    // 4) Refunds: Razorpay vs DB status/amount, and refunds stuck in PROCESSING.
    const rzpRefunds = await gw.listRefunds(input.from, input.to);
    const dbRefunds = await prisma.refund.findMany({ where: { razorpayRefundId: { in: rzpRefunds.map((r) => r.id) } }, include: { payment: { include: WITH_ALLOC } } });
    for (const g of rzpRefunds) {
      const d = dbRefunds.find((x) => x.razorpayRefundId === g.id);
      const dbDone = d?.status === 'PROCESSED';
      const gwDone = g.status === 'processed';
      if (!d || dbDone !== gwDone || toPaise(d.amountPaise) !== g.amount) {
        findings.push({
          kind: 'REFUND_MISMATCH',
          razorpayId: g.id,
          bookingId: d ? bookingOfPayment(d.payment) : null,
          expected: d ? { status: d.status, amountPaise: toPaise(d.amountPaise) } : { inDb: true },
          actual: { status: g.status, amountPaise: g.amount, paymentId: g.payment_id },
        });
      }
    }
    const stuck = await prisma.refund.findMany({ where: { status: 'PROCESSING', updatedAt: { lt: new Date(now - REFUND_GRACE_MS) } }, include: { payment: { include: WITH_ALLOC } } });
    for (const r of stuck) {
      if (findings.some((f) => f.kind === 'REFUND_MISMATCH' && f.razorpayId === r.razorpayRefundId)) continue;
      findings.push({ kind: 'REFUND_MISMATCH', razorpayId: r.razorpayRefundId, bookingId: bookingOfPayment(r.payment), expected: { status: 'PROCESSED within 1 day' }, actual: { status: 'PROCESSING', since: r.updatedAt.toISOString() } });
    }

    // 4b) Zoho refund documents (Step 6d): a processed refund needs its credit note and the refund entry on it;
    //     a refund that failed at Razorpay must not leave a credit note behind without a refund.
    const zohoRefunds = await prisma.refund.findMany({
      where: { status: { in: ['PROCESSED', 'FAILED'] }, allocationId: { not: null }, updatedAt: { gte: input.from, lt: input.to } },
      include: { payment: { include: WITH_ALLOC }, zohoDocuments: { select: { type: true, status: true, zohoNumber: true, zohoId: true, lastError: true } } },
    });
    for (const r of zohoRefunds) {
      const cn = r.zohoDocuments.find((d) => d.type === 'CREDIT_NOTE');
      const entry = r.zohoDocuments.find((d) => d.type === 'CREDIT_NOTE_REFUND' && d.zohoId);
      const base = { razorpayId: r.razorpayRefundId, bookingId: bookingOfPayment(r.payment) };
      if (r.status === 'PROCESSED' && now - (r.processedAt ?? r.updatedAt).getTime() > INVOICE_GRACE_MS && (!cn || cn.status !== 'CREATED' || !entry)) {
        findings.push({
          kind: 'REFUND_WITHOUT_CREDIT_NOTE',
          ...base,
          expected: { creditNote: 'created in Zoho, with the refund recorded on it' },
          actual: { creditNote: cn ? `${cn.zohoNumber ?? '—'} (${cn.status.toLowerCase()})` : null, refundEntry: !!entry, error: cn?.lastError ?? null, refundId: r.id },
        });
      }
      if (r.status === 'FAILED' && cn?.status === 'CREATED') {
        findings.push({ kind: 'CREDIT_NOTE_WITHOUT_REFUND', ...base, expected: { refund: 'processed by Razorpay' }, actual: { refund: 'FAILED', creditNote: cn.zohoNumber, refundId: r.id } });
      }
    }

    // 4c) Quotes (Step 6f). A request stuck at the Zoho quote or the Razorpay link for over an hour, or the reverse:
    //     a request of the quote flow (it has a CREATE_QUOTE_AND_LINK job) whose link exists without a quote.
    //     Zoho totals that differ on a quote or a credit note (tax invoices are checked per allocation above).
    const hourAgo = new Date(now - INVOICE_GRACE_MS);
    const stuckRequests = await prisma.paymentRequest.findMany({
      where: { status: { in: ['FAILED_QUOTE', 'FAILED_LINK'] }, createdAt: { lt: hourAgo } },
      include: { bookingStage: { select: { bookingId: true } } },
    });
    for (const r of stuckRequests) {
      findings.push({ kind: 'QUOTE_LINK_FAILED', bookingId: r.bookingStage.bookingId, razorpayId: r.referenceId, expected: { quote: 'created', link: 'created' }, actual: { status: r.status, error: r.lastError, requestId: r.publicId } });
    }
    const quoteFlow = await prisma.job.findMany({ where: { type: 'CREATE_QUOTE_AND_LINK', createdAt: { gte: input.from, lt: input.to } }, select: { refId: true } });
    const linkNoQuote = await prisma.paymentRequest.findMany({
      where: { id: { in: quoteFlow.map((j) => j.refId) }, razorpayLinkId: { not: null }, status: { in: ['CREATED', 'SENT', 'PAID'] }, zohoDocuments: { none: { type: 'QUOTE', status: 'CREATED' } } },
      include: { bookingStage: { select: { bookingId: true } } },
    });
    for (const r of linkNoQuote) {
      findings.push({ kind: 'QUOTE_LINK_FAILED', bookingId: r.bookingStage.bookingId, razorpayId: r.referenceId, expected: { quote: 'created before the link' }, actual: { quote: null, link: r.razorpayLinkId, requestId: r.publicId } });
    }
    const wrongTotals = await prisma.zohoDocument.findMany({ where: { type: { in: ['QUOTE', 'CREDIT_NOTE'] }, status: 'FAILED', lastError: { contains: 'differs' }, createdAt: { gte: input.from, lt: input.to } } });
    for (const d of wrongTotals) {
      findings.push({ kind: 'ZOHO_TOTAL_MISMATCH', bookingId: d.bookingId, razorpayId: d.zohoNumber ?? d.referenceNumber, expected: { document: d.type, appTotal: 'see error' }, actual: { zohoTotalPaise: toPaise(d.amountPaise), error: d.lastError, documentId: d.id } });
    }

    // 5) Settlements: sync, then flag captured payments not settled in time.
    //    Step 6e: settlements and their lines are matched to payments and refunds; a payment past its expected
    //    T+2 date is late, or missing from that day's settlement; fees are checked line by line.
    await syncSettlements(new Date(input.from.getTime() - 7 * DAY), input.to);
    findings.push(...(await settlementFindings(input.from)));

    // Save items. An item already OPEN from an earlier run is not repeated.
    let mismatched = 0;
    let autoResolved = 0;
    for (const f of findings) {
      if (f.autoResolvedNote) {
        autoResolved++;
        await prisma.reconciliationItem.create({
          data: { runId: run.id, kind: f.kind, bookingId: f.bookingId ?? null, razorpayId: f.razorpayId ?? null, expected: f.expected, actual: f.actual, status: 'RESOLVED', note: f.autoResolvedNote, resolvedAt: new Date() },
        });
        continue;
      }
      mismatched++;
      const open = await prisma.reconciliationItem.findFirst({ where: { status: 'OPEN', kind: f.kind, razorpayId: f.razorpayId ?? null, bookingId: f.bookingId ?? null } });
      if (open) continue;
      await prisma.reconciliationItem.create({ data: { runId: run.id, kind: f.kind, bookingId: f.bookingId ?? null, razorpayId: f.razorpayId ?? null, expected: f.expected, actual: f.actual } });
    }

    const done = await prisma.reconciliationRun.update({ where: { id: run.id }, data: { status: 'COMPLETED', matched, mismatched, autoResolved, finishedAt: new Date() } });
    await prisma.auditLog.create({ data: { actorId: input.actor?.id ?? null, actorRole: input.actor?.role ?? null, action: 'RECON_COMPLETED', entityType: 'reconciliation_run', entityId: run.id, after: { matched, mismatched, autoResolved } } });
    return done;
  } catch (e) {
    const error = gatewayErrorMessage(e).slice(0, 1000);
    await prisma.reconciliationRun.update({ where: { id: run.id }, data: { status: 'FAILED', error, finishedAt: new Date() } });
    await prisma.auditLog.create({ data: { action: 'RECON_FAILED', entityType: 'reconciliation_run', entityId: run.id, after: { error } } });
    throw e;
  }
}

export async function resolveItem(itemId: string, note: string, actor: { id: string; role: Role }, ip?: string | null) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM reconciliation_items WHERE id = ${itemId}::uuid FOR UPDATE`;
    if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Item not found');
    if (rows[0].status !== 'OPEN') throw new HttpError(409, 'ALREADY_RESOLVED', 'This item is already resolved');
    const item = await tx.reconciliationItem.update({ where: { id: itemId }, data: { status: 'RESOLVED', note, resolvedById: actor.id, resolvedAt: new Date() } });
    await tx.auditLog.create({
      data: { actorId: actor.id, actorRole: actor.role, action: 'RECON_ITEM_RESOLVED', entityType: 'reconciliation_item', entityId: itemId, before: { status: 'OPEN' }, after: { status: 'RESOLVED', note, kind: item.kind }, ip: ip ?? null },
    });
    return item;
  });
}

/** Default window: the last 7 days, so late webhooks and settlements are re-checked every night. */
export const defaultPeriod = (now = new Date()) => ({ from: new Date(now.getTime() - 7 * DAY), to: now });
