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
export type ScopeStore = { oemIds: string[] | null };
export const scopeStore = new AsyncLocalStorage<ScopeStore>();

type Filter = (ids: string[]) => Record<string, unknown>;
const viaBooking = (ids: string[]) => ({ booking: { oemId: { in: ids } } });
/** OEM filter per model (Prisma model names). */
const SCOPED: Record<string, Filter> = {
  Booking: (ids) => ({ oemId: { in: ids } }),
  Dealer: (ids) => ({ oemId: { in: ids } }),
  Invoice: (ids) => ({ oemId: { in: ids } }),
  BookingStage: viaBooking,
  PaymentRequest: (ids) => ({ bookingStage: viaBooking(ids) }),
  Payment: (ids) => ({ bookingStage: viaBooking(ids) }),
  Refund: (ids) => ({ payment: { bookingStage: viaBooking(ids) } }),
  FollowUp: (ids) => ({ dealer: { oemId: { in: ids } } }),
  Commissioning: viaBooking,
  DealerImport: (ids) => ({ oemId: { in: ids } }),
};
/** Models created with an oem_id: a create outside the scope is refused. */
const CREATE_CHECK = new Set(['Booking', 'Dealer', 'Invoice', 'DealerImport']);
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
        const ids = scopeStore.getStore()?.oemIds;
        const filter = ids ? SCOPED[model] : undefined;
        if (!ids || !filter) return query(args);
        const a = (args ?? {}) as { where?: Record<string, unknown>; data?: unknown };
        if (WHERE_OPS.has(operation)) a.where = andWhere(a.where, filter(ids));
        if ((operation === 'create' || operation === 'createMany' || operation === 'upsert') && CREATE_CHECK.has(model)) {
          const rows = operation === 'upsert' ? [(a as { create?: unknown }).create] : Array.isArray(a.data) ? a.data : [a.data];
          for (const r of rows as ({ oemId?: string } | undefined)[]) {
            if (r?.oemId && !ids.includes(r.oemId)) throw new HttpError(403, 'OEM_FORBIDDEN', 'You do not have access to this OEM');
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
