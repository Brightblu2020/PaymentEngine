import type { OrgType, Role } from '@prisma/client';

export type AuthUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  orgType: OrgType;
  /** The OEM an OEM (or dealer) user belongs to; null for BrightBlu users. */
  oemId: string | null;
  /** The dealer a dealer user belongs to (Step 5i); null for everyone else. */
  dealerId: string | null;
  /** Bumped when this user's permissions change; the effective-permission cache key (Step 5i). */
  permissionsVersion: number;
};

/** Roles that exist in the schema but cannot log in yet (OEM_ADMIN is on hold). */
export const DISABLED_ROLES: Role[] = ['OEM_ADMIN'];

export class AuthError extends Error {
  constructor(
    public code: 'INVALID_CREDENTIALS' | 'USER_INACTIVE' | 'UNAUTHENTICATED' | 'ROLE_NOT_ENABLED' | 'USER_INVITED' | 'ACCOUNT_LOCKED',
    /** ACCOUNT_LOCKED: when the lock ends. */
    public until?: Date,
  ) {
    super(code);
  }
}

/**
 * Swappable auth backend. The test provider checks email + bcrypt password in Postgres.
 * A Firebase provider will implement the same interface later (login = exchange a Firebase
 * ID token for a session), so routes, middleware and UI do not change.
 */
export interface AuthProvider {
  readonly mode: string;
  /** Checks credentials and returns the user plus a session token for the cookie. */
  login(input: { email: string; password: string }): Promise<{ user: AuthUser; token: string }>;
  /** Validates a session token and returns the current (active) user. Throws AuthError. */
  verify(token: string): Promise<AuthUser>;
  /** Loads a user by id, or null if missing or inactive. */
  getUser(id: string): Promise<AuthUser | null>;
}
