import { Router } from 'express';
import { requirePermission } from '../auth/middleware.js';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { getOemScope } from '../services/oemScope.js';
import { none, validate } from '../lib/validate.js';
import { defaultPeriod, MISMATCH_KINDS, resolveItem, runReconciliation } from '../services/reconciliation.js';

const Page = z.coerce.number().int().min(1).max(10_000).default(1);
const RunsQuery = z.object({ page: Page }).strict();
const ItemsQuery = z
  .object({ status: z.enum(['OPEN', 'RESOLVED']).optional(), kind: z.enum(MISMATCH_KINDS).optional(), runId: z.string().uuid().optional(), page: Page })
  .strict();
const RunBody = z
  .object({ from: z.string().datetime().optional(), to: z.string().datetime().optional() })
  .strict()
  .refine((b) => !b.from || !b.to || new Date(b.from) < new Date(b.to), 'from must be before to');
const ResolveBody = z.object({ note: z.string().trim().min(5, 'Write a note (5+ characters)').max(1000) }).strict();
const IdParams = z.object({ id: z.string().uuid() });

/** Mounted with requireRole('ADMIN', 'MANAGER'). */
export const reconciliationRouter = Router();

reconciliationRouter.get('/runs', requirePermission('reconciliation.view'), validate({ query: RunsQuery }), async (req, res) => {
  const { page } = RunsQuery.parse(req.query);
  const [total, items, openCount, byKind] = await Promise.all([
    prisma.reconciliationRun.count(),
    prisma.reconciliationRun.findMany({ orderBy: { createdAt: 'desc' }, skip: (page - 1) * 20, take: 20, include: { runBy: { select: { name: true } } } }),
    prisma.reconciliationItem.count({ where: { status: 'OPEN' } }),
    prisma.reconciliationItem.groupBy({ by: ['kind'], where: { status: 'OPEN' }, _count: true }),
  ]);
  res.json({
    page,
    total,
    totalPages: Math.max(1, Math.ceil(total / 20)),
    summary: { open: openCount, byKind: Object.fromEntries(byKind.map((k) => [k.kind, k._count])), lastRun: items[0] ?? null },
    items: items.map((r) => ({ ...r, runBy: r.runBy?.name ?? 'System (nightly)' })),
  });
});

reconciliationRouter.get('/items', requirePermission('reconciliation.view'), validate({ query: ItemsQuery }), async (req, res) => {
  const q = ItemsQuery.parse(req.query);
  // In an OEM scope only items about that OEM's bookings are listed (items without a booking show for "All OEMs").
  const { ids: oemIds } = await getOemScope(req);
  const scopedBookings = oemIds ? (await prisma.booking.findMany({ where: { oemId: { in: oemIds } }, select: { id: true } })).map((b) => b.id) : null;
  const where = { ...(q.status ? { status: q.status } : {}), ...(q.kind ? { kind: q.kind } : {}), ...(q.runId ? { runId: q.runId } : {}), ...(scopedBookings ? { bookingId: { in: scopedBookings } } : {}) };
  const [total, items] = await Promise.all([
    prisma.reconciliationItem.count({ where }),
    prisma.reconciliationItem.findMany({ where, orderBy: [{ status: 'asc' }, { createdAt: 'desc' }], skip: (q.page - 1) * 20, take: 20, include: { resolvedBy: { select: { name: true } } } }),
  ]);
  // booking_id is the booking uuid; show the OEM booking ID and link by public_id.
  const ids = [...new Set(items.map((i) => i.bookingId).filter((x): x is string => !!x))];
  const refs = new Map((await prisma.booking.findMany({ where: { id: { in: ids } }, select: { id: true, publicId: true, oemBookingId: true } })).map((b) => [b.id, b]));
  res.json({
    page: q.page,
    total,
    totalPages: Math.max(1, Math.ceil(total / 20)),
    items: items.map((i) => ({ ...i, bookingId: i.bookingId ? (refs.get(i.bookingId)?.oemBookingId ?? null) : null, publicId: i.bookingId ? (refs.get(i.bookingId)?.publicId ?? null) : null, resolvedBy: i.resolvedBy?.name ?? (i.resolvedAt ? 'System' : null) })),
  });
});

reconciliationRouter.post('/run', requirePermission('reconciliation.run'), validate({ body: RunBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof RunBody>;
  const d = defaultPeriod();
  const run = await runReconciliation({ type: 'MANUAL', from: b.from ? new Date(b.from) : d.from, to: b.to ? new Date(b.to) : d.to, actor: req.user!, ip: req.ip });
  res.status(201).json(run);
});

reconciliationRouter.post('/items/:id/resolve', requirePermission('reconciliation.run'), validate({ params: IdParams, body: ResolveBody, query: none }), async (req, res) => {
  const item = await resolveItem(String(req.params.id), (req.body as z.infer<typeof ResolveBody>).note, req.user!, req.ip);
  res.json(item);
});
