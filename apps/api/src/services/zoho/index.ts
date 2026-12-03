import { env } from '../../env.js';
import { MockZohoClient } from './mock.js';
import { RealZohoClient } from './real.js';
import type { ZohoClient } from './types.js';

export * from './types.js';
export { MockZohoClient } from './mock.js';
export { RealZohoClient } from './real.js';

/**
 * Zoho Books adapter (Step 6a). ZOHO_MODE=mock keeps everything in memory; test and live use the real
 * API (India data center by default) with the org in ZOHO_ORG_ID.
 */
let client: ZohoClient =
  env.ZOHO_MODE === 'mock'
    ? new MockZohoClient()
    : new RealZohoClient({ mode: env.ZOHO_MODE, dc: env.ZOHO_DC, clientId: env.ZOHO_CLIENT_ID, clientSecret: env.ZOHO_CLIENT_SECRET, refreshToken: env.ZOHO_REFRESH_TOKEN, orgId: env.ZOHO_ORG_ID });

export const zoho = () => client;
export const setZohoClient = (c: ZohoClient) => {
  client = c;
};
