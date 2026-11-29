import { env } from '../env.js';
import { testAuthProvider } from './testProvider.js';
import type { AuthProvider } from './types.js';

export * from './types.js';

/** Single place to pick the auth backend. Add the Firebase provider here later. */
export function getAuthProvider(): AuthProvider {
  switch (env.AUTH_MODE) {
    case 'test':
      return testAuthProvider;
  }
}

export const authProvider = getAuthProvider();
