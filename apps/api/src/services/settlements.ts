import type { Prisma, Role } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { toPaise } from '../lib/money.js';
import { getAccountingRules } from './accountingRules.js';
import { enqueueJob } from './jobs.js';
import { razorpay } from './razorpay/index.js';
import { expectedSettlementDateFor } from './settlementDates.js';
import { getSettlementRules, type SettlementRules } from './settlementRules.js';
import { zoho } from './zoho/index.js';

const DAY_MS = 86_400_000;
const IST_MS = 330 * 60_000;
const istDay = (t: number) => new Date(t + IST_MS).toISOString().slice(0, 10);
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export type SettlementFinding = { kind: 'SETTLEMENT_LATE' | 'SETTLEMENT_MISSING_PAYMENT' | 'SETTLEMENT_FEE_MISMATCH'; bookingId: string | null; razorpayId: string | null; expected: Prisma.InputJsonObject; actual: Prisma.InputJsonObject };

const WITH_BOOKING = { bookingStage: { select: { bookingId: true } }, allocations: { take: 1, select: { bookingStage: { select: { bookingId: true } } } } } as const;
const bookingOf = (p: { bookingStage: { bookingId: string } | null; allocations: { bookingStage: { bookingId: string } }[] }) => p.bookingStage?.bookingId ?? p.allocations[0]?.bookingStage.bookingId ?? null;

/**
 * Pulls settlements and their lines from Razorpay for [from, to) (Step 6e) and matches them: settlement rows
 * (net, fees, GST on fees, gross, UTR, expected date), one item per payment/refund/adjustment linked to our
 * payment or refund, payments.settlement_id. Payments in the window without an expected date get one.
 * New settlements queue the Zoho fee posting when "Post Razorpay fees to Zoho" is on.
 */
export async function syncSettlements(from: Date, to: Date) {
  const { settlements, items } = await razorpay().listSettlements(from, to);
  const before = new Set((await prisma.razorpaySettlement.findMany({ where: { id: { in: settlements.map((s) => s.id) } }, select: { id: true } })).map((s) => s.id));

  const payIds = [...new Set(items.filter((i) => i.type === 'payment').map((i) => i.entity_id))];
  const refIds = [...new Set(items.filter((i) => i.type === 'refund').map((i) => i.entity_id))];
  const payments = new Map((await prisma.payment.findMany({ where: { razorpayPaymentId: { in: payIds } }, select: { id: true, razorpayPaymentId: true, expectedSettlementDate: true } })).map((p) => [p.razorpayPaymentId, p]));
  const refunds = new Map((await prisma.refund.findMany({ where: { razorpayRefundId: { in: refIds } }, select: { id: true, razorpayRefundId: true } })).map((r) => [r.razorpayRefundId!, r]));

  for (const s of settlements) {
    const lines = items.filter((i) => i.settlement_id === s.id);
    const expected = lines
      .map((l) => (l.type === 'payment' ? payments.get(l.entity_id)?.expectedSettlementDate : null))
      .filter((d): d is Date => !!d)
      .sort((a, b) => b.getTime() - a.getTime())[0];
    const data = {
      amountPaise: BigInt(s.amount),
      feesPaise: BigInt(s.fees),
      taxPaise: BigInt(s.tax),
      grossPaise: BigInt(s.amount + s.fees + s.tax),
      utr: s.utr,
      status: s.status,
      settledAt: new Date(s.created_at * 1000),
      expectedDate: expected ?? null,
    };
    await prisma.$transaction(async (tx) => {
      await tx.razorpaySettlement.upsert({ where: { id: s.id }, create: { id: s.id, ...data }, update: { ...data, fetchedAt: new Date() } });
      for (const l of lines) {
        const pay = l.type === 'payment' ? payments.get(l.entity_id) : undefined;
        const ref = l.type === 'refund' ? refunds.get(l.entity_id) : undefined;
        const row = { type: l.type.toUpperCase() as 'PAYMENT' | 'REFUND' | 'ADJUSTMENT', amountPaise: BigInt(l.amount), feePaise: BigInt(l.fee), taxPaise: BigInt(l.tax), paymentId: pay?.id ?? null, refundId: ref?.id ?? null };
        await tx.settlementItem.upsert({ where: { settlementId_entityId: { settlementId: s.id, entityId: l.entity_id } }, create: { settlementId: s.id, entityId: l.entity_id, ...row }, update: row });
        if (pay) await tx.payment.update({ where: { id: pay.id }, data: { settlementId: s.id } });
      }
    });
  }

  // Payments captured before Step 6e have no expected date yet.
  const missing = await prisma.payment.findMany({ where: { status: { not: 'FAILED' }, expectedSettlementDate: null, capturedAt: { gte: from, lt: to } }, select: { id: true, capturedAt: true } });
  const rules = await getSettlementRules();
  for (const p of missing) await prisma.payment.update({ where: { id: p.id }, data: { expectedSettlementDate: await expectedSettlementDateFor(p.capturedAt!, prisma, rules) } });

  const added = settlements.filter((s) => !before.has(s.id)).map((s) => s.id);
  if (added.length && (await getAccountingRules()).postRazorpayFeesToZoho) {
    for (const id of added) await enqueueJob(prisma, 'POST_SETTLEMENT_FEES', id);
  }
  return { settlements: settlements.length, items: items.length, added: added.length };
}

