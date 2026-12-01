import type { Role } from '@prisma/client';
import type { RequestHandler } from 'express';
import { scopeStore } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { getOemScope } from '../services/oemScope.js';
import { authProvider, AuthError, type AuthUser } from './index.js';

export const SESSION_COOKIE = 'bb_session';

/** The only API paths a dealer user may call. Everything else is staff or OEM API. */
export const DEALER_PATHS = ['/api/v1/auth', '/api/v1/me', '/api/v1/oems', '/api/v1/dealer'];
/** The only writes a dealer user may make: its bulk payments. */
export const DEALER_WRITE_PATHS = ['/api/v1/dealer/payment-batches'];

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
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
  if (req.user.orgType !== 'BRIGHTBLU' && !['GET', 'HEAD'].includes(req.method) && !url.startsWith('/api/v1/auth/logout') && !dealerWrite) {
    return next(new HttpError(403, 'READ_ONLY', 'Your account can view data only'));
  }
  try {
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
