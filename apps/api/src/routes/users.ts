import { Prisma, type Role } from '@prisma/client';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { none, validate } from '../lib/validate.js';
import { assertOemAllowed, getOemScope } from '../services/oemScope.js';
import { AccountFields, IndianMobile, userView } from '../services/users.js';
import { createInvitedUserTx, deliverInvite, LATEST_INVITE, resendInvite, revokeInvite, revokeOpenLinks, statusChange } from '../services/accounts.js';
import { computePermissions, isAllowedFor, PERMISSION_KEYS, PERMISSIONS, ROLE_ORG, usersAdmins, type PermissionKey } from '../services/permissions.js';

const OemBody = z.object({ oemId: z.string().uuid().nullable() }).strict();
const IdParams = z.object({ id: z.string().uuid() }).strict();
const AccessBody = z.object({ oemIds: z.array(z.string().uuid()).max(50) }).strict();
const StaffRole = z.enum(['ADMIN', 'MANAGER', 'OPERATIONS', 'ACCOUNTANT']);
/**
 * Add a user of any org type (Step 7a): name, email, mobile and designation are required; no password.
 * BRIGHTBLU: a staff role and an optional OEM restriction. OEM: the OEM (role OEM_USER). DEALER: OEM + dealer.
 */
const NewUserBody = z
  .object({
    ...AccountFields,
    orgType: z.enum(['BRIGHTBLU', 'OEM', 'DEALER']).default('BRIGHTBLU'),
    role: z.enum(['ADMIN', 'MANAGER', 'OPERATIONS', 'ACCOUNTANT', 'OEM_USER', 'DEALER_USER']).default('OPERATIONS'),
    oemId: z.string().uuid().optional(),
    dealerId: z.string().uuid().optional(),
    oemIds: z.array(z.string().uuid()).max(50).default([]),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (ROLE_ORG[b.role] !== b.orgType) ctx.addIssue({ code: 'custom', path: ['role'], message: `Role ${b.role} is not for ${b.orgType.toLowerCase()} users` });
    if (b.orgType !== 'BRIGHTBLU' && !b.oemId) ctx.addIssue({ code: 'custom', path: ['oemId'], message: 'Select the OEM' });
    if (b.orgType === 'DEALER' && !b.dealerId) ctx.addIssue({ code: 'custom', path: ['dealerId'], message: 'Select the dealer' });
    if (b.orgType !== 'BRIGHTBLU' && b.oemIds.length) ctx.addIssue({ code: 'custom', path: ['oemIds'], message: 'OEM restriction is for BRIGHTBLU users only' });
  });
const UserPatch = z
  .object({ name: z.string().trim().min(1).max(120), phone: IndianMobile, designation: z.string().trim().min(1).max(80), role: StaffRole, active: z.boolean() })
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
// Mounted with requirePermission('settings.users') (Step 5i).

const audit = (tx: Prisma.TransactionClient, req: Request, action: string, entityId: string, before: object | null, after: object | null) =>
  tx.auditLog.create({ data: { actorId: req.user!.id, actorRole: req.user!.role, action, entityType: 'user', entityId, before: (before ?? undefined) as Prisma.InputJsonObject | undefined, after: (after ?? undefined) as Prisma.InputJsonObject | undefined, ip: req.ip } });

async function assertOemsExist(oemIds: string[]) {
  if (oemIds.length && (await prisma.oem.count({ where: { id: { in: oemIds } } })) !== oemIds.length) throw new HttpError(422, 'INVALID_OEM', 'Unknown OEM');
}

const ListQuery = z
  .object({
    orgType: z.enum(['BRIGHTBLU', 'OEM', 'DEALER', 'ALL']).default('BRIGHTBLU'),
    oemId: z.string().uuid().optional(),
    dealerId: z.string().uuid().optional(),
    role: z.enum(['ADMIN', 'MANAGER', 'OPERATIONS', 'ACCOUNTANT', 'OEM_USER', 'OEM_ADMIN', 'DEALER_USER']).optional(),
    q: z.string().trim().max(100).optional(),
  })
  .strict();

