import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { env } from '../env.js';
import { prisma } from '../lib/db.js';
import { AuthError, DISABLED_ROLES, type AuthProvider, type AuthUser } from './types.js';

export const SESSION_TTL_SECONDS = 8 * 60 * 60;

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

export const testAuthProvider: AuthProvider = {
  mode: 'test',

  async login({ email, password }) {
    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !user.passwordHash || !ok) throw new AuthError('INVALID_CREDENTIALS');
    if (!user.active) throw new AuthError('USER_INACTIVE');
    if (DISABLED_ROLES.includes(user.role)) throw new AuthError('ROLE_NOT_ENABLED');

    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    const token = jwt.sign({ role: user.role }, env.JWT_SECRET, {
      subject: user.id,
      expiresIn: SESSION_TTL_SECONDS,
    });
    return { user: toAuthUser(user), token };
  },

  async verify(token) {
    let sub: string | undefined;
    try {
      sub = (jwt.verify(token, env.JWT_SECRET) as jwt.JwtPayload).sub;
    } catch {
      throw new AuthError('UNAUTHENTICATED');
    }
    if (!sub) throw new AuthError('UNAUTHENTICATED');
    const user = await this.getUser(sub);
    if (!user) throw new AuthError('UNAUTHENTICATED');
    return user;
  },

  async getUser(id) {
    const user = await prisma.user.findUnique({ where: { id } });
    return user && user.active && !DISABLED_ROLES.includes(user.role) ? toAuthUser(user) : null;
  },
};
