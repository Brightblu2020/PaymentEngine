import type { Job, Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { gatewayErrorMessage } from './razorpay/index.js';

type Db = PrismaClient | Prisma.TransactionClient;

export type JobType = 'CREATE_INVOICE' | 'SAVE_PDF' | 'SEND_RECEIPT' | 'SEND_FAILED_NOTICE' | 'CANCEL_GATEWAY_REQUEST' | 'CREATE_CREDIT_NOTE' | 'SEND_CANCEL_NOTICE' | 'SEND_REFUND_PROCESSED' | 'SEND_REFUND_INITIATED' | 'COMMISSIONING_REPORT' | 'EXPIRE_PAYMENT_BATCH' | 'SYNC_DEALER_ZOHO' | 'CREATE_QUOTE_AND_LINK' | 'DECLINE_QUOTE' | 'CREATE_TAX_INVOICE' | 'RECORD_ZOHO_PAYMENT' | 'SAVE_INVOICE_PDF' | 'CREATE_SALES_RETURN' | 'SAVE_CREDIT_NOTE_PDF' | 'RECORD_CREDIT_NOTE_REFUND' | 'POST_SETTLEMENT_FEES' | 'AUTO_KIT_REQUEST';
export type JobHandler = (refId: string, job: Job) => Promise<void>;

const MIN = 60 * 1000;
/** Retry after 1, 5, 15, 30, 60 min, then hourly, for up to 24 h after the job was created. */
const BACKOFF_MS = [1, 5, 15, 30, 60].map((m) => m * MIN);
const MAX_AGE_MS = 24 * 60 * MIN;

export function nextRetryDelay(attempts: number): number {
  return BACKOFF_MS[attempts - 1] ?? 60 * MIN;
}

type OnFailed = (refId: string, error: string) => Promise<void>;
const handlers = new Map<string, { run: JobHandler; onFailed?: OnFailed }>();
/** `onFailed` runs once when the job gives up for good (e.g. mark an invoice FAILED). */
export const registerJobHandler = (type: JobType, run: JobHandler, onFailed?: OnFailed) => handlers.set(type, { run, onFailed });

/** Queue a job. Pass the transaction client so the job commits with the business change. */
export async function enqueueJob(db: Db, type: JobType, refId: string, runAt = new Date()) {
  return db.job.create({ data: { type, refId, nextRunAt: runAt } });
}

/**
 * Claims one due job with FOR UPDATE SKIP LOCKED, so several workers never run the same job.
 * "Due" uses the app clock, the same clock that sets next_run_at (the DB clock can drift).
 */
async function claim(): Promise<Job | null> {
  const now = new Date();
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE jobs SET status = 'RUNNING', attempts = attempts + 1, updated_at = now()
    WHERE id = (
      SELECT id FROM jobs WHERE status = 'QUEUED' AND next_run_at <= ${now}
      ORDER BY next_run_at FOR UPDATE SKIP LOCKED LIMIT 1
    )
    RETURNING id`;
  return rows[0] ? prisma.job.findUnique({ where: { id: rows[0].id } }) : null;
}

async function runOne(job: Job) {
  const handler = handlers.get(job.type);
  try {
    if (!handler) throw new Error(`No handler for job type ${job.type}`);
    await handler.run(job.refId, job);
    await prisma.job.update({ where: { id: job.id }, data: { status: 'DONE', lastError: null } });
  } catch (e) {
    const msg = gatewayErrorMessage(e);
    const delay = nextRetryDelay(job.attempts);
    const giveUp = Date.now() + delay - job.createdAt.getTime() > MAX_AGE_MS;
    await prisma.job.update({
      where: { id: job.id },
      data: { status: giveUp ? 'FAILED' : 'QUEUED', lastError: msg.slice(0, 2000), nextRunAt: new Date(Date.now() + delay) },
    });
    if (giveUp) {
      console.error(`[jobs] ${job.type} ${job.refId} FAILED after ${job.attempts} attempts: ${msg}`);
      await handler?.onFailed?.(job.refId, msg).catch((err) => console.error('[jobs] onFailed error', err));
    }
  }
}

/** Runs due jobs until none are left (or `max` is reached). Returns how many ran. */
export async function runDueJobs(max = 50): Promise<number> {
  let n = 0;
  while (n < max) {
    const job = await claim();
    if (!job) break;
    await runOne(job);
    n++;
  }
  return n;
}

/** Starts polling. Jobs stuck in RUNNING for 10+ min (crashed worker) are put back in the queue. */
export function startJobRunner(intervalMs = 2000) {
  void prisma.job.updateMany({ where: { status: 'RUNNING', updatedAt: { lt: new Date(Date.now() - 10 * MIN) } }, data: { status: 'QUEUED' } });
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await runDueJobs();
    } catch (e) {
      console.error('[jobs] runner error', e);
    } finally {
      busy = false;
    }
  }, intervalMs);
  return () => clearInterval(timer);
}
