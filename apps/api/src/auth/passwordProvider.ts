import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { env } from '../env.js';
import { prisma } from '../lib/db.js';
import { AuthError, DISABLED_ROLES, type AuthProvider, type AuthUser } from './types.js';

export const SESSION_TTL_SECONDS = 8 * 60 * 60;
/** Five wrong passwords in a row lock the account for 15 minutes (Step 7a). */
export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;
export const BCRYPT_COST = 12;

// Used to keep timing similar when the email does not exist.
const DUMMY_HASH = bcrypt.hashSync('timing-equalizer', 10);

const toAuthUser = (u: { id: string; email: string; name: string; role: AuthUser['role']; orgType: AuthUser['orgType']; oemId: string | null; dealerId: string | null; permissionsVersion?: number }): AuthUser => ({
  id: u.id,
  email: u.email,
  name: u.name,
  role: u.role,
  orgType: u.orgType,
  oemId: u.oemId,
  dealerId: u.dealerId,
  permissionsVersion: u.permissionsVersion ?? 1,
});

/** Signs a session for the user's current session_version (sv). Disable and password reset bump it. */
export function signSession(user: { id: string; role: AuthUser['role']; sessionVersion: number }) {
  return jwt.sign({ role: user.role, sv: user.sessionVersion }, env.JWT_SECRET, { subject: user.id, expiresIn: SESSION_TTL_SECONDS });
}

/**
 * Email + password against users.password_hash (AUTH_MODE=password, and test mode in dev). Only ACTIVE users sign
 * in; INVITED users are told to use their invite link; API service users never sign in. Five failures lock the
 * account for 15 minutes.
 */
export const passwordAuthProvider: AuthProvider = {
  mode: env.AUTH_MODE,
  async login({ email, password }) {
    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    const now = new Date();
    if (user?.lockedUntil && user.lockedUntil > now) {
      await bcrypt.compare(password, DUMMY_HASH);
      throw new AuthError('ACCOUNT_LOCKED', user.lockedUntil);
    }
    const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || user.isService) throw new AuthError('INVALID_CREDENTIALS');
    if (user.status === 'INVITED' && !user.passwordHash) throw new AuthError('USER_INVITED');
    if (!user.passwordHash || !ok) {
      const failed = user.failedLoginCount + 1;
      if (failed >= MAX_FAILED_LOGINS) {
        const until = new Date(now.getTime() + LOCK_MINUTES * 60_000);
        await prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: until } });
        await prisma.auditLog.create({ data: { action: 'LOGIN_LOCKED', entityType: 'user', entityId: user.id, after: { lockedUntil: until.toISOString(), failedAttempts: failed } } });
        throw new AuthError('ACCOUNT_LOCKED', until);
      }
      await prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: failed } });
      throw new AuthError('INVALID_CREDENTIALS');
    }
    if (user.status === 'INVITED') throw new AuthError('USER_INVITED');
    if (user.status === 'DISABLED' || !user.active) throw new AuthError('USER_INACTIVE');
    if (DISABLED_ROLES.includes(user.role)) throw new AuthError('ROLE_NOT_ENABLED');
    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: now, failedLoginCount: 0, lockedUntil: null } });
    return { user: toAuthUser(user), token: signSession(user) };
  },
  async verify(token) {
    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(token, env.JWT_SECRET) as jwt.JwtPayload;
    } catch {
      throw new AuthError('UNAUTHENTICATED');
    }
    if (!payload.sub) throw new AuthError('UNAUTHENTICATED');
    const user = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || !isSignInAllowed(user)) throw new AuthError('UNAUTHENTICATED');
    // Sessions from before Step 7a carry no sv: they count as version 1, so the first disable or reset ends them.
    const sv = typeof payload.sv === 'number' ? payload.sv : 1;
    if (sv !== user.sessionVersion) throw new AuthError('UNAUTHENTICATED');
    return toAuthUser(user);
  },
  async getUser(id) {
    const user = await prisma.user.findUnique({ where: { id } });
    return user && isSignInAllowed(user) ? toAuthUser(user) : null;
  },
};

function isSignInAllowed(u: { status: string; active: boolean; role: AuthUser['role']; isService: boolean }) {
  return u.status === 'ACTIVE' && u.active && !u.isService && !DISABLED_ROLES.includes(u.role);
}
