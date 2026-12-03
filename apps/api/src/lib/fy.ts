const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/** Indian financial year (April to March) for a moment, in IST. 15 Nov 2026 -> "26-27"; 31 Mar 2027 -> "26-27"; 1 Apr 2027 -> "27-28". */
export function financialYear(at: Date): string {
  const ist = new Date(at.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? y : y - 1;
  const yy = (n: number) => String(n % 100).padStart(2, '0');
  return `${yy(start)}-${yy(start + 1)}`;
}

/** The IST calendar date of a moment, as a Date at UTC midnight (for DATE columns). */
export function istDate(at: Date): Date {
  const ist = new Date(at.getTime() + IST_OFFSET_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));
}