/** Users of every org type (Settings → Users & access); defaults to BrightBlu users. */
userRouter.get('/', validate({ query: ListQuery }), async (req, res) => {
  const f = ListQuery.parse(req.query);
  const users = await prisma.user.findMany({
    where: {
      isService: false, // API service users (e.g. "Tata Power API") cannot log in and are managed with their API client
      ...(f.orgType !== 'ALL' ? { orgType: f.orgType } : {}),
      ...(f.oemId ? { OR: [{ oemId: f.oemId }, { oemAccess: { some: { oemId: f.oemId } } }] } : {}),
      ...(f.dealerId ? { dealerId: f.dealerId } : {}),
      ...(f.role ? { role: f.role } : {}),
      ...(f.q ? { AND: [{ OR: [{ name: { contains: f.q, mode: 'insensitive' } }, { email: { contains: f.q, mode: 'insensitive' } }] }] } : {}),
    },
    orderBy: [{ active: 'desc' }, { orgType: 'asc' }, { role: 'asc' }, { name: 'asc' }],
    include: { ...LATEST_INVITE, oemAccess: { include: { oem: { select: { id: true, name: true } } } }, oem: { select: { id: true, name: true } }, dealer: { select: { id: true, name: true, dealerCode: true } }, _count: { select: { permissionOverrides: true } } },
  });
  res.json({ items: users.map(({ _count, ...u }) => ({ ...userView(u), oems: u.oemAccess.map((a) => a.oem), oem: u.oem, dealer: u.dealer, overrides: _count.permissionOverrides })) });
});

/* ---------- access control (Step 5i) ---------- */

const RoleParam = z.object({ role: z.enum(['ADMIN', 'MANAGER', 'OPERATIONS', 'ACCOUNTANT', 'OEM_USER', 'OEM_ADMIN', 'DEALER_USER']) }).strict();
const KeyParams = z.object({ id: z.string().uuid(), key: z.enum(PERMISSION_KEYS as [PermissionKey, ...PermissionKey[]]) }).strict();
/** Access changes need no reason (Step 5j). Older clients may still send one; it is accepted and ignored. */
const IgnoredReason = z.string().max(500).optional();
const OverrideBody = z.object({ effect: z.enum(['ALLOW', 'DENY']).nullable(), reason: IgnoredReason }).strict();
const ResetBody = z.object({ reason: IgnoredReason }).strict().default({});
const RoleBody = z.object({ keys: z.array(z.enum(PERMISSION_KEYS as [PermissionKey, ...PermissionKey[]])).max(100), reason: IgnoredReason, confirm: z.boolean().default(false) }).strict();

/**
 * Guardrails, checked on the state AFTER a change (inside its transaction, so a failure rolls it back):
 * at least one active BrightBlu user keeps settings.users, and the acting Admin keeps their own.
 */
async function assertGuardrails(tx: Prisma.TransactionClient, req: Request) {
  const admins = await usersAdmins(tx);
  if (admins.length === 0) throw new HttpError(422, 'LAST_ADMIN', 'At least one active BRIGHTBLU user must keep "Users and access" (settings.users)');
  if (!admins.includes(req.user!.id)) throw new HttpError(422, 'SELF_LOCKOUT', 'You cannot remove your own "Users and access" permission');
}

/** One user's access: every permission with its role default, override, effective value and source. */
userRouter.get('/:id/access', validate({ params: IdParams, query: none }), async (req, res) => {
  const u = await prisma.user.findUnique({
    where: { id: String(req.params.id) },
    include: { oemAccess: { include: { oem: { select: { id: true, name: true } } } }, oem: { select: { id: true, name: true } }, dealer: { select: { id: true, name: true, dealerCode: true } }, permissionOverrides: { include: { setBy: { select: { name: true } } } } },
  });
  if (!u) throw new HttpError(404, 'NOT_FOUND', 'User not found');
  const [roleRows, effective] = await Promise.all([prisma.rolePermission.findMany({ where: { role: u.role } }), computePermissions(u)]);
  const roleKeys = new Set(roleRows.map((r) => r.permissionKey));
  res.json({
    user: { ...userView(u), oems: u.oemAccess.map((a) => a.oem), oem: u.oem, dealer: u.dealer },
    permissions: PERMISSIONS.map((p) => {
      const o = u.permissionOverrides.find((x) => x.permissionKey === p.key);
      const allowedForOrg = isAllowedFor(p.key, u.orgType);
      return {
        key: p.key,
        module: p.module,
        description: p.description,
        allowedForOrg,
        roleDefault: roleKeys.has(p.key),
        override: o ? { effect: o.effect, setBy: o.setBy.name, setAt: o.setAt } : null,
        effective: effective.has(p.key),
        source: o ? (o.effect === 'ALLOW' ? 'ALLOWED_BY_OVERRIDE' : 'DENIED_BY_OVERRIDE') : roleKeys.has(p.key) && allowedForOrg ? 'FROM_ROLE' : 'NONE',
      };
    }),
    effective: [...effective].sort(),
  });
});

