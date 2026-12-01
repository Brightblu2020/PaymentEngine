import { Prisma } from '@prisma/client';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { requireRole } from '../auth/middleware.js';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { none, validate } from '../lib/validate.js';
import { assertOemAllowed, getOemScope } from '../services/oemScope.js';
import { testPasswordHash, userView } from '../services/users.js';

const OemBody = z.object({ oemId: z.string().uuid().nullable() }).strict();
const IdParams = z.object({ id: z.string().uuid() }).strict();
const AccessBody = z.object({ oemIds: z.array(z.string().uuid()).max(50) }).strict();
const StaffRole = z.enum(['ADMIN', 'MANAGER', 'OPERATIONS', 'ACCOUNTANT']);
const NewUserBody = z
  .object({ email: z.string().trim().toLowerCase().email().max(200), name: z.string().trim().min(1, 'Required').max(120), role: StaffRole, oemIds: z.array(z.string().uuid()).max(50).default([]) })
  .strict();
const UserPatch = z
  .object({ name: z.string().trim().min(1).max(120), role: StaffRole, active: z.boolean() })
  .partial()
  .strict()
  .refine((o) => Object.keys(o).length > 0, 'Nothing to update');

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

/**
 * /api/v1/users (Admin): Global settings → BrightBlu users (invite, role, OEM restriction, activate/deactivate).
 * OEM users are managed under OEM settings → Users (/api/v1/oems/:id/users).
 */
export const userRouter = Router();
userRouter.use(requireRole('ADMIN'));

const audit = (tx: Prisma.TransactionClient, req: Request, action: string, entityId: string, before: object | null, after: object | null) =>
  tx.auditLog.create({ data: { actorId: req.user!.id, actorRole: req.user!.role, action, entityType: 'user', entityId, before: (before ?? undefined) as Prisma.InputJsonObject | undefined, after: (after ?? undefined) as Prisma.InputJsonObject | undefined, ip: req.ip } });

async function assertOemsExist(oemIds: string[]) {
  if (oemIds.length && (await prisma.oem.count({ where: { id: { in: oemIds } } })) !== oemIds.length) throw new HttpError(422, 'INVALID_OEM', 'Unknown OEM');
}

userRouter.get('/', validate({ query: none }), async (_req, res) => {
  const users = await prisma.user.findMany({ where: { orgType: 'BRIGHTBLU' }, orderBy: [{ active: 'desc' }, { role: 'asc' }, { name: 'asc' }], include: { oemAccess: { include: { oem: { select: { id: true, name: true } } } } } });
  res.json({ items: users.map((u) => ({ ...userView(u), oems: u.oemAccess.map((a) => a.oem) })) });
});

/** "Invite" in test mode = create the user; they sign in with TEST_USER_PASSWORD. */
userRouter.post('/', validate({ body: NewUserBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof NewUserBody>;
  const oemIds = [...new Set(b.oemIds)];
  await assertOemsExist(oemIds);
  const passwordHash = await testPasswordHash();
  try {
    const u = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({ data: { email: b.email, name: b.name, role: b.role, orgType: 'BRIGHTBLU', passwordHash } });
      if (oemIds.length) await tx.userOemAccess.createMany({ data: oemIds.map((oemId) => ({ userId: created.id, oemId, createdById: req.user!.id })) });
      await audit(tx, req, 'USER_CREATED', created.id, null, { email: created.email, name: created.name, role: created.role, orgType: 'BRIGHTBLU', oemIds });
      return created;
    });
    res.status(201).json(userView(u));
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new HttpError(409, 'DUPLICATE_EMAIL', 'A user with this email already exists');
    throw e;
  }
});

/** Name, role, active. An Admin cannot deactivate or demote themselves (so there is always an Admin). */
userRouter.patch('/:id', validate({ params: IdParams, body: UserPatch, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof UserPatch>;
  const id = String(req.params.id);
  if (id === req.user!.id && (b.active === false || (b.role && b.role !== 'ADMIN'))) throw new HttpError(422, 'SELF_CHANGE', 'You cannot deactivate yourself or remove your own Admin role');
  const u = await prisma.$transaction(async (tx) => {
    const current = await tx.user.findFirst({ where: { id, orgType: 'BRIGHTBLU' } });
    if (!current) throw new HttpError(404, 'NOT_FOUND', 'User not found');
    const updated = await tx.user.update({ where: { id }, data: b });
    const keys = (['name', 'role', 'active'] as const).filter((k) => k in b && current[k] !== updated[k]);
    if (keys.length) {
      const action = keys.length === 1 && keys[0] === 'active' ? (updated.active ? 'USER_ACTIVATED' : 'USER_DEACTIVATED') : 'USER_UPDATED';
      await audit(tx, req, action, id, Object.fromEntries(keys.map((k) => [k, current[k]])), Object.fromEntries(keys.map((k) => [k, updated[k]])));
    }
    return updated;
  });
  res.json(userView(u));
});

/** Replace a user's OEM access. An empty list = access to all OEMs. */
userRouter.put('/:id/oem-access', validate({ params: IdParams, body: AccessBody, query: none }), async (req, res) => {
  const id = String(req.params.id);
  const oemIds = [...new Set((req.body as z.infer<typeof AccessBody>).oemIds)];
  const user = await prisma.user.findUnique({ where: { id }, include: { oemAccess: true } });
  if (!user) throw new HttpError(404, 'NOT_FOUND', 'User not found');
  // OEM users are tied to their one OEM; OEM restrictions are for BrightBlu users only.
  if (user.orgType !== 'BRIGHTBLU') throw new HttpError(422, 'NOT_BRIGHTBLU_USER', 'OEM access applies to BrightBlu users only');
  await assertOemsExist(oemIds);
  const before = user.oemAccess.map((a) => a.oemId).sort();
  await prisma.$transaction(async (tx) => {
    await tx.userOemAccess.deleteMany({ where: { userId: id } });
    if (oemIds.length) await tx.userOemAccess.createMany({ data: oemIds.map((oemId) => ({ userId: id, oemId, createdById: req.user!.id })) });
    // A switcher choice outside the new access is cleared.
    if (oemIds.length && user.preferredOemId && !oemIds.includes(user.preferredOemId)) await tx.user.update({ where: { id }, data: { preferredOemId: null } });
    await audit(tx, req, 'USER_OEM_ACCESS_UPDATED', id, { oemIds: before }, { oemIds: [...oemIds].sort() });
  });
  res.json({ id, oemIds });
});
