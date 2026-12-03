import { getSettings } from './settingsStore.js';

/**
 * Razorpay settlement rules (Settings → Company & GST → Settlements, Step 6e). T+2 working days:
 * Day 0 = the payment's IST date (after the cut-off it counts as the next day), Day 1 is skipped, money is in
 * our bank on Day 2 before the credit time. Sundays (when the setting is on) and bank holidays are not counted.
 */
export type SettlementRules = {
  /** HH:mm IST; a payment after it counts as the next day. */
  day0CutoffTime: string;
  sundayIsSkipDay: boolean;
  /** HH:mm IST by which the money is in our bank; the late check runs 15 min after it. */
  settlementCreditTime: string;
};
export const SETTLEMENT_RULES_KEY = 'settlement_rules';
export const DEFAULT_SETTLEMENT_RULES: SettlementRules = { day0CutoffTime: '23:59', sundayIsSkipDay: true, settlementCreditTime: '21:00' };

export async function getSettlementRules(): Promise<SettlementRules> {
  const v = (await getSettings([SETTLEMENT_RULES_KEY]))[SETTLEMENT_RULES_KEY] as Partial<SettlementRules> | null;
  return { ...DEFAULT_SETTLEMENT_RULES, ...(v ?? {}) };
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DMY = /^(\d{2})[-/](\d{2})[-/](\d{4})$/;

/** Parses a holiday CSV ("date,name"; date as YYYY-MM-DD or DD-MM-YYYY; an optional header row). */
export function parseHolidayCsv(text: string): { rows: { date: string; name: string }[]; errors: { line: number; text: string; error: string }[] } {
  const rows: { date: string; name: string }[] = [];
  const errors: { line: number; text: string; error: string }[] = [];
  text
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .forEach((raw, i) => {
      const line = raw.trim();
      if (!line) return;
      const [first = '', ...rest] = line.split(',');
      const d = first.trim();
      const name = rest.join(',').trim().replace(/^"|"$/g, '');
      if (i === 0 && /date/i.test(d)) return; // header row
      const iso = ISO.test(d) ? d : DMY.test(d) ? d.replace(DMY, '$3-$2-$1') : null;
      const valid = !!iso && !Number.isNaN(Date.parse(`${iso}T00:00:00Z`)) && new Date(`${iso}T00:00:00Z`).toISOString().startsWith(iso);
      if (!valid) errors.push({ line: i + 1, text: line, error: 'Date must be YYYY-MM-DD or DD-MM-YYYY' });
      else if (!name || name.length > 120) errors.push({ line: i + 1, text: line, error: 'Name is required (up to 120 characters)' });
      else rows.push({ date: iso!, name });
    });
  return { rows, errors };
}