/** Set (ALLOW / DENY) or remove (null) one override. Audited with before/after. */
userRouter.put('/:id/permissions/:key', validate({ params: KeyParams, body: OverrideBody, query: none }), async (req, res) => {
  const { id, key } = KeyParams.parse(req.params);
  const b = req.body as z.infer<typeof OverrideBody>;
  await prisma.$transaction(async (tx) => {
    const u = await tx.user.findUnique({ where: { id } });
    if (!u) throw new HttpError(404, 'NOT_FOUND', 'User not found');
    if (b.effect === 'ALLOW' && !isAllowedFor(key, u.orgType)) throw new HttpError(422, 'NOT_ALLOWED_FOR_ORG', `${key} cannot be given to a ${u.orgType.toLowerCase()} user`);
    const before = await tx.userPermissionOverride.findUnique({ where: { userId_permissionKey: { userId: id, permissionKey: key } } });
    const beforeEff = (await computePermissions(u, tx)).has(key);
    if (b.effect) await tx.userPermissionOverride.upsert({ where: { userId_permissionKey: { userId: id, permissionKey: key } }, create: { userId: id, permissionKey: key, effect: b.effect, reason: null, setById: req.user!.id }, update: { effect: b.effect, reason: null, setById: req.user!.id, setAt: new Date() } });
    else if (before) await tx.userPermissionOverride.delete({ where: { userId_permissionKey: { userId: id, permissionKey: key } } });
    await tx.user.update({ where: { id }, data: { permissionsVersion: { increment: 1 } } });
    await assertGuardrails(tx, req);
    const afterEff = (await computePermissions(u, tx)).has(key);
    await audit(tx, req, b.effect ? 'PERMISSION_OVERRIDE_SET' : 'PERMISSION_OVERRIDE_REMOVED', id, { key, override: before?.effect ?? null, effective: beforeEff }, { key, override: b.effect, effective: afterEff });
  });
  res.json({ ok: true });
});

/** Remove every override of a user (back to the role defaults). */
userRouter.post('/:id/permissions/reset', validate({ params: IdParams, body: ResetBody, query: none }), async (req, res) => {
  const id = String(req.params.id);
  const removed = await prisma.$transaction(async (tx) => {
    const u = await tx.user.findUnique({ where: { id }, include: { permissionOverrides: true } });
    if (!u) throw new HttpError(404, 'NOT_FOUND', 'User not found');
    await tx.userPermissionOverride.deleteMany({ where: { userId: id } });
    await tx.user.update({ where: { id }, data: { permissionsVersion: { increment: 1 } } });
    await assertGuardrails(tx, req);
    await audit(tx, req, 'PERMISSIONS_RESET', id, { overrides: u.permissionOverrides.map((o) => ({ key: o.permissionKey, effect: o.effect })) }, { overrides: [] });
    return u.permissionOverrides.length;
  });
  res.json({ ok: true, removed });
});

/** Default permissions of every role, and how many users have each role. */
userRouter.get('/roles/permissions', validate({ query: none }), async (_req, res) => {
  const [rows, counts] = await Promise.all([prisma.rolePermission.findMany(), prisma.user.groupBy({ by: ['role'], _count: true })]);
  res.json({
    catalog: PERMISSIONS.map((p) => ({ key: p.key, module: p.module, description: p.description, orgTypes: p.orgTypes })),
    roles: (Object.keys(ROLE_ORG) as Role[]).map((role) => ({ role, orgType: ROLE_ORG[role], users: counts.find((c) => c.role === role)?._count ?? 0, keys: rows.filter((r) => r.role === role).map((r) => r.permissionKey).sort() })),
  });
});

/**
 * Replace a role's default permissions. Without confirm: a preview with the number of users affected.
 * With confirm: applied (guardrails apply), every user of the role picks it up on their next request.
 */
