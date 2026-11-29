import { Router } from 'express';
import { requireRole } from '../auth/middleware.js';
import { prisma } from '../lib/db.js';
import { none, validate } from '../lib/validate.js';
import { runDueJobs } from '../services/jobs.js';
import { pollOpenRequests } from '../services/poller.js';

export const razorpayAdminRouter = Router();

/** Run the missed-webhook poller now instead of waiting up to 15 minutes. */
razorpayAdminRouter.post('/poll', requireRole('ADMIN', 'MANAGER'), validate({ query: none }), async (req, res) => {
  const result = await pollOpenRequests();
  const jobsRun = result.captured || result.qrClosed ? await runDueJobs() : 0;
  await prisma.auditLog.create({
    data: { actorId: req.user!.id, actorRole: req.user!.role, action: 'RAZORPAY_POLL', entityType: 'system', entityId: 'razorpay_poller', after: { ...result, jobsRun }, ip: req.ip },
  });
  res.json({ ...result, jobsRun });
});
