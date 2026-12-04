/**
 * Step 7b: warranty rules in one place. Dates are calendar days (Prisma DATE columns, UTC midnight); "today" is the
 * Asia/Kolkata day. Status and days left are worked out on read and never stored.
 */
import { getSettings } from './settingsStore.js';

export type WarrantyStatus = 'NOT_STARTED' | 'ACTIVE' | 'EXPIRING_SOON' | 'EXPIRED';
export const WARRANTY_STATUSES: WarrantyStatus[] = ['ACTIVE', 'EXPIRING_SOON', 'EXPIRED', 'NOT_STARTED'];
export const EXPIRING_SOON_KEY = 'warranty_expiring_soon_days';
export const DEFAULT_EXPIRING_SOON_DAYS = 30;

const DAY = 86_400_000;
const IST_OFFSET = 5.5 * 3_600_000;

/** A calendar day as UTC midnight (how Prisma reads and writes DATE columns). */
export const dayOf = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
/** `2027-01-01` -> UTC midnight of that day. Throws on a malformed or impossible date. */
export function parseDay(iso: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  const d = m ? dayOf(+m[1]!, +m[2]!, +m[3]!) : new Date(NaN);
  if (!m || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) throw new Error(`Invalid date: ${iso}`);
  return d;
}
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
/** True for a real calendar day in YYYY-MM-DD (2026-02-30 is not). */
export function isValidDay(iso: string): boolean {
  try {
    parseDay(iso);
    return true;
  } catch {
    return false;
  }
}
/** The Asia/Kolkata calendar day of an instant (default: now). */
export function istDay(at: Date = new Date()): Date {
  const x = new Date(at.getTime() + IST_OFFSET);
  return dayOf(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate());
}
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY);
const diffDays = (a: Date, b: Date) => Math.round((a.getTime() - b.getTime()) / DAY);

/**
 * Last day of the warranty, inclusive: start + days - 1. Days are counted, not years, so a leap day uses one:
 * 1095 days from 01 Jan 2027 -> 30 Dec 2029 (2028 has 366 days); 1095 days from 01 Jan 2025 -> 31 Dec 2027;
 * 365 days from 01 Mar 2027 -> 28 Feb 2028.
 */
export function warrantyEndDate(start: Date, periodDays: number): Date {
  if (!Number.isInteger(periodDays) || periodDays < 1) throw new Error(`Warranty period must be a whole number of days >= 1 (got ${periodDays})`);
  return addDays(istDayOfDate(start), periodDays - 1);
}
/** A DATE value as a day (drops any time part). */
const istDayOfDate = (d: Date) => dayOf(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());

export type WarrantyState = {
  status: WarrantyStatus;
  /** Days left including today (0 once expired); null when not started. */
  daysLeft: number | null;
  /** Days since the last warranty day; set only when EXPIRED ("Expired N days ago"). */
  expiredDaysAgo: number | null;
  /** Share of the warranty used, 0..1 (for the progress bar); null when not started. */
  used: number | null;
};

/**
 * Status on `today` (an IST day, see istDay()). ACTIVE while today <= end; EXPIRING_SOON when the days left
 * (today and the end day both counted) are <= `soonDays`; EXPIRED from the day after the end.
 */
export function warrantyState(w: { startDate: Date; endDate: Date; warrantyPeriodDays: number } | null, today: Date, soonDays: number): WarrantyState {
  if (!w) return { status: 'NOT_STARTED', daysLeft: null, expiredDaysAgo: null, used: null };
  const end = istDayOfDate(w.endDate);
  const start = istDayOfDate(w.startDate);
  if (today > end) return { status: 'EXPIRED', daysLeft: 0, expiredDaysAgo: diffDays(today, end), used: 1 };
  const daysLeft = diffDays(end, today) + 1;
  const elapsed = Math.max(0, diffDays(today, start));
  const used = Math.min(1, Math.max(0, elapsed / w.warrantyPeriodDays));
  return { status: daysLeft <= soonDays ? 'EXPIRING_SOON' : 'ACTIVE', daysLeft: Math.min(daysLeft, w.warrantyPeriodDays), expiredDaysAgo: null, used };
}

/** Admin setting (Settings → Warranty), 1..365 days, default 30. */
export async function getExpiringSoonDays(): Promise<number> {
  const { [EXPIRING_SOON_KEY]: v } = await getSettings([EXPIRING_SOON_KEY]);
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 365 ? v : DEFAULT_EXPIRING_SOON_DAYS;
}
