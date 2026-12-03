import { isValidGstin } from '../lib/gstin.js';
import type { Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { GST_STATE_CODES, GSTIN_PATTERN, resolveState } from './gstStates.js';

type Db = PrismaClient | Prisma.TransactionClient;

export type Company = {
  legalName: string;
  tradeName: string;
  gstin: string;
  pan: string;
  address: string;
  city: string;
  pincode: string;
  stateCode: string;
  stateName: string;
  email: string;
  phone: string;
};

export type GstRules = {
  sac: { SURVEY: string; INSTALLATION_KIT: string };
  lineDescription: { SURVEY: string; INSTALLATION_KIT: string };
  einvoicingApplicable: boolean;
  /** Fixed for now. */
  reverseCharge: false;
};

const EMPTY_COMPANY: Company = { legalName: '', tradeName: '', gstin: '', pan: '', address: '', city: '', pincode: '', stateCode: '27', stateName: 'Maharashtra', email: '', phone: '' };

/** PAN = GSTIN characters 3-12; state = first 2 digits. Null when the GSTIN is not valid. */
export function deriveFromGstin(gstin: string): { pan: string; stateCode: string; stateName: string } | null {
  const g = gstin.trim().toUpperCase();
  if (!GSTIN_PATTERN.test(g) || !isValidGstin(g)) return null;
  const stateCode = g.slice(0, 2);
  const stateName = GST_STATE_CODES[stateCode];
  if (!stateName) return null;
  return { pan: g.slice(2, 12), stateCode, stateName };
}

export async function getCompany(db: Db = prisma): Promise<Company> {
  const row = await db.setting.findUnique({ where: { key: 'company' } });
  return { ...EMPTY_COMPANY, ...((row?.value ?? {}) as Partial<Company>) };
}

export async function getGstRules(db: Db = prisma): Promise<GstRules> {
  const rows = await db.setting.findMany({ where: { key: { in: ['gst_sac', 'gst_line_description', 'einvoicing_applicable'] } } });
  const v = (k: string) => rows.find((r) => r.key === k)?.value;
  const sac = (v('gst_sac') ?? {}) as Partial<GstRules['sac']>;
  const desc = (v('gst_line_description') ?? {}) as Partial<GstRules['lineDescription']>;
  return {
    sac: { SURVEY: sac.SURVEY ?? '', INSTALLATION_KIT: sac.INSTALLATION_KIT ?? '' },
    lineDescription: { SURVEY: desc.SURVEY || 'Home EV charger site survey', INSTALLATION_KIT: desc.INSTALLATION_KIT || 'EV charger installation kit' },
    einvoicingApplicable: v('einvoicing_applicable') === true,
    reverseCharge: false,
  };
}

/** Company's GST state code: from its GSTIN when set, else the stored state code (seeded as 27). */
export async function companyStateCode(db: Db = prisma): Promise<string> {
  const c = await getCompany(db);
  return deriveFromGstin(c.gstin)?.stateCode ?? c.stateCode;
}

/** Place of supply = dealer's state, taken from the first 2 digits of the dealer's GSTIN (state field as fallback). */
export function dealerStateCode(dealer: { gstin: string | null; state: string | null }): string | null {
  const g = dealer.gstin?.trim() ?? '';
  if (/^\d{2}/.test(g) && GST_STATE_CODES[g.slice(0, 2)]) return g.slice(0, 2);
  return dealer.state ? (resolveState(dealer.state)?.code ?? null) : null;
}

/** Same state -> CGST + SGST (half each, the odd paisa to SGST); otherwise IGST. */
export function splitGst(gstPaise: number, dealerCode: string | null, companyCode: string) {
  if (!dealerCode || dealerCode !== companyCode) return { cgstPaise: 0, sgstPaise: 0, igstPaise: gstPaise };
  const cgstPaise = Math.floor(gstPaise / 2);
  return { cgstPaise, sgstPaise: gstPaise - cgstPaise, igstPaise: 0 };
}
