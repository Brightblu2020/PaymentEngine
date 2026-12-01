import type { Role } from '@prisma/client';
import type { RequestHandler } from 'express';
import { scopeStore } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { getOemScope } from '../services/oemScope.js';
import { authProvider, AuthError, type AuthUser } from './index.js';

export const SESSION_COOKIE = 'bb_session';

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
  // OEM users are read-only everywhere (only sign-out writes).
  if (req.user.orgType !== 'BRIGHTBLU' && !['GET', 'HEAD'].includes(req.method) && !req.originalUrl.startsWith('/api/v1/auth/logout')) {
    return next(new HttpError(403, 'READ_ONLY', 'Your account can view data only'));
  }
  try {
    // Every query in this request is limited to the OEMs this user may access (lib/db.ts).
    const { allowed } = await getOemScope(req);
    scopeStore.run({ oemIds: allowed }, next);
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
