import { env } from '../env.js';
import { passwordAuthProvider } from './passwordProvider.js';
import type { AuthProvider } from './types.js';

export * from './types.js';

/** Single place to pick the auth backend. Add the Firebase provider here later. */
export function getAuthProvider(): AuthProvider {
  switch (env.AUTH_MODE) {
    // Test mode signs in the same way; only the seed differs (TEST_USER_PASSWORD). Refused in production (env.ts).
    case 'password':
    case 'test':
      return passwordAuthProvider;
  }
}

export const authProvider = getAuthProvider();
