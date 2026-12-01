import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { validate } from '../lib/validate.js';
import { assertOemAllowed, getOemScope } from '../services/oemScope.js';
import { dealerDuesDetailHandler } from './dealerDues.js';

const Query = z.object({ q: z.string().trim().max(100).optional(), oemId: z.string().uuid().optional() }).strict();

export const dealerRouter = Router();

/**
 * Dealers for dropdowns. With an OEM (?oemId, else the top-bar OEM): dealers active for it, with its code.
 * With "All OEMs": active dealers linked to any OEM in the user's scope, with their codes joined.
 */
dealerRouter.get('/', validate({ query: Query }), async (req, res) => {
  const q = Query.parse(req.query);
  const scope = await getOemScope(req);
  const oemId = q.oemId ?? scope.selected;
  if (oemId) assertOemAllowed(scope, oemId);
  const contains = q.q ? { contains: q.q, mode: 'insensitive' as const } : undefined;
  const oemFilter = oemId ? { oemId } : scope.allowed ? { oemId: { in: scope.allowed } } : {};
  const links = await prisma.oemDealer.findMany({
    where: { ...oemFilter, active: true, dealer: { active: true }, ...(contains ? { OR: [{ oemDealerCode: contains }, { dealer: { name: contains } }] } : {}) },
    orderBy: [{ dealer: { name: 'asc' } }, { createdAt: 'asc' }],
    take: 200,
    include: { dealer: { select: { id: true, name: true, state: true } } },
  });
  const byDealer = new Map<string, { id: string; name: string; dealerCode: string; state: string | null }>();
  for (const l of links) {
    const cur = byDealer.get(l.dealer.id);
    if (cur) cur.dealerCode += `, ${l.oemDealerCode}`;
    else byDealer.set(l.dealer.id, { id: l.dealer.id, name: l.dealer.name, dealerCode: l.oemDealerCode, state: l.dealer.state });
  }
  res.json({ items: [...byDealer.values()].slice(0, 50) });
});

/** Dealer Dues drill-down. */
dealerRouter.get('/:id/dues', ...dealerDuesDetailHandler);
