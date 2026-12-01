import type { Prisma } from '@prisma/client';
import { DEFAULT_INVOICE_FORMAT, getSettings } from './settingsStore.js';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
export const MAX_INVOICE_NUMBER_LENGTH = 16;

/** Indian financial year (April to March) for a moment, in IST. 15 Nov 2026 -> "26-27"; 31 Mar 2027 -> "26-27"; 1 Apr 2027 -> "27-28". */
export function financialYear(at: Date): string {
  const ist = new Date(at.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? y : y - 1;
  const yy = (n: number) => String(n % 100).padStart(2, '0');
  return `${yy(start)}-${yy(start + 1)}`;
}

type Parts = { brand: string; client: string; fy: string; seq: number };
const TOKEN = /\{(BRAND|CLIENT|FY|SEQ:(\d))\}/g;

/** Renders a format like {BRAND}/{CLIENT}/{FY}/{SEQ:4}. */
export function renderInvoiceNumber(format: string, p: Parts): string {
  return format.replace(TOKEN, (_m, tok: string, digits?: string) => {
    if (tok === 'BRAND') return p.brand;
    if (tok === 'CLIENT') return p.client;
    if (tok === 'FY') return p.fy;
    return String(p.seq).padStart(Number(digits), '0');
  });
}

export const formatInvoiceNumber = (fy: string, seq: number) => renderInvoiceNumber(DEFAULT_INVOICE_FORMAT, { brand: 'BB', client: 'HD', fy, seq });

/**
 * Rules: only {BRAND} {CLIENT} {FY} {SEQ:n} and fixed text (letters, digits, / - _); exactly one
 * {SEQ:n} (n = 1-8); {FY} required so numbers never repeat across years (the sequence restarts each
 * April); the longest possible number (max sequence) must be <= 16 characters.
 */
export function validateInvoiceFormat(format: string, brand: string, client: string) {
  const errors: string[] = [];
  const seqTokens = [...format.matchAll(/\{SEQ:(\d)\}/g)];
  if (seqTokens.length !== 1) errors.push('The format must contain exactly one {SEQ:n} token');
  const digits = Number(seqTokens[0]?.[1] ?? 0);
  if (seqTokens.length === 1 && (digits < 1 || digits > 8)) errors.push('{SEQ:n} needs n between 1 and 8');
  if (!format.includes('{FY}')) errors.push('The format must contain {FY}');
  const leftover = format.replace(TOKEN, '');
  if (/[{}]/.test(leftover)) errors.push('Unknown token. Use {BRAND}, {CLIENT}, {FY} or {SEQ:n}');
  else if (!/^[A-Za-z0-9/_-]*$/.test(leftover)) errors.push('Fixed text may only use letters, digits, / - _');
  if (!/^[A-Za-z0-9]{1,6}$/.test(brand)) errors.push('Brand must be 1-6 letters or digits');
  if (!/^[A-Za-z0-9]{1,6}$/.test(client)) errors.push('Client must be 1-6 letters or digits');
  const example = renderInvoiceNumber(format, { brand, client, fy: '26-27', seq: 1 });
  const longest = renderInvoiceNumber(format, { brand, client, fy: '26-27', seq: digits ? 10 ** digits - 1 : 0 });
  if (longest.length > MAX_INVOICE_NUMBER_LENGTH) errors.push(`Too long: ${longest.length} characters at the highest number (max ${MAX_INVOICE_NUMBER_LENGTH})`);
  return { ok: errors.length === 0, errors, example, maxLength: longest.length, seqDigits: digits };
}

/** Shape of every number a pattern can produce: one entry per character, a fixed char or "any digit". */
function shape(pattern: string, brand: string, client: string, fy: string): (string | null)[] {
  const out: (string | null)[] = [];
  let last = 0;
  for (const m of pattern.matchAll(TOKEN)) {
    out.push(...pattern.slice(last, m.index).split(''));
    const tok = m[1]!;
    if (tok === 'BRAND') out.push(...brand.split(''));
    else if (tok === 'CLIENT') out.push(...client.split(''));
    else if (tok === 'FY') out.push(...fy.split(''));
    else out.push(...Array.from({ length: Number(m[2]) }, () => null));
    last = (m.index ?? 0) + m[0].length;
  }
  out.push(...pattern.slice(last).split(''));
  return out;
}

/**
 * True when two OEM patterns could ever render the same number. Both use the same FY at any moment and
 * {SEQ:n} always renders exactly n digits, so the numbers collide only if they have the same length and
 * every position matches (same fixed character, or a digit against a sequence digit).
 */
export function patternsCollide(a: { pattern: string; client: string }, b: { pattern: string; client: string }, brand: string) {
  const fy = '26-27';
  const x = shape(a.pattern, brand, a.client, fy);
  const y = shape(b.pattern, brand, b.client, fy);
  if (x.length !== y.length) return false;
  return x.every((c, i) => {
    const d = y[i];
    if (c === null && d === null) return true;
    if (c === null) return /\d/.test(d!);
    if (d === null) return /\d/.test(c);
    return c.toUpperCase() === d.toUpperCase();
  });
}

/**
 * Rules for an OEM's pattern (OEM settings -> Invoice numbering): the format rules above, plus it must carry
 * {CLIENT} or its own fixed text, and it must never be able to produce another OEM's number (all invoices go
 * out under BrightBlu's one GSTIN).
 */
export function validateOemPattern(pattern: string, brand: string, client: string, others: { name: string; pattern: string; client: string }[]) {
  const check = validateInvoiceFormat(pattern, brand, client);
  const errors = [...check.errors];
  const fixed = pattern.replace(TOKEN, '');
  if (!pattern.includes('{CLIENT}') && !/[A-Za-z0-9]/.test(fixed)) errors.push('Add {CLIENT} or fixed text that is unique to this OEM');
  const clashes = others.filter((o) => patternsCollide({ pattern, client }, o, brand)).map((o) => o.name);
  if (clashes.length) errors.push(`Could produce the same invoice numbers as ${clashes.join(', ')}`);
  return { ...check, ok: errors.length === 0, errors, clashes };
}

/** Patterns of the other OEMs, for the collision check. */
export async function otherOemPatterns(db: Prisma.TransactionClient, oemId: string) {
  const rows = await db.oemInvoiceSettings.findMany({ where: { oemId: { not: oemId } }, include: { oem: { select: { name: true, invoiceClientCode: true } } } });
  return rows.map((r) => ({ name: r.oem.name, pattern: r.pattern, client: r.oem.invoiceClientCode }));
}

/** {BRAND} is global (BrightBlu's prefix, "BB"). */
export async function invoiceBrand(db?: Prisma.TransactionClient) {
  return String((await getSettings(['invoice_brand'], db)).invoice_brand || 'BB');
}

/**
 * Next number in the OEM's series, using the OEM's pattern (oem_invoice_settings). {CLIENT} is the OEM's
 * invoice_client_code. The counter is per (oem_id, fy) and never resets when the pattern changes; it is
 * locked with SELECT ... FOR UPDATE until the caller's transaction commits, so the series has no gaps.
 * formatVersion (the pattern's version) is stored on the invoice; old invoices are never renumbered.
 */
export async function nextInvoiceNumber(tx: Prisma.TransactionClient, at: Date, oemId: string) {
  const fy = financialYear(at);
  const [brand, oem, cfg] = await Promise.all([
    invoiceBrand(tx),
    tx.oem.findUniqueOrThrow({ where: { id: oemId }, select: { invoiceClientCode: true } }),
    tx.oemInvoiceSettings.findUnique({ where: { oemId } }),
  ]);
  if (!cfg) throw new Error(`OEM ${oemId} has no invoice numbering set (OEM settings -> Invoice numbering)`);
  const format = cfg.pattern;
  const client = oem.invoiceClientCode;
  const check = validateInvoiceFormat(format, brand, client);
  if (!check.ok) throw new Error(`Invoice number format is invalid: ${check.errors.join('; ')}`);

  await tx.$executeRaw`INSERT INTO invoice_counters (oem_id, fy, last_seq) VALUES (${oemId}::uuid, ${fy}, 0) ON CONFLICT (oem_id, fy) DO NOTHING`;
  const [row] = await tx.$queryRaw<{ last_seq: number }[]>`SELECT last_seq FROM invoice_counters WHERE oem_id = ${oemId}::uuid AND fy = ${fy} FOR UPDATE`;
  const seq = row!.last_seq + 1;
  if (seq >= 10 ** check.seqDigits) throw new Error(`Invoice sequence for FY ${fy} exceeded ${10 ** check.seqDigits - 1}; widen {SEQ:n} in the OEM's invoice numbering`);
  await tx.$executeRaw`UPDATE invoice_counters SET last_seq = ${seq} WHERE oem_id = ${oemId}::uuid AND fy = ${fy}`;
  return { fy, seq, invoiceNumber: renderInvoiceNumber(format, { brand, client, fy, seq }), formatVersion: cfg.version };
}
