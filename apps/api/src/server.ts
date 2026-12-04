import { createApp } from './app.js';
import { env } from './env.js';
import { registerAllJobHandlers } from './services/jobHandlers.js';
import { startJobRunner } from './services/jobs.js';
import { startPoller } from './services/poller.js';
import { startNightlyReconciliation, startSettlementChecks, startWarrantySync } from './services/scheduler.js';
import { ensurePermissionCatalog } from './services/permissions.js';

registerAllJobHandlers();
if (env.JOBS_ENABLED === 'true') {
  startJobRunner();
  // Missed-webhook safety net. Mock links are never paid at Razorpay, so it is off in mock mode.
  if (env.RAZORPAY_MODE !== 'mock') startPoller();
  startNightlyReconciliation();
  startSettlementChecks();
  startWarrantySync();
}

// Permission catalog in line with the code; role defaults inserted only the first time (Step 5i).
await ensurePermissionCatalog();

createApp().listen(env.PORT, () => {
  console.log(`API listening on http://localhost:${env.PORT} (auth: ${env.AUTH_MODE}, razorpay: ${env.RAZORPAY_MODE}, jobs: ${env.JOBS_ENABLED})`);
});
