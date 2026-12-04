import cron from 'node-cron';
import { env } from '../env.js';
import { HttpError } from '../lib/errors.js';
import { gatewayErrorMessage } from './razorpay/index.js';
import { defaultPeriod, runReconciliation } from './reconciliation.js';
import { getSettlementRules } from './settlementRules.js';
import { runSettlementCheck } from './settlements.js';
import { syncAllWarranties } from './warrantySync.js';

/** Nightly reconciliation at 02:00 Asia/Kolkata (RECON_CRON). A second instance finds the run RUNNING and skips. */
export function startNightlyReconciliation() {
  const task = cron.schedule(
    env.RECON_CRON,
    () => {
      runReconciliation({ type: 'AUTO', ...defaultPeriod(), actor: null }).catch((e) => {
        if (e instanceof HttpError && e.code === 'RECON_RUNNING') return;
        console.error('[recon] nightly run failed', gatewayErrorMessage(e));
      });
    },
    { timezone: 'Asia/Kolkata' },
  );
  return () => task.stop();
}

/**
 * Settlement check (Step 6e): every 15 minutes, once a day after the settlement credit time + 15 min (IST),
 * fetch the last 7 days of settlements and flag late ones. "Fetch now" runs the same check at any time.
 */
export function startSettlementChecks() {
  let lastDay = '';
  const task = cron.schedule(
    '*/15 * * * *',
    () => {
      void (async () => {
        const rules = await getSettlementRules();
        const ist = new Date(Date.now() + 330 * 60_000);
        const day = ist.toISOString().slice(0, 10);
        const [h, m] = rules.settlementCreditTime.split(':').map(Number);
        if (day === lastDay || ist.getUTCHours() * 60 + ist.getUTCMinutes() < h! * 60 + m! + 15) return;
        lastDay = day;
        await runSettlementCheck(null);
      })().catch((e) => console.error('[settlements] daily check failed', gatewayErrorMessage(e)));
    },
    { timezone: 'Asia/Kolkata' },
  );
  return () => task.stop();
}

/** Warranty sync (Step 7b): every 15 minutes, a safety net for warranties the report job did not create. */
export function startWarrantySync() {
  let running = false;
  const task = cron.schedule(
    '*/15 * * * *',
    () => {
      if (running) return;
      running = true;
      syncAllWarranties()
        .then((r) => {
          if (r.created || r.replacedManual || r.updated || r.failed) console.log('[warranty] sync', JSON.stringify(r));
        })
        .catch((e) => console.error('[warranty] sync failed', e instanceof Error ? e.message : e))
        .finally(() => {
          running = false;
        });
    },
    { timezone: 'Asia/Kolkata' },
  );
  return () => task.stop();
}
