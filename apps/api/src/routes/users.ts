import type { Prisma } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../auth/middleware.js';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { none, validate } from '../lib/validate.js';
import { assertOemAllowed, getOemScope } from '../services/oemScope.js';

const OemBody = z.object({ oemId: z.string().uuid().nullable() }).strict();
const IdParams = z.object({ id: z.string().uuid() }).strict();
const AccessBody = z.object({ oemIds: z.array(z.string().uuid()).max(50) }).strict();

/** /api/v1/me: the signed-in user's OEM switcher. */
export const meRouter = Router();

/** OEMs the user may see and the one picked in the switcher (null = all). */
meRouter.get('/oem', validate({ query: none }), async (req, res) => {
  const scope = await getOemScope(req);
  res.json({ selected: scope.selected, allowed: scope.allowed });
});

/** Remembered per user (users.preferred_oem_id); every list and report follows it. */
meRouter.put('/oem', validate({ body: OemBody, query: none }), async (req, res) => {
  const { oemId } = req.body as z.infer<typeof OemBody>;
  const scope = await getOemScope(req);
  if (oemId) {
    if (!(await prisma.oem.findUnique({ where: { id: oemId }, select: { id: true } }))) throw new HttpError(422, 'INVALID_OEM', 'OEM not found');
    assertOemAllowed(scope, oemId);
  }
  if (oemId !== scope.selected) {
    await prisma.$transaction([
      prisma.user.update({ where: { id: req.user!.id }, data: { preferredOemId: oemId } }),
      prisma.auditLog.create({ data: { actorId: req.user!.id, actorRole: req.user!.role, action: 'USER_OEM_SWITCHED', entityType: 'user', entityId: req.user!.id, before: { oemId: scope.selected }, after: { oemId }, ip: req.ip } }),
    ]);
  }
  res.json({ selected: oemId });
});

/** /api/v1/users (Admin): Settings → Users access. Roles stay as they are; this only limits OEMs. */
export const userRouter = Router();
userRouter.use(requireRole('ADMIN'));

userRouter.get('/', validate({ query: none }), async (_req, res) => {
  const users = await prisma.user.findMany({ orderBy: [{ role: 'asc' }, { name: 'asc' }], include: { oemAccess: { include: { oem: { select: { id: true, name: true } } } } } });
  res.json({
    items: users.map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, active: u.active, oems: u.oemAccess.map((a) => a.oem) })),
  });
});

/** Replace a user's OEM access. An empty list = access to all OEMs. */
userRouter.put('/:id/oem-access', validate({ params: IdParams, body: AccessBody, query: none }), async (req, res) => {
  const id = String(req.params.id);
  const oemIds = [...new Set((req.body as z.infer<typeof AccessBody>).oemIds)];
  const user = await prisma.user.findUnique({ where: { id }, include: { oemAccess: true } });
  if (!user) throw new HttpError(404, 'NOT_FOUND', 'User not found');
  if (oemIds.length && (await prisma.oem.count({ where: { id: { in: oemIds } } })) !== oemIds.length) throw new HttpError(422, 'INVALID_OEM', 'Unknown OEM');
  const before = user.oemAccess.map((a) => a.oemId).sort();
  await prisma.$transaction(async (tx) => {
    await tx.userOemAccess.deleteMany({ where: { userId: id } });
    if (oemIds.length) await tx.userOemAccess.createMany({ data: oemIds.map((oemId) => ({ userId: id, oemId, createdById: req.user!.id })) });
    // A switcher choice outside the new access is cleared.
    if (oemIds.length && user.preferredOemId && !oemIds.includes(user.preferredOemId)) await tx.user.update({ where: { id }, data: { preferredOemId: null } });
    await tx.auditLog.create({
      data: { actorId: req.user!.id, actorRole: req.user!.role, action: 'USER_OEM_ACCESS_UPDATED', entityType: 'user', entityId: id, before: { oemIds: before } as Prisma.InputJsonObject, after: { oemIds: [...oemIds].sort() } as Prisma.InputJsonObject, ip: req.ip },
    });
  });
  res.json({ id, oemIds });
});
