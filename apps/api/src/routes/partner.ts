import { Router } from 'express';
import { partnerAuth, partnerIdempotency, partnerRateLimit } from '../partner/auth.js';
import { cancelCase, CaseIdParam, CaseStatusBody, createPartnerBooking, PartnerBookingBody, recordSiteReadiness, SiteReadinessBody } from '../services/partnerCases.js';

/**
 * Partner API v1 (Tata Power), mounted at /api/partner/v1. Auth: X-API-Key (partnerAuth). Runs outside the staff
 * access scope, so every query filters by req.partner.oemIds. Contract: docs/api/partner-v1.md.
 */
export const partnerRouter = Router();
partnerRouter.use(partnerAuth, partnerRateLimit, partnerIdempotency);

/** Key check for the partner: who am I. */
partnerRouter.get('/ping', (req, res) => {
  res.json({ ok: true, client: req.partner!.clientName, time: new Date().toISOString() });
});

/** 1. Create booking: stores the case and sends the dealer the Survey payment request. */
partnerRouter.post('/bookings', async (req, res) => {
  const input = PartnerBookingBody.parse(req.body);
  const out = await createPartnerBooking(req.partner!, input, req.ip);
  res.status(out.status).json(out.body);
});

/** 2. Site readiness: OK sends the Installation Kit payment request (now, or once the Survey is paid). */
partnerRouter.post('/cases/:caseId/site-readiness', async (req, res) => {
  const { caseId } = CaseIdParam.parse(req.params);
  const input = SiteReadinessBody.parse(req.body);
  res.json(await recordSiteReadiness(req.partner!, caseId, input, req.ip));
});

/** 3. Case status: CANCELLED cancels open payment links (dealer emailed) and raises refund requests for paid stages. */
partnerRouter.post('/cases/:caseId/status', async (req, res) => {
  const { caseId } = CaseIdParam.parse(req.params);
  const input = CaseStatusBody.parse(req.body);
  const out = await cancelCase(req.partner!, caseId, input, req.ip);
  res.status(out.status).json(out.body);
});
