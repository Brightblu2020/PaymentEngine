import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { validate } from '../lib/validate.js';
import { defaultOemId } from '../services/bookingRef.js';
import { dealerDuesDetailHandler } from './dealerDues.js';

const Query = z.object({ q: z.string().trim().max(100).optional(), oemId: z.string().uuid().optional() }).strict();

export const dealerRouter = Router();

/**
 * Dealers for the booking form dropdown: active dealers with an active link to the OEM.
 * Without oemId, the only ACTIVE OEM is used. `dealerCode` is that OEM's code for the dealer.
 */
dealerRouter.get('/', validate({ query: Query }), async (req, res) => {
  const q = Query.parse(req.query);
  const oemId = q.oemId ?? (await defaultOemId());
  const contains = q.q ? { contains: q.q, mode: 'insensitive' as const } : undefined;
  const links = await prisma.oemDealer.findMany({
    where: { oemId, active: true, dealer: { active: true }, ...(contains ? { OR: [{ oemDealerCode: contains }, { dealer: { name: contains } }] } : {}) },
    orderBy: { dealer: { name: 'asc' } },
    take: 50,
    include: { dealer: { select: { id: true, name: true, state: true } } },
  });
  res.json({ items: links.map((l) => ({ id: l.dealer.id, name: l.dealer.name, dealerCode: l.oemDealerCode, state: l.dealer.state })) });
});

/** Dealer Dues drill-down. */
dealerRouter.get('/:id/dues', ...dealerDuesDetailHandler);
