import bcrypt from 'bcryptjs';
import { HttpError } from '../lib/errors.js';

/**
 * Test-mode "invite": the new user signs in with TEST_USER_PASSWORD (same as the seeded users).
 * Firebase Auth (Step 6) will replace this with a real invite behind the same AuthProvider.
 */
export async function testPasswordHash() {
  const password = process.env.TEST_USER_PASSWORD;
  if (!password || password.length < 8) throw new HttpError(500, 'TEST_PASSWORD_MISSING', 'TEST_USER_PASSWORD is not set on the server');
  return bcrypt.hash(password, 10);
}

export const userView = (u: { id: string; publicId: string; email: string; name: string; role: string; orgType: string; oemId: string | null; dealerId?: string | null; active: boolean; lastLoginAt: Date | null; createdAt: Date }) => ({
  id: u.id,
  publicId: u.publicId,
  email: u.email,
  name: u.name,
  role: u.role,
  orgType: u.orgType,
  oemId: u.oemId,
  dealerId: u.dealerId ?? null,
  active: u.active,
  lastLoginAt: u.lastLoginAt,
  createdAt: u.createdAt,
});
