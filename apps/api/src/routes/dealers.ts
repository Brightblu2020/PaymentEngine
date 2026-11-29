import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { validate } from '../lib/validate.js';
import { dealerDuesDetailHandler } from './dealerDues.js';

const Query = z.object({ q: z.string().trim().max(100).optional() }).strict();

export const dealerRouter = Router();

/** Active dealers for the searchable dropdown. */
dealerRouter.get('/', validate({ query: Query }), async (req, res) => {
  const { q } = Query.parse(req.query);
  const contains = q ? { contains: q, mode: 'insensitive' as const } : undefined;
  const items = await prisma.dealer.findMany({
    where: { active: true, ...(contains ? { OR: [{ name: contains }, { dealerCode: contains }] } : {}) },
    orderBy: { name: 'asc' },
    take: 50,
    select: { id: true, name: true, dealerCode: true, state: true },
  });
  res.json({ items });
});

/** Dealer Dues drill-down. */
dealerRouter.get('/:id/dues', ...dealerDuesDetailHandler);