userRouter.put('/roles/:role/permissions', validate({ params: RoleParam, body: RoleBody, query: none }), async (req, res) => {
  const { role } = RoleParam.parse(req.params);
  const b = req.body as z.infer<typeof RoleBody>;
  const keys = [...new Set(b.keys)];
  const bad = keys.filter((k) => !isAllowedFor(k, ROLE_ORG[role]));
  if (bad.length) throw new HttpError(422, 'NOT_ALLOWED_FOR_ORG', `Not allowed for ${ROLE_ORG[role].toLowerCase()} users: ${bad.join(', ')}`, { keys: bad });
  const current = (await prisma.rolePermission.findMany({ where: { role } })).map((r) => r.permissionKey);
  const added = keys.filter((k) => !current.includes(k));
  const removedKeys = current.filter((k) => !keys.includes(k as PermissionKey));
  const affected = await prisma.user.count({ where: { role } });
  if (!b.confirm) return res.json({ preview: true, role, affectedUsers: affected, added, removed: removedKeys });
  await prisma.$transaction(async (tx) => {
    await tx.rolePermission.deleteMany({ where: { role } });
    if (keys.length) await tx.rolePermission.createMany({ data: keys.map((permissionKey) => ({ role, permissionKey })) });
    await tx.user.updateMany({ where: { role }, data: { permissionsVersion: { increment: 1 } } });
    await assertGuardrails(tx, req);
    await tx.auditLog.create({ data: { actorId: req.user!.id, actorRole: req.user!.role, action: 'ROLE_PERMISSIONS_UPDATED', entityType: 'role', entityId: role, before: { keys: current.sort() }, after: { keys: keys.sort(), added, removed: removedKeys, affectedUsers: affected }, ip: req.ip } });
  });
  res.json({ ok: true, role, affectedUsers: affected, added, removed: removedKeys });
});

/** Add a user (any org type) as INVITED and email the set-password link (72 h, single use). */
userRouter.post('/', validate({ body: NewUserBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof NewUserBody>;
  const oemIds = [...new Set(b.oemIds)];
  await assertOemsExist(b.oemId ? [b.oemId, ...oemIds] : oemIds);
  if (b.orgType === 'DEALER' && !(await prisma.dealer.findFirst({ where: { id: b.dealerId!, oemId: b.oemId! }, select: { id: true } }))) {
    throw new HttpError(422, 'INVALID_DEALER', 'The dealer does not belong to this OEM');
  }
  const actor = req.user!;
  try {
    const { user, token } = await prisma.$transaction(async (tx) => {
      const out = await createInvitedUserTx(
        tx,
        { email: b.email, name: b.name, phone: b.phone, designation: b.designation, role: b.role, orgType: b.orgType, oemId: b.orgType === 'BRIGHTBLU' ? null : b.oemId, dealerId: b.orgType === 'DEALER' ? b.dealerId : null },
        actor,
        req.ip,
      );
      if (oemIds.length) await tx.userOemAccess.createMany({ data: oemIds.map((oemId) => ({ userId: out.user.id, oemId, createdById: actor.id })) });
      const u = out.user;
      await audit(tx, req, 'USER_CREATED', u.id, null, { email: u.email, name: u.name, phone: u.phone, designation: u.designation, role: u.role, orgType: u.orgType, oemId: u.oemId, dealerId: u.dealerId, oemIds, status: u.status });
      return out;
    });
    const inviteEmail = await deliverInvite(user, token, actor, req.ip);
    const fresh = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, include: LATEST_INVITE });
    res.status(201).json({ ...userView(fresh), inviteEmail });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new HttpError(409, 'DUPLICATE_EMAIL', 'A user with this email already exists');
    throw e;
  }
});

/**
 * Edit name, mobile, designation (any user) and role (BRIGHTBLU users). `active` disables or enables, like the
 * actions below. An Admin cannot disable or demote themselves (there is always an Admin).
 */
