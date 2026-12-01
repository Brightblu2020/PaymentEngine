import type { Prisma } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import {requirePermission } from '../auth/middleware.js';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { getOemScope } from '../services/oemScope.js';
import { validate } from '../lib/validate.js';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DateParam = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Query = z
  .object({
    actorId: z.union([z.string().uuid(), z.literal('system')]).optional(),
    role: z.enum(['ADMIN', 'MANAGER', 'OPERATIONS', 'ACCOUNTANT']).optional(),
    action: z.string().trim().max(60).optional(),
    entityType: z.string().trim().max(60).optional(),
    q: z.string().trim().max(100).optional(),
    from: DateParam.optional(),
    to: DateParam.optional(),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    limit: z.coerce.number().int().min(1).max(200).default(25),
  })
  .strict();
const istDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - IST_OFFSET_MS);

export const auditLogRouter = Router();

/**
 * Audit rows are not tagged with an OEM and their before/after data can belong to any OEM, so the log
 * is only for users with access to ALL OEMs (a user limited to some OEMs gets 403).
 */
auditLogRouter.use(async (req, _res, next) => {
  try {
    if ((await getOemScope(req)).allowed) throw new HttpError(403, 'AUDIT_LOG_ALL_OEMS_ONLY', 'The audit log needs access to all OEMs');
    next();
  } catch (e) {
    next(e);
  }
});

/** Read-only view of the append-only audit trail. ADMIN and MANAGER only. Rows with no actor are "system". */
auditLogRouter.get('/', requirePermission('audit.view'), validate({ query: Query }), async (req, res) => {
  const f = Query.parse(req.query);
  const where: Prisma.AuditLogWhereInput = {
    ...(f.actorId === 'system' ? { actorId: null } : f.actorId ? { actorId: f.actorId } : {}),
    ...(f.role ? { actorRole: f.role } : {}),
    ...(f.action ? { action: f.action } : {}),
    ...(f.entityType ? { entityType: f.entityType } : {}),
    ...(f.q ? { OR: [{ entityId: { contains: f.q, mode: 'insensitive' } }, { ip: { contains: f.q } }] } : {}),
    ...(f.from || f.to
      ? { createdAt: { ...(f.from ? { gte: istDay(f.from) } : {}), ...(f.to ? { lt: new Date(istDay(f.to).getTime() + 86_400_000) } : {}) } }
      : {}),
  };
  const [total, rows, actions, entityTypes, users, today] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (f.page - 1) * f.limit, take: f.limit }),
    prisma.auditLog.findMany({ distinct: ['action'], select: { action: true }, orderBy: { action: 'asc' } }),
    prisma.auditLog.findMany({ distinct: ['entityType'], select: { entityType: true }, orderBy: { entityType: 'asc' } }),
    prisma.user.findMany({ select: { id: true, name: true, email: true, role: true }, orderBy: { name: 'asc' } }),
    prisma.auditLog.count({ where: { createdAt: { gte: new Date(Date.now() - 86_400_000) } } }),
  ]);
  const byId = new Map(users.map((u) => [u.id, u]));
  res.json({
    page: f.page,
    pageSize: f.limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / f.limit)),
    summary: { total: await prisma.auditLog.count(), last24h: today, users: users.length },
    facets: { actions: actions.map((a) => a.action), entityTypes: entityTypes.map((e) => e.entityType), users },
    items: rows.map((r) => {
      const u = r.actorId ? byId.get(r.actorId) : null;
      return { ...r, actor: u ? { id: u.id, name: u.name, email: u.email } : { id: null, name: 'System', email: 'automated' } };
    }),
  });
});
