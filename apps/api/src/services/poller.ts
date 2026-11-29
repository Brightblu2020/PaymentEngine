import { prisma } from '../lib/db.js';
import { capturePayment, qrClosed } from './payments.js';
import { gatewayErrorMessage, razorpay } from './razorpay/index.js';

const MIN = 60 * 1000;
export const POLL_INTERVAL_MS = 15 * MIN;
/** Razorpay closes QRs within 45 days; links never expire, but older unpaid ones are rare. Look back 60 days. */
const LOOKBACK_MS = 60 * 24 * 60 * MIN;
const MAX_PER_RUN = 200;

export type PollResult = { checked: number; captured: number; qrClosed: number; errors: { requestId: string; error: string }[] };

/**
 * Safety net for missed webhooks (CLAUDE.md: 15-min poller). Asks Razorpay for the status of
 * every open link/QR and applies any captured payment through the same code path as the
 * webhook (idempotent by Razorpay payment ID), so running it twice is harmless.
 */
export async function pollOpenRequests(): Promise<PollResult> {
  const result: PollResult = { checked: 0, captured: 0, qrClosed: 0, errors: [] };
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
          OR: [{ razorpayLinkId: { not: null } }, { razorpayQrId: { not: null } }],
        },
        orderBy: { createdAt: 'asc' },
        take: MAX_PER_RUN,
        select: { id: true, razorpayLinkId: true, razorpayQrId: true },
      });
      for (const r of open) {
        result.checked++;
        try {
          if (r.razorpayLinkId) {
            const link = await razorpay().fetchLink(r.razorpayLinkId);
            for (const p of link.payments.filter((x) => x.status === 'captured')) {
              if ((await capturePayment({ linkId: r.razorpayLinkId }, p, 'poller')) === 'captured') result.captured++;
            }
          } else if (r.razorpayQrId) {
            const qr = await razorpay().fetchQr(r.razorpayQrId);
            const captured = qr.payments.filter((x) => x.status === 'captured');
            for (const p of captured) {
              if ((await capturePayment({ qrId: r.razorpayQrId }, p, 'poller')) === 'captured') result.captured++;
            }
            if (captured.length === 0 && qr.status === 'closed' && (await qrClosed(r.razorpayQrId, qr.closeReason)) === 'reissue_queued') result.qrClosed++;
          }
        } catch (e) {
          result.errors.push({ requestId: r.id, error: gatewayErrorMessage(e).slice(0, 300) });
        }
      }
    },
    { timeout: 10 * MIN, maxWait: 10_000 },
  );
  if (result.captured || result.qrClosed || result.errors.length) console.log('[poller]', JSON.stringify(result));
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
