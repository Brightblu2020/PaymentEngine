import { Router } from 'express';
import { z } from 'zod';
import {requirePermission } from '../auth/middleware.js';
import { none, validate } from '../lib/validate.js';
import { resolveBookingFor } from '../services/bookingRef.js';
import { getOemScope } from '../services/oemScope.js';
import { dealerDues, dealerDuesDetail, DuesFilters, FollowUpBody, logFollowUp } from '../services/dealerDues.js';


/** Mounted at /api/v1/dealer-dues (Admin, Manager, Ops). Accountant uses Reports > Dealer dues. */
export const dealerDuesRouter = Router();

dealerDuesRouter.get('/', requirePermission('dealer_dues.view'), validate({ query: DuesFilters }), async (req, res) => {
  const f = DuesFilters.parse(req.query);
  const r = await dealerDues(f, { oemIds: (await getOemScope(req)).ids });
  res.json({ page: f.page, pageSize: 20, totalPages: Math.max(1, Math.ceil(r.total / 20)), ...r });
});

/** Mounted at /api/v1/dealers/:id/dues through dealerRouter. */
export const dealerDuesDetailHandler = [
  validate({ params: z.object({ id: z.string().uuid() }), query: none }),
  async (req: import('express').Request, res: import('express').Response) => {
    res.json(await dealerDuesDetail(String(req.params.id), (await getOemScope(req)).ids));
  },
] as const;

/** Mounted at /api/v1/follow-ups. */
export const followUpRouter = Router();

followUpRouter.post('/', requirePermission('followups.create'), validate({ body: FollowUpBody, query: none }), async (req, res) => {
  const body = req.body as z.infer<typeof FollowUpBody>;
  if (body.bookingId) await resolveBookingFor(req, body.bookingId); // 403 outside the user's OEMs
  const f = await logFollowUp(body, req.user!, req.ip);
  res.status(201).json({ id: f.id });
});
