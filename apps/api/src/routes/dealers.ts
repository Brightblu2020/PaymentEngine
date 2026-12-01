import { Router } from 'express';
import { requirePermission } from '../auth/middleware.js';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { validate } from '../lib/validate.js';
import { assertOemAllowed, getOemScope } from '../services/oemScope.js';
import { dealerDuesDetailHandler } from './dealerDues.js';

const Query = z.object({ q: z.string().trim().max(100).optional(), oemId: z.string().uuid().optional() }).strict();

export const dealerRouter = Router();

/**
 * Dealers for dropdowns: active dealers of the OEM (?oemId, else the top-bar OEM), or of every OEM in
 * the user's scope with "All OEMs". Dealers are OEM-owned, so `dealerCode` is that OEM's code.
 */
dealerRouter.get('/', requirePermission('bookings.view', 'reports.view', 'dealer_dues.view', 'invoices.view'), validate({ query: Query }), async (req, res) => {
  const q = Query.parse(req.query);
  const scope = await getOemScope(req);
  const oemId = q.oemId ?? scope.selected;
  if (oemId) assertOemAllowed(scope, oemId);
  const contains = q.q ? { contains: q.q, mode: 'insensitive' as const } : undefined;
  const items = await prisma.dealer.findMany({
    where: { ...(oemId ? { oemId } : scope.allowed ? { oemId: { in: scope.allowed } } : {}), active: true, ...(contains ? { OR: [{ dealerCode: contains }, { name: contains }] } : {}) },
    orderBy: { name: 'asc' },
    take: 50,
    select: { id: true, name: true, dealerCode: true, state: true, oemId: true },
  });
  res.json({ items });
});

/** Dealer Dues drill-down. */
dealerRouter.get('/:id/dues', requirePermission('dealer_dues.view'), ...dealerDuesDetailHandler);