/** True once today's credit time + 15 min (IST) has passed: today's expected settlements count as due. */
function todayIsDue(rules: SettlementRules, now: number) {
  const ist = new Date(now + IST_MS);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes() >= minutes(rules.settlementCreditTime) + 15;
}

/**
 * Settlement checks for reconciliation (Step 6e), for payments captured since `since`:
 * - SETTLEMENT_LATE: past its expected date (today counts after credit time + 15 min) and in no settlement;
 * - SETTLEMENT_MISSING_PAYMENT: same, but a settlement was paid out on its expected date without it;
 * - SETTLEMENT_FEE_MISMATCH: the fee/GST in the settlement line differs from the payment's, or a settlement's
 *   fees differ from the sum of its lines.
 */
export async function settlementFindings(since: Date, now = Date.now()): Promise<SettlementFinding[]> {
  const rules = await getSettlementRules();
  const today = istDay(now);
  const findings: SettlementFinding[] = [];
  const unsettled = await prisma.payment.findMany({
    where: { status: { not: 'FAILED' }, settlementId: null, expectedSettlementDate: { not: null, lte: new Date(`${today}T00:00:00Z`) }, capturedAt: { gte: since } },
    include: WITH_BOOKING,
  });
  const due = unsettled.filter((p) => p.expectedSettlementDate!.toISOString().slice(0, 10) < today || todayIsDue(rules, now));
  if (due.length) {
    const paidDays = new Set(
      (await prisma.razorpaySettlement.findMany({ where: { settledAt: { gte: new Date(since.getTime() - DAY_MS) } }, select: { settledAt: true } }))
        .filter((s) => s.settledAt)
        .map((s) => istDay(s.settledAt!.getTime())),
    );
    for (const p of due) {
      const expected = p.expectedSettlementDate!.toISOString().slice(0, 10);
      findings.push({
        kind: paidDays.has(expected) ? 'SETTLEMENT_MISSING_PAYMENT' : 'SETTLEMENT_LATE',
        bookingId: bookingOf(p),
        razorpayId: p.razorpayPaymentId,
        expected: { settlementDate: expected, byTime: `${rules.settlementCreditTime} IST` },
        actual: { settlementId: null, capturedAt: p.capturedAt?.toISOString() ?? null, amountPaise: toPaise(p.amountPaise) },
      });
    }
  }

  const items = await prisma.settlementItem.findMany({ where: { type: 'PAYMENT', settlement: { settledAt: { gte: since } } }, include: { payment: { include: WITH_BOOKING } } });
  for (const it of items) {
    const p = it.payment;
    if (!p || p.feePaise == null || p.taxPaise == null) continue;
    if (p.feePaise !== it.feePaise || p.taxPaise !== it.taxPaise) {
      findings.push({ kind: 'SETTLEMENT_FEE_MISMATCH', bookingId: bookingOf(p), razorpayId: p.razorpayPaymentId, expected: { feePaise: toPaise(p.feePaise), taxPaise: toPaise(p.taxPaise) }, actual: { feePaise: toPaise(it.feePaise), taxPaise: toPaise(it.taxPaise), settlementId: it.settlementId } });
    }
  }
  const settled = await prisma.razorpaySettlement.findMany({ where: { settledAt: { gte: since } }, include: { items: { select: { feePaise: true, taxPaise: true } } } });
  for (const s of settled) {
    if (!s.items.length) continue;
    const fees = s.items.reduce((n, i) => n + toPaise(i.feePaise), 0);
    const tax = s.items.reduce((n, i) => n + toPaise(i.taxPaise), 0);
    if (fees !== toPaise(s.feesPaise) || tax !== toPaise(s.taxPaise)) {
      findings.push({ kind: 'SETTLEMENT_FEE_MISMATCH', bookingId: null, razorpayId: s.id, expected: { feesPaise: fees, taxPaise: tax, from: 'sum of lines' }, actual: { feesPaise: toPaise(s.feesPaise), taxPaise: toPaise(s.taxPaise) } });
    }
  }
  return findings;
}

