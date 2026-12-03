import type { StageType } from '@prisma/client';
import { getSettings } from './settingsStore.js';

/**
 * Accounting rules (Settings → Company & GST → Accounting rules, Step 6a). Open accounts-team questions
 * are settings with safe defaults (docs/prompts/00-accounting-plan.md). Stored under one settings key,
 * so every change is versioned in settings_history and audited.
 */
export type AccountingRules = {
  /** Days a Zoho quote stays valid; null = no expiry date on the quote. */
  quoteValidityDays: number | null;
  /** Tax invoice date: the payment date in IST (the only rule so far). */
  invoiceDateRule: 'PAYMENT_DATE_IST';
  /** Post Razorpay fees + GST on fees to Zoho per settlement (Step 6e). Off = report only. */
  postRazorpayFeesToZoho: boolean;
  /** Create a Zoho sales return on refund, per OEM and stage. Missing = ON (as decided). */
  salesReturnOnRefund: Record<string, Partial<Record<StageType, boolean>>>;
  /** Zoho tax IDs: CGST+SGST group (dealer in our state) and IGST (other states). */
  zohoTaxIntraId: string | null;
  zohoTaxInterId: string | null;
  /** Zoho deposit account for Razorpay payments (customer payments, credit note refunds); null = Zoho's default. */
  zohoDepositAccountId: string | null;
  /** Zoho accounts for the Razorpay fee expense and where it was paid from (needed when fees are posted, Step 6e). */
  zohoFeeExpenseAccountId: string | null;
  zohoFeePaidThroughAccountId: string | null;
};

export const ACCOUNTING_RULES_KEY = 'accounting_rules';
export const DEFAULT_ACCOUNTING_RULES: AccountingRules = {
  quoteValidityDays: null,
  invoiceDateRule: 'PAYMENT_DATE_IST',
  postRazorpayFeesToZoho: false,
  salesReturnOnRefund: {},
  zohoTaxIntraId: null,
  zohoTaxInterId: null,
  zohoDepositAccountId: null,
  zohoFeeExpenseAccountId: null,
  zohoFeePaidThroughAccountId: null,
};

export async function getAccountingRules(): Promise<AccountingRules> {
  const v = (await getSettings([ACCOUNTING_RULES_KEY]))[ACCOUNTING_RULES_KEY] as Partial<AccountingRules> | null;
  return { ...DEFAULT_ACCOUNTING_RULES, ...(v ?? {}) };
}

/** Sales return on refund for one OEM + stage; ON unless an Admin turned it off. */
export const salesReturnOnRefund = (rules: AccountingRules, oemId: string, stage: StageType) => rules.salesReturnOnRefund[oemId]?.[stage] ?? true;
