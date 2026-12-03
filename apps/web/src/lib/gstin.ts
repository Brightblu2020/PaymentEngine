/** GSTIN check digit, same as the API (apps/api/src/lib/gstin.ts): base 36, factors 1 and 2 alternately. */
const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export function gstinCheckDigit(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = CHARS.indexOf(first14[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36]!;
}

export const gstinCheckOk = (g: string) => g.length === 15 && gstinCheckDigit(g.slice(0, 14)) === g[14];
