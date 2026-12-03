/**
 * Test GSTINs with a correct check digit (for the Zoho test org and test dealers). Prints only; writes nothing.
 *
 *   npm run zoho:gstin -w apps/api -- --state 27            a random test GSTIN for Maharashtra
 *   npm run zoho:gstin -w apps/api -- --state 29 --count 3  three for Karnataka
 *   npm run zoho:gstin -w apps/api -- --pan AABCB1234F --state 27   for a given PAN
 *   npm run zoho:gstin -w apps/api -- --check 27AABCP1234F1ZU       is this GSTIN valid?
 *
 * The PAN is made up (company type "C"), so the GSTIN is not registered anywhere: use it only for testing, and
 * keep e-invoicing (IRN) and e-way bills off in the test org.
 */
import { gstinCheckDigit, gstinProblem } from '../src/lib/gstin.js';
import { GST_STATE_CODES } from '../src/services/gstStates.js';

const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const check = arg('check');
if (check) {
  const g = check.trim().toUpperCase();
  const problem = gstinProblem(g);
  const state = GST_STATE_CODES[g.slice(0, 2)];
  console.log(problem ? `Not valid: ${problem}` : `Valid GSTIN • state ${g.slice(0, 2)} ${state ?? '(unknown state code)'} • PAN ${g.slice(2, 12)}`);
  process.exit(problem || !state ? 1 : 0);
}

const state = (arg('state') ?? '27').padStart(2, '0');
if (!GST_STATE_CODES[state]) {
  console.error(`Unknown GST state code ${state}. Maharashtra is 27, Karnataka 29, Delhi 07, Tamil Nadu 33.`);
  process.exit(2);
}
const count = Math.min(20, Math.max(1, Number(arg('count') ?? 1)));
const L = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const pick = (s: string) => s[Math.floor(Math.random() * s.length)]!;
const randomPan = () => `${pick(L)}${pick(L)}${pick(L)}C${pick(L)}${String(Math.floor(Math.random() * 10_000)).padStart(4, '0')}${pick(L)}`;

const pan = arg('pan')?.toUpperCase();
if (pan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) {
  console.error('PAN must be 5 letters, 4 digits, 1 letter (e.g. AABCB1234F).');
  process.exit(2);
}
console.log(`Test GSTIN(s) for ${GST_STATE_CODES[state]} (${state}); not registered, for testing only:`);
for (let i = 0; i < (pan ? 1 : count); i++) {
  const first14 = `${state}${pan ?? randomPan()}1Z`;
  console.log(`  ${first14}${gstinCheckDigit(first14)}`);
}
