import { Router } from 'express';
import { requirePermission } from '../auth/middleware.js';
import { HttpError } from '../lib/errors.js';
import { env } from '../env.js';
import { none, validate } from '../lib/validate.js';
import { ZohoError, zoho } from '../services/zoho/index.js';

export const zohoAdminRouter = Router();

/**
 * Zoho connection check (Settings → System). Calls GET /organizations with the configured login.
 * Read-only: nothing is written, so nothing is audited. Never returns tokens or secrets.
 */
zohoAdminRouter.get('/health', requirePermission('settings.system'), validate({ query: none }), async (_req, res) => {
  const base = { mode: zoho().mode, dc: env.ZOHO_DC, checkedAt: new Date().toISOString() };
  try {
    const organization = await zoho().getOrganization();
    res.json({ ...base, connected: true, organization, error: null });
  } catch (e) {
    const error = e instanceof ZohoError ? { message: e.message, httpStatus: e.httpStatus, zohoCode: e.zohoCode, requestId: e.requestId } : { message: e instanceof Error ? e.message : 'Unknown error' };
    res.json({ ...base, connected: false, organization: null, error });
  }
});

/** Zoho call for a settings screen: a Zoho failure is a 502 with Zoho's message, not a crash. */
async function fromZoho<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw new HttpError(502, 'ZOHO_UNAVAILABLE', e instanceof Error ? e.message : 'Zoho is not available');
  }
}

/** Zoho items for the per-stage dropdowns (OEM settings → Pricing). Read-only. */
zohoAdminRouter.get('/items', requirePermission('settings.pricing'), validate({ query: none }), async (_req, res) => {
  const items = await fromZoho(() => zoho().listItems());
  res.json({ mode: zoho().mode, items: items.filter((i) => i.status === 'active') });
});

/** Zoho bank, cash and clearing accounts for the deposit account (Accounting rules). Read-only. */
zohoAdminRouter.get('/accounts', requirePermission('settings.company'), validate({ query: none }), async (_req, res) => {
  res.json({ mode: zoho().mode, accounts: (await fromZoho(() => zoho().listBankAccounts())).filter((a) => a.active) });
});

/** Zoho GST taxes and tax groups for the mapping (Company & GST → Accounting rules). Read-only. */
zohoAdminRouter.get('/taxes', requirePermission('settings.company'), validate({ query: none }), async (_req, res) => {
  res.json({ mode: zoho().mode, taxes: await fromZoho(() => zoho().listTaxes()) });
});
