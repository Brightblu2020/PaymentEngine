import { z } from 'zod';
import type { UserStatus } from '@prisma/client';
import { inviteState } from './accounts.js';


export const userView = (u: {
  id: string; publicId: string; email: string; name: string; role: string; orgType: string; oemId: string | null; dealerId?: string | null; active: boolean; lastLoginAt: Date | null; createdAt: Date;
  status?: UserStatus; phone?: string | null; designation?: string | null; invitedAt?: Date | null; passwordSetAt?: Date | null;
  authTokens?: { expiresAt: Date; usedAt: Date | null; revokedAt: Date | null }[];
}) => ({
  id: u.id,
  publicId: u.publicId,
  email: u.email,
  name: u.name,
  role: u.role,
  orgType: u.orgType,
  oemId: u.oemId,
  dealerId: u.dealerId ?? null,
  active: u.active,
  // Step 7a: account state, contact details and the invite chip (Invited / Invite expired / Active / Disabled).
  status: u.status ?? (u.active ? 'ACTIVE' : 'DISABLED'),
  inviteState: u.status ? inviteState({ status: u.status }, u.authTokens?.[0]) : u.active ? 'ACTIVE' : 'DISABLED',
  phone: u.phone ?? null,
  designation: u.designation ?? null,
  invitedAt: u.invitedAt ?? null,
  passwordSetAt: u.passwordSetAt ?? null,
  lastLoginAt: u.lastLoginAt,
  createdAt: u.createdAt,
});

/** 10-digit Indian mobile; "+91 98450 12345" and "098450 12345" are accepted and stored as the 10 digits. */
export const IndianMobile = z
  .string()
  .trim()
  .transform((v) => {
    const d = v.replace(/\D/g, '');
    if (d.length === 12 && d.startsWith('91')) return d.slice(2);
    if (d.length === 11 && d.startsWith('0')) return d.slice(1);
    return d;
  })
  .refine((d) => /^[6-9]\d{9}$/.test(d), 'Enter a valid 10-digit Indian mobile number');

/** Required for every new user (Step 7a). There is no password: the user sets it from the invite email. */
export const AccountFields = {
  name: z.string().trim().min(1, 'Required').max(120),
  email: z.string().trim().toLowerCase().email('Enter a valid email').max(200),
  phone: IndianMobile,
  designation: z.string().trim().min(1, 'Required').max(80),
};
