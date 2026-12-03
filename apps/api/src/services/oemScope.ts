import { Prisma } from '@prisma/client';
import type { Request } from 'express';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';

/**
 * Which OEMs a request may see.
 * - allowed: OEMs the user may access (user_oem_access); null = no restriction (all OEMs).
 * - selected: the OEM picked in the top-bar switcher (users.preferred_oem_id), if still allowed.
 * - ids: what lists show: the selected OEM, else every allowed OEM (null = all).
 * The API applies this on every staff query: lists are filtered, single records outside `allowed` get 403.
 */
export type OemScope = { allowed: string[] | null; selected: string | null; ids: string[] | null };

const CACHE = Symbol('oemScope');
type WithCache = Request & { [CACHE]?: Promise<OemScope> };

export function getOemScope(req: Request): Promise<OemScope> {
  const r = req as WithCache;
  r[CACHE] ??= (async () => {
    const user0 = req.user!;
    // OEM (and dealer) users see exactly their own OEM; there is no switcher for them.
    if (user0.orgType !== 'BRIGHTBLU') {
      const own = user0.oemId ? [user0.oemId] : [];
      return { allowed: own, selected: user0.oemId, ids: own };
    }
    const userId = user0.id;
    const [access, user] = await Promise.all([
      prisma.userOemAccess.findMany({ where: { userId }, select: { oemId: true } }),
      prisma.user.findUnique({ where: { id: userId }, select: { preferredOemId: true } }),
    ]);
    const allowed = access.length ? access.map((a) => a.oemId) : null;
    const pref = user?.preferredOemId ?? null;
    const selected = pref && (!allowed || allowed.includes(pref)) ? pref : null;
    return { allowed, selected, ids: selected ? [selected] : allowed };
  })();
  return r[CACHE];
}

/** 403 when the user may not access this OEM (the switcher selection does not hide single records). */
export function assertOemAllowed(scope: OemScope, oemId: string) {
  if (scope.allowed && !scope.allowed.includes(oemId)) throw new HttpError(403, 'OEM_FORBIDDEN', 'You do not have access to this OEM');
}

/** A link payment by its stage, a bulk payment (no stage) by its allocations. */
const paymentIn = (ids: string[]): Prisma.PaymentWhereInput => ({
  OR: [{ bookingStage: { booking: { oemId: { in: ids } } } }, { allocations: { some: { bookingStage: { booking: { oemId: { in: ids } } } } } }],
});

/** Prisma filters for the common entities. `{}` when every OEM is in scope. */
export const scopeWhere = {
  booking: (ids: string[] | null): Prisma.BookingWhereInput => (ids ? { oemId: { in: ids } } : {}),
  stage: (ids: string[] | null): Prisma.BookingStageWhereInput => (ids ? { booking: { oemId: { in: ids } } } : {}),
  request: (ids: string[] | null): Prisma.PaymentRequestWhereInput => (ids ? { bookingStage: { booking: { oemId: { in: ids } } } } : {}),
  payment: (ids: string[] | null): Prisma.PaymentWhereInput => (ids ? paymentIn(ids) : {}),
  refund: (ids: string[] | null): Prisma.RefundWhereInput => (ids ? { payment: paymentIn(ids) } : {}),
  invoice: (ids: string[] | null): Prisma.ZohoDocumentWhereInput => (ids ? { oemId: { in: ids } } : {}),
};

/** SQL condition on an oem_id column, e.g. scopeSql(ids, 'b.oem_id'). */
export const scopeSql = (ids: string[] | null, column: string) => (ids ? Prisma.sql`${Prisma.raw(column)} = ANY(${ids}::uuid[])` : Prisma.sql`TRUE`);
