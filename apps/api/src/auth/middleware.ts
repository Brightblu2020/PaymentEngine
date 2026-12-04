import type { Role } from '@prisma/client';
import type { RequestHandler } from 'express';
import { scopeStore } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { getOemScope } from '../services/oemScope.js';
import { permissionsFor, type PermissionKey } from '../services/permissions.js';
import { authProvider, AuthError, type AuthUser } from './index.js';

export const SESSION_COOKIE = 'bb_session';

/** The only API paths a dealer user may call. Everything else is staff or OEM API. */
export const DEALER_PATHS = ['/api/v1/auth', '/api/v1/me', '/api/v1/oems', '/api/v1/dealer'];
/** A user's own display preferences (Step 7c: theme). The one write every org type may make, besides sign-out. */
export const OWN_PREFERENCES_PATH = '/api/v1/auth/me/preferences';
/** The only writes a dealer user may make: its bulk payments. */
export const DEALER_WRITE_PATHS = ['/api/v1/dealer/payment-batches'];

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      /** Effective permissions of req.user (Step 5i), set by requireAuth. */
      permissions?: Set<string>;
    }
  }
}

export const requireAuth: RequestHandler = async (req, _res, next) => {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return next(new HttpError(401, 'UNAUTHENTICATED', 'Please sign in'));
  try {
    req.user = await authProvider.verify(token);
  } catch (e) {
    if (e instanceof AuthError) return next(new HttpError(401, 'UNAUTHENTICATED', 'Session expired. Please sign in again'));
    return next(e);
  }
  const url = req.originalUrl.split('?')[0]!;
  // Dealer users use only the dealer portal API (plus sign-in, their profile and their OEM's logo).
  if (req.user.orgType === 'DEALER' && (!req.user.dealerId || !DEALER_PATHS.some((p) => url === p || url.startsWith(`${p}/`)))) {
    return next(new HttpError(403, 'DEALER_PORTAL_ONLY', 'Dealer accounts can use the dealer portal only'));
  }
  // OEM and dealer users are read-only everywhere: only sign-out, and for dealers their bulk payments.
  const dealerWrite = req.user.orgType === 'DEALER' && DEALER_WRITE_PATHS.some((p) => url === p || url.startsWith(`${p}/`));
  if (req.user.orgType !== 'BRIGHTBLU' && !['GET', 'HEAD'].includes(req.method) && !url.startsWith('/api/v1/auth/logout') && url !== OWN_PREFERENCES_PATH && !dealerWrite) {
    return next(new HttpError(403, 'READ_ONLY', 'Your account can view data only'));
  }
  try {
    req.permissions = await permissionsFor(req.user);
    // Every query in this request is limited to the OEMs (and, for dealer users, the dealer) this user may access (lib/db.ts).
    const { allowed } = await getOemScope(req);
    scopeStore.run({ oemIds: allowed, dealerId: req.user.orgType === 'DEALER' ? req.user.dealerId : null }, next);
  } catch (e) {
    if (e instanceof AuthError) return next(new HttpError(401, 'UNAUTHENTICATED', 'Session expired. Please sign in again'));
    next(e);
  }
};

/** Use after requireAuth. */
export const requireRole =
  (...roles: Role[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.user) return next(new HttpError(401, 'UNAUTHENTICATED', 'Please sign in'));
    if (!roles.includes(req.user.role)) return next(new HttpError(403, 'FORBIDDEN', 'You do not have access to this'));
    next();
  };

/** Marks a middleware as the route's access decision (the route-coverage test looks for it). */
export const ACCESS_CHECK = Symbol('accessCheck');
type Marked = RequestHandler & { [ACCESS_CHECK]?: string[] };

/**
 * Use after requireAuth: 403 unless the user holds at least one of the permissions (Step 5i). Replaces the
 * fixed role lists; requireRole stays only where it means an org type (the dealer portal).
 */
export const requirePermission = (...keys: PermissionKey[]): RequestHandler => {
  const fn: Marked = (req, _res, next) => {
    if (!req.user) return next(new HttpError(401, 'UNAUTHENTICATED', 'Please sign in'));
    if (!keys.some((k) => req.permissions?.has(k))) return next(new HttpError(403, 'FORBIDDEN', 'You do not have access to this', { required: keys }));
    next();
  };
  fn[ACCESS_CHECK] = keys;
  return fn;
};

/** An explicit decision that any signed-in user may call the route (e.g. the OEM switcher, own profile). */
export const anySignedIn: RequestHandler = Object.assign(((_req, _res, next) => next()) as RequestHandler, { [ACCESS_CHECK]: ['*'] });

export const can = (req: { permissions?: Set<string> }, key: PermissionKey) => !!req.permissions?.has(key);
