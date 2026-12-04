import { AsyncLocalStorage } from 'node:async_hooks';
import { PrismaClient } from '@prisma/client';
import { HttpError } from './errors.js';

/**
 * Central OEM access scope (Step 5h). requireAuth runs every staff request inside `scopeStore` with the
 * OEMs the user may access (null = all). The Prisma extension below adds `oem_id IN (...)` to EVERY query
 * on the OEM-owned tables, so no route can read or write another OEM's data, even by mistake.
 * Code outside a request (jobs, webhooks, poller, mobile app, seed, scripts, tests) has no store and runs
 * unrestricted, like the system it is. Raw SQL is not covered: it must use oemScope.scopeSql().
 */
export type ScopeStore = {
  oemIds: string[] | null;
  /** Dealer users (Step 5i): every row must belong to this dealer as well. */
  dealerId?: string | null;
};
export const scopeStore = new AsyncLocalStorage<ScopeStore>();

type Scope = { ids: string[]; dealerId: string | null };
type Filter = (s: Scope) => Record<string, unknown>;
/** Booking-level condition: OEM, plus the dealer for dealer users. */
const bookingCond = (s: Scope) => ({ oemId: { in: s.ids }, ...(s.dealerId ? { dealerId: s.dealerId } : {}) });
const viaBooking = (s: Scope) => ({ booking: bookingCond(s) });
const paymentCond = (s: Scope) => ({ OR: [{ bookingStage: viaBooking(s) }, { allocations: { some: { bookingStage: viaBooking(s) } } }] });
/** Matches no row (dealer users never see these tables). */
const NONE = { id: { in: [] as string[] } };
/** OEM (and dealer) filter per model (Prisma model names). */
const SCOPED: Record<string, Filter> = {
  Booking: bookingCond,
  Dealer: (s) => ({ oemId: { in: s.ids }, ...(s.dealerId ? { id: s.dealerId } : {}) }),
  ZohoDocument: (s) => ({ oemId: { in: s.ids }, ...(s.dealerId ? { dealerId: s.dealerId } : {}) }),
  BookingStage: viaBooking,
  PaymentRequest: (s) => ({ bookingStage: viaBooking(s) }),
  // A link payment has its stage; a bulk payment (no stage) is reached through its allocations.
  Payment: paymentCond,
  PaymentAllocation: (s) => ({ bookingStage: viaBooking(s) }),
  Refund: (s) => ({ payment: paymentCond(s) }),
  PaymentBatch: (s) => ({ oemId: { in: s.ids }, ...(s.dealerId ? { dealerId: s.dealerId } : {}) }),
  PaymentBatchItem: (s) => ({ batch: { oemId: { in: s.ids }, ...(s.dealerId ? { dealerId: s.dealerId } : {}) } }),
  FollowUp: (s) => (s.dealerId ? NONE : { dealer: { oemId: { in: s.ids } } }),
  Commissioning: viaBooking,
  DealerImport: (s) => (s.dealerId ? NONE : { oemId: { in: s.ids } }),
  Warranty: (s) => ({ oemId: { in: s.ids }, ...(s.dealerId ? { dealerId: s.dealerId } : {}) }),
};
/** Models created with an oem_id: a create outside the scope is refused. */
const CREATE_CHECK = new Set(['Booking', 'Dealer', 'ZohoDocument', 'DealerImport', 'Warranty']);
const WHERE_OPS = new Set(['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy', 'update', 'updateMany', 'delete', 'deleteMany', 'upsert']);

/** Adds the filter without losing the unique keys at the top level (findUnique/update/delete need them). */
function andWhere(where: Record<string, unknown> | undefined, filter: Record<string, unknown>) {
  if (!where) return filter;
  const prev = where.AND === undefined ? [] : Array.isArray(where.AND) ? where.AND : [where.AND];
  return { ...where, AND: [...prev, filter] };
}

const base = new PrismaClient();

// Typed as the plain client: the extension only changes query arguments (no new methods or result
// types), so every existing `Prisma.TransactionClient` signature keeps working.
export const prisma = base.$extends({
  name: 'oem-scope',
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        const store = scopeStore.getStore();
        const dealerId = store?.dealerId ?? null;
        // A dealer user is always limited to its own OEM; the dealer filter needs the OEM list too.
        const ids = store?.oemIds ?? (dealerId ? [] : null);
        const filter = ids ? SCOPED[model] : undefined;
        if (!ids || !filter) return query(args);
        const a = (args ?? {}) as { where?: Record<string, unknown>; data?: unknown };
        if (WHERE_OPS.has(operation)) a.where = andWhere(a.where, filter({ ids, dealerId }));
        if ((operation === 'create' || operation === 'createMany' || operation === 'upsert') && CREATE_CHECK.has(model)) {
          const rows = operation === 'upsert' ? [(a as { create?: unknown }).create] : Array.isArray(a.data) ? a.data : [a.data];
          for (const r of rows as ({ oemId?: string } | undefined)[]) {
            if (r?.oemId && !ids.includes(r.oemId)) throw new HttpError(403, 'OEM_FORBIDDEN', 'You do not have access to this OEM');
            if (dealerId) throw new HttpError(403, 'FORBIDDEN', 'Dealer users cannot create these records');
          }
        }
        return query(a as typeof args);
      },
    },
  },
}) as unknown as PrismaClient;

/** Runs `fn` without the request's OEM scope (system work started from a request, e.g. unique checks). */
// `await` inside the store: Prisma queries are lazy and run only when awaited.
export const unscoped = <T>(fn: () => PromiseLike<T>): Promise<T> => scopeStore.run({ oemIds: null }, async () => await fn());