userRouter.patch('/:id', validate({ params: IdParams, body: UserPatch, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof UserPatch>;
  const id = String(req.params.id);
  if (id === req.user!.id && (b.active === false || (b.role && b.role !== 'ADMIN'))) throw new HttpError(422, 'SELF_CHANGE', 'You cannot deactivate yourself or remove your own Admin role');
  const u = await prisma.$transaction(async (tx) => {
    const current = await tx.user.findFirst({ where: { id, isService: false } });
    if (!current) throw new HttpError(404, 'NOT_FOUND', 'User not found');
    if (b.role && current.orgType !== 'BRIGHTBLU') throw new HttpError(422, 'ROLE_FIXED', "Only a BRIGHTBLU user's role can change");
    const { active, ...fields } = b;
    const activeChanged = active !== undefined && active !== current.active;
    const roleChanged = !!b.role && b.role !== current.role;
    const data: Prisma.UserUpdateInput = { ...fields, ...(activeChanged ? statusChange(current, active!) : roleChanged ? { permissionsVersion: { increment: 1 } } : {}) };
    const updated = await tx.user.update({ where: { id }, data, include: LATEST_INVITE });
    if (activeChanged && !active) await revokeOpenLinks(tx, id);
    if (activeChanged || roleChanged) await assertGuardrails(tx, req);
    const keys = (['name', 'phone', 'designation', 'role', 'active', 'status'] as const).filter((k) => current[k] !== updated[k]);
    if (keys.length) {
      const action = activeChanged && keys.every((k) => k === 'active' || k === 'status') ? (updated.active ? 'USER_ACTIVATED' : 'USER_DEACTIVATED') : 'USER_UPDATED';
      await audit(tx, req, action, id, Object.fromEntries(keys.map((k) => [k, current[k]])), Object.fromEntries(keys.map((k) => [k, updated[k]])));
    }
    return updated;
  });
  res.json(userView(u));
});

/** Disable: the user cannot sign in, open sessions end on their next request, open links stop working. */
userRouter.post('/:id/disable', validate({ params: IdParams, query: none }), async (req, res) => {
  const id = String(req.params.id);
  if (id === req.user!.id) throw new HttpError(422, 'SELF_CHANGE', 'You cannot disable yourself');
  const u = await prisma.$transaction(async (tx) => {
    const current = await tx.user.findFirst({ where: { id, isService: false } });
    if (!current) throw new HttpError(404, 'NOT_FOUND', 'User not found');
    if (current.status === 'DISABLED') return tx.user.findUniqueOrThrow({ where: { id }, include: LATEST_INVITE });
    const updated = await tx.user.update({ where: { id }, data: statusChange(current, false), include: LATEST_INVITE });
    await revokeOpenLinks(tx, id);
    await assertGuardrails(tx, req);
    await audit(tx, req, 'USER_DEACTIVATED', id, { status: current.status, active: current.active }, { status: updated.status, active: updated.active });
    return updated;
  });
  res.json(userView(u));
});

/** Enable: ACTIVE again (INVITED if the password was never set; resend the invite then). */
userRouter.post('/:id/enable', validate({ params: IdParams, query: none }), async (req, res) => {
  const id = String(req.params.id);
  const u = await prisma.$transaction(async (tx) => {
    const current = await tx.user.findFirst({ where: { id, isService: false } });
    if (!current) throw new HttpError(404, 'NOT_FOUND', 'User not found');
    if (current.status !== 'DISABLED') return tx.user.findUniqueOrThrow({ where: { id }, include: LATEST_INVITE });
    const updated = await tx.user.update({ where: { id }, data: statusChange(current, true), include: LATEST_INVITE });
    await audit(tx, req, 'USER_ACTIVATED', id, { status: current.status, active: current.active }, { status: updated.status, active: updated.active });
    return updated;
  });
  res.json(userView(u));
});

/** A new invite email with a new link; the old link stops working. */
userRouter.post('/:id/resend-invite', validate({ params: IdParams, query: none }), async (req, res) => {
  const inviteEmail = await resendInvite(String(req.params.id), req.user!, req.ip);
  const u = await prisma.user.findUniqueOrThrow({ where: { id: String(req.params.id) }, include: LATEST_INVITE });
  res.json({ ...userView(u), inviteEmail });
});

/** The open invite link stops working; the user stays Invited until a resend. */
userRouter.post('/:id/revoke-invite', validate({ params: IdParams, query: none }), async (req, res) => {
  await revokeInvite(String(req.params.id), req.user!, req.ip);
  const u = await prisma.user.findUniqueOrThrow({ where: { id: String(req.params.id) }, include: LATEST_INVITE });
  res.json(userView(u));
});

/** Replace a user's OEM access. An empty list = access to all OEMs. */
userRouter.put('/:id/oem-access', validate({ params: IdParams, body: AccessBody, query: none }), async (req, res) => {
  const id = String(req.params.id);
  const oemIds = [...new Set((req.body as z.infer<typeof AccessBody>).oemIds)];
  const user = await prisma.user.findUnique({ where: { id }, include: { oemAccess: true } });
  if (!user) throw new HttpError(404, 'NOT_FOUND', 'User not found');
  // OEM users are tied to their one OEM; OEM restrictions are for BrightBlu users only.
  if (user.orgType !== 'BRIGHTBLU') throw new HttpError(422, 'NOT_BRIGHTBLU_USER', 'OEM access applies to BRIGHTBLU users only');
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
