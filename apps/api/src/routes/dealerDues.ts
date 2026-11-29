import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../auth/middleware.js';
import { none, validate } from '../lib/validate.js';
import { dealerDues, dealerDuesDetail, DuesFilters, FollowUpBody, logFollowUp } from '../services/dealerDues.js';

const WRITE = requireRole('ADMIN', 'MANAGER', 'OPERATIONS');

/** Mounted at /api/v1/dealer-dues (Admin, Manager, Ops). Accountant uses Reports > Dealer dues. */
export const dealerDuesRouter = Router();

dealerDuesRouter.get('/', WRITE, validate({ query: DuesFilters }), async (req, res) => {
  const f = DuesFilters.parse(req.query);
  const r = await dealerDues(f);
  res.json({ page: f.page, pageSize: 20, totalPages: Math.max(1, Math.ceil(r.total / 20)), ...r });
});

/** Mounted at /api/v1/dealers/:id/dues through dealerRouter. */
export const dealerDuesDetailHandler = [
  validate({ params: z.object({ id: z.string().uuid() }), query: none }),
  async (req: import('express').Request, res: import('express').Response) => {
    res.json(await dealerDuesDetail(String(req.params.id)));
  },
] as const;

/** Mounted at /api/v1/follow-ups. */
export const followUpRouter = Router();

followUpRouter.post('/', WRITE, validate({ body: FollowUpBody, query: none }), async (req, res) => {
  const f = await logFollowUp(req.body as z.infer<typeof FollowUpBody>, req.user!, req.ip);
  res.status(201).json({ id: f.id });
});
