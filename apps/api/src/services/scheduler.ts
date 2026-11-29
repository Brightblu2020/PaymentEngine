import cron from 'node-cron';
import { env } from '../env.js';
import { HttpError } from '../lib/errors.js';
import { gatewayErrorMessage } from './razorpay/index.js';
import { defaultPeriod, runReconciliation } from './reconciliation.js';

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
