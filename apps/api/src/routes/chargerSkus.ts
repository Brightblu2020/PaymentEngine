import { Prisma } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import {requirePermission } from '../auth/middleware.js';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { none, validate } from '../lib/validate.js';
import { ChargerSkuData, toColumns, type Connector } from '../services/charger-sku.mapper.js';
import { skuView } from '../services/chargerSkus.js';

const IdParams = z.object({ id: z.string().uuid() }).strict();
const ListQuery = z
  .object({
    active: z.enum(['true', 'false']).optional(),
    /** Booking form: only SKUs enabled for this OEM. */
    oemId: z.string().uuid().optional(),
    q: z.string().trim().max(60).optional(),
    chargerType: z.string().trim().max(60).optional(),
  })
  .strict();
const CreateBody = ChargerSkuData.extend({ active: z.boolean().default(true) }).strict();
/** The SKU code is read-only after creation: bookings refer to it. */
const UpdateBody = ChargerSkuData.omit({ skuCode: true })
  .extend({ active: z.boolean() })
  .partial()
  .strict()
  .refine((o) => Object.keys(o).length > 0, 'Nothing to update');

/** /api/v1/charger-skus. Any signed-in role can read (booking form, filters); only Admin can change. */
export const chargerSkuRouter = Router();

chargerSkuRouter.get('/', requirePermission('bookings.view', 'reports.view', 'settings.skus', 'settings.oems'), validate({ query: ListQuery }), async (req, res) => {
  const q = ListQuery.parse(req.query);
  const c = q.q ? { contains: q.q, mode: 'insensitive' as const } : null;
  const rows = await prisma.chargerSku.findMany({
    where: {
      ...(q.active ? { active: q.active === 'true' } : {}),
      ...(q.chargerType ? { chargerType: q.chargerType } : {}),
      ...(q.oemId ? { oemLinks: { some: { oemId: q.oemId, active: true } } } : {}),
      ...(c ? { OR: [{ skuCode: c }, { modelName: c }, { chargerType: c }] } : {}),
    },
    orderBy: [{ active: 'desc' }, { skuCode: 'asc' }],
    include: { _count: { select: { bookings: true } } },
  });
  res.json({ items: rows.map((s) => ({ ...skuView(s), bookingCount: s._count.bookings })) });
});

/** Existing values for the form comboboxes. */
chargerSkuRouter.get('/options', requirePermission('settings.skus'), validate({ query: none }), async (_req, res) => {
  const rows = await prisma.chargerSku.findMany({ select: { chargerType: true, connectors: true } });
  const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const connectors = rows.flatMap((r) => r.connectors as Connector[]);
  res.json({ chargerTypes: uniq(rows.map((r) => r.chargerType)), connectorStandards: uniq(connectors.map((x) => x.standard)), connectorTypes: uniq(connectors.map((x) => x.type)) });
});

const duplicate = (code: string): never => {
  throw new HttpError(409, 'DUPLICATE_SKU', `SKU code ${code} already exists`);
};
const audit = (tx: Prisma.TransactionClient, req: { user?: { id: string; role: Prisma.AuditLogCreateInput['actorRole'] }; ip?: string }, action: string, id: string, before: object | null, after: object | null) =>
  tx.auditLog.create({
    data: {
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action,
      entityType: 'charger_sku',
      entityId: id,
      before: (before ?? undefined) as Prisma.InputJsonObject | undefined,
      after: (after ?? undefined) as Prisma.InputJsonObject | undefined,
      ip: req.ip ?? null,
    },
  });

chargerSkuRouter.post('/', requirePermission('settings.skus'), validate({ body: CreateBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof CreateBody>;
  try {
    const sku = await prisma.$transaction(async (tx) => {
      const created = await tx.chargerSku.create({ data: { ...toColumns(b), active: b.active, createdById: req.user!.id, updatedById: req.user!.id } });
      await audit(tx, req, 'CHARGER_SKU_CREATED', created.id, null, skuView(created));
      return created;
    });
    res.status(201).json(skuView(sku));
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') duplicate(b.skuCode);
    throw e;
  }
});

/** Edit, activate or deactivate. Audited with the changed fields only (before/after). */
chargerSkuRouter.patch('/:id', requirePermission('settings.skus'), validate({ params: IdParams, body: UpdateBody, query: none }), async (req, res) => {
  const id = String(req.params.id);
  const b = req.body as z.infer<typeof UpdateBody>;
  const sku = await prisma.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM charger_skus WHERE id = ${id}::uuid FOR UPDATE`;
    if (!locked) throw new HttpError(404, 'NOT_FOUND', 'Charger SKU not found');
    const current = await tx.chargerSku.findUniqueOrThrow({ where: { id } });
    const updated = await tx.chargerSku.update({ where: { id }, data: { ...b, updatedById: req.user!.id } });
    const before = skuView(current);
    const after = skuView(updated);
    const keys = (Object.keys(after) as (keyof typeof after)[]).filter((k) => k !== 'updatedAt' && JSON.stringify(before[k]) !== JSON.stringify(after[k]));
    if (keys.length) {
      const pick = (o: typeof after) => Object.fromEntries(keys.map((k) => [k, o[k]]));
      const action = keys.length === 1 && keys[0] === 'active' ? (updated.active ? 'CHARGER_SKU_ACTIVATED' : 'CHARGER_SKU_DEACTIVATED') : 'CHARGER_SKU_UPDATED';
      await audit(tx, req, action, id, pick(before), pick(after));
    }
    return updated;
  });
  res.json(skuView(sku));
});

/** Delete an unused SKU. A SKU used by any booking cannot be deleted: deactivate it instead. */
chargerSkuRouter.delete('/:id', requirePermission('settings.skus'), validate({ params: IdParams, query: none }), async (req, res) => {
  const id = String(req.params.id);
  await prisma.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM charger_skus WHERE id = ${id}::uuid FOR UPDATE`;
    if (!locked) throw new HttpError(404, 'NOT_FOUND', 'Charger SKU not found');
    const current = await tx.chargerSku.findUniqueOrThrow({ where: { id }, include: { _count: { select: { bookings: true } } } });
    if (current._count.bookings > 0) {
      throw new HttpError(409, 'SKU_IN_USE', `${current.skuCode} is used by ${current._count.bookings} booking(s). Deactivate it instead.`, { bookingCount: current._count.bookings });
    }
    await tx.oemChargerSku.deleteMany({ where: { chargerSkuId: id } }); // unused, so its OEM links can go too
    await tx.chargerSku.delete({ where: { id } });
    await audit(tx, req, 'CHARGER_SKU_DELETED', id, skuView(current), null);
  });
  res.json({ ok: true });
});
