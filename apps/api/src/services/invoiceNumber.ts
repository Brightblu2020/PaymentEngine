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

/**
 * Reserves the next invoice number for the FY of `at`, using the current format. Must run inside
 * the transaction that inserts the invoice: the counter row stays locked (SELECT ... FOR UPDATE)
 * until commit, and a rollback gives the number back, so the series has no gaps. The counter is
 * per FY and never resets when the format changes; old invoices are never renumbered.
 */
/**
 * Next number in the OEM's series. {CLIENT} is the OEM's invoice_client_code; the counter is per (oem_id, fy),
 * locked with SELECT ... FOR UPDATE until the caller's transaction commits (gap-free).
 */
export async function nextInvoiceNumber(tx: Prisma.TransactionClient, at: Date, oemId: string) {
  const fy = financialYear(at);
  const s = await getSettings(['invoice_number_format', 'invoice_brand', 'invoice_format_version'], tx);
  const oem = await tx.oem.findUniqueOrThrow({ where: { id: oemId }, select: { invoiceClientCode: true } });
  const format = String(s.invoice_number_format);
  const brand = String(s.invoice_brand);
  const client = oem.invoiceClientCode;
  const check = validateInvoiceFormat(format, brand, client);
  if (!check.ok) throw new Error(`Invoice number format is invalid: ${check.errors.join('; ')}`);

  await tx.$executeRaw`INSERT INTO invoice_counters (oem_id, fy, last_seq) VALUES (${oemId}::uuid, ${fy}, 0) ON CONFLICT (oem_id, fy) DO NOTHING`;
  const [row] = await tx.$queryRaw<{ last_seq: number }[]>`SELECT last_seq FROM invoice_counters WHERE oem_id = ${oemId}::uuid AND fy = ${fy} FOR UPDATE`;
  const seq = row!.last_seq + 1;
  if (seq >= 10 ** check.seqDigits) throw new Error(`Invoice sequence for FY ${fy} exceeded ${10 ** check.seqDigits - 1}; widen {SEQ:n} in Settings`);
  await tx.$executeRaw`UPDATE invoice_counters SET last_seq = ${seq} WHERE oem_id = ${oemId}::uuid AND fy = ${fy}`;
  return { fy, seq, invoiceNumber: renderInvoiceNumber(format, { brand, client, fy, seq }), formatVersion: Number(s.invoice_format_version) || 1 };
}
