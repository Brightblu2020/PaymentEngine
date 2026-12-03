import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { getSettlementRules, type SettlementRules } from './settlementRules.js';

const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

/** YYYY-MM-DD of a UTC-midnight date. */
const iso = (d: Date) => d.toISOString().slice(0, 10);
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * Expected settlement date (T+2 working days, Step 6e), as a UTC-midnight date for a DATE column:
 * - Day 0 = the payment's IST date; a payment after the Day-0 cut-off counts as the next day.
 * - Day 1 is skipped, money is in the bank on Day 2.
 * - With "Sunday is a skip day" on, Sundays are not counted at all (neither Day 1 nor Day 2).
 * - A bank holiday on Day 2 moves the credit to the next banking day (not a Sunday when on, not a holiday).
 * Pure: the caller passes the rules and the holiday dates (YYYY-MM-DD).
 */
export function expectedSettlementDate(capturedAt: Date, rules: SettlementRules, holidays: Set<string>): Date {
  const ist = new Date(capturedAt.getTime() + IST_MS);
  let day0 = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));
  if (ist.getUTCHours() * 60 + ist.getUTCMinutes() > minutes(rules.day0CutoffTime)) day0 = new Date(day0.getTime() + DAY_MS);
  const skipSunday = (d: Date) => rules.sundayIsSkipDay && d.getUTCDay() === 0;
  const next = (d: Date) => {
    let x = new Date(d.getTime() + DAY_MS);
    while (skipSunday(x)) x = new Date(x.getTime() + DAY_MS);
    return x;
  };
  const day1 = next(day0);
  let day2 = next(day1);
  while (holidays.has(iso(day2)) || skipSunday(day2)) day2 = new Date(day2.getTime() + DAY_MS);
  return day2;
}

/** The same, loading the settlement rules and the bank holidays of the next weeks. */
export async function expectedSettlementDateFor(capturedAt: Date, db: Pick<Prisma.TransactionClient, 'bankHoliday'> = prisma, rules?: SettlementRules): Promise<Date> {
  const r = rules ?? (await getSettlementRules());
  const from = new Date(capturedAt.getTime() - DAY_MS);
  const rows = await db.bankHoliday.findMany({ where: { date: { gte: from, lte: new Date(capturedAt.getTime() + 45 * DAY_MS) } }, select: { date: true } });
  return expectedSettlementDate(capturedAt, r, new Set(rows.map((h) => iso(h.date))));
}