/**
 * Daily settlement check ("Fetch now" and the scheduler): sync the last 7 days, then record the findings as an
 * AUTO/MANUAL reconciliation run so they show in Reconciliation (an item already open is not repeated). Audited.
 */
export async function runSettlementCheck(actor: { id: string; role: Role } | null, ip?: string | null) {
  const to = new Date();
  const from = new Date(to.getTime() - 7 * DAY_MS);
  const sync = await syncSettlements(from, to);
  const findings = await settlementFindings(new Date(to.getTime() - 45 * DAY_MS));
  const run = await prisma.reconciliationRun.create({ data: { type: actor ? 'MANUAL' : 'AUTO', periodFrom: from, periodTo: to, runById: actor?.id ?? null, status: 'COMPLETED', finishedAt: new Date() } });
  let flagged = 0;
  for (const f of findings) {
    const open = await prisma.reconciliationItem.findFirst({ where: { status: 'OPEN', kind: f.kind, razorpayId: f.razorpayId, bookingId: f.bookingId } });
    if (open) continue;
    await prisma.reconciliationItem.create({ data: { runId: run.id, kind: f.kind, bookingId: f.bookingId, razorpayId: f.razorpayId, expected: f.expected, actual: f.actual } });
    flagged++;
  }
  await prisma.reconciliationRun.update({ where: { id: run.id }, data: { matched: sync.items, mismatched: flagged } });
  await prisma.auditLog.create({ data: { actorId: actor?.id ?? null, actorRole: actor?.role ?? null, action: 'SETTLEMENTS_FETCHED', entityType: 'reconciliation_run', entityId: run.id, after: { ...sync, findings: findings.length, flagged }, ip: ip ?? null } });
  return { ...sync, findings: findings.length, flagged, runId: run.id };
}

/**
 * Job POST_SETTLEMENT_FEES (ref = settlement id), only when "Post Razorpay fees to Zoho" is on: one Zoho expense
 * for the settlement's fees + GST on fees (reference = settlement id, looked up first). Needs the fee expense
 * account and the paid-through account in the accounting rules.
 */
export async function postSettlementFees(settlementId: string) {
  const rules = await getAccountingRules();
  if (!rules.postRazorpayFeesToZoho) return;
  const s = await prisma.razorpaySettlement.findUniqueOrThrow({ where: { id: settlementId } });
  if (s.zohoExpenseId) return;
  if (!rules.zohoFeeExpenseAccountId || !rules.zohoFeePaidThroughAccountId) throw new Error('Set the Zoho fee expense and paid-through accounts in Accounting rules');
  const total = toPaise(s.feesPaise) + toPaise(s.taxPaise);
  if (total <= 0) return;
  const doc =
    (await zoho().findExpenseByReference(s.id)) ??
    (await zoho().createExpense({ accountId: rules.zohoFeeExpenseAccountId, paidThroughAccountId: rules.zohoFeePaidThroughAccountId, date: s.settledAt ?? new Date(), amountPaise: total, referenceNumber: s.id, description: `Razorpay fees ${toPaise(s.feesPaise) / 100} + GST ${toPaise(s.taxPaise) / 100} for settlement ${s.id}${s.utr ? ` (UTR ${s.utr})` : ''}` }));
  await prisma.$transaction([
    prisma.razorpaySettlement.update({ where: { id: s.id }, data: { zohoExpenseId: doc.id } }),
    prisma.auditLog.create({ data: { action: 'SETTLEMENT_FEES_POSTED', entityType: 'settlement', entityId: s.id, after: { zohoExpenseId: doc.id, amountPaise: total } } }),
  ]);
}

/** A payment's settlement status for Booking Detail and the dealer portal: SETTLED, LATE (past the expected date) or PENDING. */
export function paymentSettlement(p: { expectedSettlementDate: Date | null; settlementId: string | null; settlement?: { settledAt: Date | null; utr: string | null } | null }) {
  const expected = p.expectedSettlementDate?.toISOString().slice(0, 10) ?? null;
  const today = istDay(Date.now());
  const status = p.settlementId ? 'SETTLED' : expected && expected < today ? 'LATE' : 'PENDING';
  return { status, expectedDate: expected, settlementId: p.settlementId, settledAt: p.settlement?.settledAt ?? null, utr: p.settlement?.utr ?? null } as const;
}

/** On time when the settlement reached the bank on or before its expected date (IST); Late after it. */
export function settlementTiming(s: { settledAt: Date | null; expectedDate: Date | null }): 'ON_TIME' | 'LATE' | 'UNKNOWN' {
  if (!s.settledAt || !s.expectedDate) return 'UNKNOWN';
  return istDay(s.settledAt.getTime()) <= s.expectedDate.toISOString().slice(0, 10) ? 'ON_TIME' : 'LATE';
}
