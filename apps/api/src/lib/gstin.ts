/**
 * GSTIN check digit (the 15th character), as GSTN computes it: each of the first 14 characters is a base-36
 * value (0-9, A-Z), multiplied by 1 or 2 alternately; the digits of each product in base 36 are added, and the
 * check digit is (36 − sum mod 36) mod 36. Zoho Books rejects a GSTIN whose check digit is wrong.
 */
const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function gstinCheckDigit(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = CHARS.indexOf(first14[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36]!;
}

/** Format (state code, PAN, entity, Z) and check digit. */
export function isValidGstin(gstin: string): boolean {
  const g = gstin.trim().toUpperCase();
  return PATTERN.test(g) && gstinCheckDigit(g.slice(0, 14)) === g[14];
}

/** Why a GSTIN is not valid, or null when it is. */
export function gstinProblem(gstin: string): string | null {
  const g = gstin.trim().toUpperCase();
  if (g.length !== 15 || !PATTERN.test(g)) return 'GSTIN must be a valid 15-character GSTIN';
  const expected = gstinCheckDigit(g.slice(0, 14));
  return expected === g[14] ? null : `GSTIN check digit is wrong: the last character should be ${expected}`;
}
