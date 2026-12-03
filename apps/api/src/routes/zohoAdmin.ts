import { Router } from 'express';
import { env } from '../env.js';
import { none, validate } from '../lib/validate.js';
import { ZohoError, zoho } from '../services/zoho/index.js';

export const zohoAdminRouter = Router();

/**
 * Zoho connection check (Settings → System). Calls GET /organizations with the configured login.
 * Read-only: nothing is written, so nothing is audited. Never returns tokens or secrets.
 */
zohoAdminRouter.get('/health', validate({ query: none }), async (_req, res) => {
  const base = { mode: zoho().mode, dc: env.ZOHO_DC, checkedAt: new Date().toISOString() };
  try {
    const organization = await zoho().getOrganization();
    res.json({ ...base, connected: true, organization, error: null });
  } catch (e) {
    const error = e instanceof ZohoError ? { message: e.message, httpStatus: e.httpStatus, zohoCode: e.zohoCode, requestId: e.requestId } : { message: e instanceof Error ? e.message : 'Unknown error' };
    res.json({ ...base, connected: false, organization: null, error });
  }
});
