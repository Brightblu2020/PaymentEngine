import { prisma } from '../lib/db.js';
import { capturePayment } from './payments.js';
import { pollOpenBatches } from './paymentBatches.js';
import { gatewayErrorMessage, razorpay } from './razorpay/index.js';

const MIN = 60 * 1000;
export const POLL_INTERVAL_MS = 15 * MIN;
/** Links never expire, but older unpaid ones are rare. Look back 60 days. */
const LOOKBACK_MS = 60 * 24 * 60 * MIN;
const MAX_PER_RUN = 200;

export type PollResult = { checked: number; captured: number; errors: { requestId: string; error: string }[] };

/**
 * Safety net for missed webhooks (CLAUDE.md: 15-min poller). Asks Razorpay for the status of
 * every open payment link and applies any captured payment through the same code path as the
 * webhook (idempotent by Razorpay payment ID), so running it twice is harmless.
 */
export async function pollOpenRequests(): Promise<PollResult> {
  const result: PollResult = { checked: 0, captured: 0, errors: [] };
  // Only one poller at a time across processes. A transaction-scoped lock stays on one
  // connection and is released automatically, even if the run throws.
  await prisma.$transaction(
    async (tx) => {
      const [{ locked }] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext('razorpay_poller')) AS locked`;
      if (!locked) return;
      const open = await tx.paymentRequest.findMany({
        where: {
          status: { in: ['CREATED', 'SENT'] },
          createdAt: { gte: new Date(Date.now() - LOOKBACK_MS) },
          razorpayLinkId: { not: null },
        },
        orderBy: { createdAt: 'asc' },
        take: MAX_PER_RUN,
        select: { id: true, razorpayLinkId: true },
      });
      for (const r of open) {
        result.checked++;
        try {
          const linkId = r.razorpayLinkId!;
          const link = await razorpay().fetchLink(linkId);
          for (const p of link.payments.filter((x) => x.status === 'captured')) {
            if ((await capturePayment({ linkId }, p, 'poller')) === 'captured') result.captured++;
          }
        } catch (e) {
          result.errors.push({ requestId: r.id, error: gatewayErrorMessage(e).slice(0, 300) });
        }
      }
    },
    { timeout: 10 * MIN, maxWait: 10_000 },
  );
  // Dealer bulk payments (Step 5i): orders of open (or just expired) batches.
  try {
    const b = await pollOpenBatches();
    result.checked += b.checked;
    result.captured += b.captured;
  } catch (e) {
    result.errors.push({ requestId: 'payment_batches', error: gatewayErrorMessage(e).slice(0, 300) });
  }
  if (result.captured || result.errors.length) console.log('[poller]', JSON.stringify(result));
  return result;
}

/** Runs once at start-up, then every 15 minutes. */
export function startPoller() {
  const run = () => pollOpenRequests().catch((e) => console.error('[poller] run failed', gatewayErrorMessage(e)));
  const first = setTimeout(run, 10_000);
  const timer = setInterval(run, POLL_INTERVAL_MS);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
