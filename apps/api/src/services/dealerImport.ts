import type { Prisma, Role } from '@prisma/client';
import ExcelJS from 'exceljs';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { GSTIN_PATTERN, resolveState } from './gstStates.js';

export const DEALER_COLUMNS = ['dealer_code', 'dealer_name', 'gstin', 'emails', 'phone', 'billing_address', 'city', 'state', 'pincode'] as const;
const REQUIRED = new Set(['dealer_code', 'dealer_name', 'gstin', 'emails', 'billing_address', 'state']);
type Col = (typeof DEALER_COLUMNS)[number];
export type RawRow = Record<Col, string>;

export type CleanDealer = { dealerCode: string; name: string; gstin: string; emails: string[]; phone: string | null; billingAddress: string; city: string | null; state: string; pincode: string | null };
/**
 * ADD = new dealer + link; LINK = existing dealer (same GSTIN + billing pincode) linked to this OEM;
 * UPDATE / UNCHANGED = the OEM already has this dealer code.
 */
export type PreviewRow = { rowNumber: number; values: RawRow; action: 'ADD' | 'LINK' | 'UPDATE' | 'UNCHANGED' | 'REJECT'; errors: string[]; dealer?: CleanDealer; dealerId?: string; linkId?: string };

const EXAMPLE: RawRow = {
  dealer_code: 'HND-BLR-02',
  dealer_name: 'Example Honda Bengaluru',
  gstin: '29ABCDE1234F1Z5',
  emails: 'accounts@example-honda.in; ops@example-honda.in',
  phone: '9845000000',
  billing_address: '12 MG Road, Bengaluru',
  city: 'Bengaluru',
  state: 'Karnataka',
  pincode: '560001',
};

/* ---------- template ---------- */

export function templateCsv() {
  return '﻿' + DEALER_COLUMNS.join(',') + '\r\n' + DEALER_COLUMNS.map((c) => csvCell(EXAMPLE[c])).join(',') + '\r\n';
}

export async function templateXlsx(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Dealers');
  ws.addRow([...DEALER_COLUMNS]);
  ws.addRow(DEALER_COLUMNS.map((c) => EXAMPLE[c]));
  ws.getRow(1).font = { bold: true };
  ws.columns.forEach((col) => (col.width = 24));
  const notes = wb.addWorksheet('Notes');
  notes.addRows([
    ['Required columns: dealer_code, dealer_name, gstin, emails, billing_address, state'],
    ['emails: one or more addresses separated by ;'],
    ['gstin: 15 characters; the first 2 digits must match the state code (e.g. 29 = Karnataka)'],
    ['dealer_code is the code this OEM uses for the dealer. The upload links every row to the OEM it is made for.'],
    ['A row with an existing dealer_code updates that dealer; a new code matching an existing dealer by GSTIN + billing pincode links it; otherwise a new dealer is added.'],
  ]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/* ---------- parsing ---------- */

const csvCell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** Small RFC 4180 CSV parser (quotes, escaped quotes, CRLF). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

async function parseXlsx(buf: Buffer): Promise<string[][]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  const ws = wb.worksheets[0];
  if (!ws) return [];
  const rows: string[][] = [];
  ws.eachRow({ includeEmpty: false }, (r) => {
    const vals: string[] = [];
    for (let c = 1; c <= Math.max(r.cellCount, DEALER_COLUMNS.length); c++) {
      const v = r.getCell(c).text ?? '';
      vals.push(String(v));
    }
    rows.push(vals);
  });
  return rows;
}

export async function readDealerFile(fileName: string, content: Buffer): Promise<RawRow[]> {
  const lower = fileName.toLowerCase();
  let table: string[][];
  if (lower.endsWith('.xlsx')) table = await parseXlsx(content);
  else if (lower.endsWith('.csv')) table = parseCsv(content.toString('utf8').replace(/^﻿/, ''));
  else throw new HttpError(422, 'UNSUPPORTED_FILE', 'Upload a .csv or .xlsx file');
  if (table.length < 2) throw new HttpError(422, 'EMPTY_FILE', 'The file has no data rows');
  const header = table[0]!.map((h) => h.trim().toLowerCase().replace(/\*$/, '').replace(/\s+/g, '_'));
  const missing = DEALER_COLUMNS.filter((c) => REQUIRED.has(c) && !header.includes(c));
  if (missing.length) throw new HttpError(422, 'BAD_HEADER', `Missing columns: ${missing.join(', ')}. Download the template.`);
  if (table.length - 1 > 5000) throw new HttpError(422, 'TOO_MANY_ROWS', 'At most 5,000 dealers per file');
  return table.slice(1).map((r) => Object.fromEntries(DEALER_COLUMNS.map((c) => [c, (r[header.indexOf(c)] ?? '').trim()])) as RawRow);
}

/* ---------- validation ---------- */

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateRow(v: RawRow): { errors: string[]; dealer?: CleanDealer } {
  const errors: string[] = [];
  for (const c of REQUIRED) if (!v[c as Col]) errors.push(`${c} is required`);
  const gstin = v.gstin.toUpperCase().replace(/\s/g, '');
  if (gstin && (gstin.length !== 15 || !GSTIN_PATTERN.test(gstin))) errors.push('GSTIN must be a valid 15-character GSTIN');
  const state = v.state ? resolveState(v.state) : null;
  if (v.state && !state) errors.push(`Unknown state "${v.state}"`);
  if (state && gstin.length >= 2 && gstin.slice(0, 2) !== state.code) errors.push(`GSTIN starts with ${gstin.slice(0, 2)} but ${state.name} is ${state.code}`);
  const emails = v.emails
    .split(/[;,]/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const bad = emails.filter((e) => !EMAIL.test(e));
  if (v.emails && emails.length === 0) errors.push('At least one email is required');
  if (bad.length) errors.push(`Invalid email: ${bad.join(', ')}`);
  const phone = v.phone.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
  if (v.phone && !/^[6-9]\d{9}$/.test(phone) && !/^\d{10,11}$/.test(phone)) errors.push('Phone must be a 10-digit number');
  if (v.pincode && !/^[1-9]\d{5}$/.test(v.pincode)) errors.push('Pincode must be 6 digits');
  if (v.dealer_code && !/^[A-Za-z0-9][A-Za-z0-9/_-]{0,39}$/.test(v.dealer_code)) errors.push('dealer_code: letters, digits, - / _ only (max 40)');
  if (errors.length) return { errors };
  return {
    errors,
    dealer: {
      dealerCode: v.dealer_code.toUpperCase(),
      name: v.dealer_name,
      gstin,
      emails: [...new Set(emails)],
      phone: v.phone ? phone : null,
      billingAddress: v.billing_address,
      city: v.city || null,
      state: state!.name,
      pincode: v.pincode || null,
    },
  };
}

const same = (d: CleanDealer, e: { name: string; gstin: string | null; emails: string[]; phone: string | null; billingAddress: string | null; city: string | null; state: string | null; pincode: string | null; active: boolean }) =>
  e.active && d.name === e.name && d.gstin === e.gstin && d.emails.join(';') === e.emails.join(';') && d.phone === e.phone && d.billingAddress === e.billingAddress && d.city === e.city && d.state === e.state && d.pincode === e.pincode;

/** Validates every row for one OEM and decides ADD / LINK / UPDATE / UNCHANGED / REJECT. Nothing is written. */
export async function previewImport(rows: RawRow[], deactivateMissing: boolean, oemId: string) {
  const codes = rows.map((r) => r.dealer_code.toUpperCase()).filter(Boolean);
  const dupes = new Set(codes.filter((c, i) => codes.indexOf(c) !== i));
  const links = await prisma.oemDealer.findMany({ where: { oemId, oemDealerCode: { in: codes } }, include: { dealer: true } });
  const gstins = rows.map((r) => r.gstin.toUpperCase().replace(/\s/g, '')).filter(Boolean);
  const byGstin = await prisma.dealer.findMany({ where: { gstin: { in: gstins } }, include: { oemLinks: { where: { oemId } } } });
  const out: PreviewRow[] = rows.map((values, i) => {
    const { errors, dealer } = validateRow(values);
    if (values.dealer_code && dupes.has(values.dealer_code.toUpperCase())) errors.push('dealer_code appears more than once in this file');
    if (errors.length) return { rowNumber: i + 2, values, action: 'REJECT', errors };
    const d = dealer!;
    const link = links.find((l) => l.oemDealerCode === d.dealerCode);
    if (link) return { rowNumber: i + 2, values, action: link.active && same(d, link.dealer) ? 'UNCHANGED' : 'UPDATE', errors: [], dealer: d, dealerId: link.dealerId, linkId: link.id };
    // Same company + outlet already exists (maybe for another OEM): reuse that dealer row.
    const match = byGstin.find((x) => x.gstin === d.gstin && (x.pincode ?? '') === (d.pincode ?? ''));
    if (match?.oemLinks.length) {
      return { rowNumber: i + 2, values, action: 'REJECT', errors: [`This dealer (GSTIN ${d.gstin}) is already linked to this OEM with code ${match.oemLinks[0]!.oemDealerCode}`] };
    }
    if (match) return { rowNumber: i + 2, values, action: 'LINK', errors: [], dealer: d, dealerId: match.id };
    return { rowNumber: i + 2, values, action: 'ADD', errors: [], dealer: d };
  });
  const toDeactivate = deactivateMissing
    ? (await prisma.oemDealer.findMany({ where: { oemId, active: true, oemDealerCode: { notIn: codes.length ? codes : ['__none__'] } }, include: { dealer: { select: { name: true } } } })).map((l) => ({ id: l.id, dealerCode: l.oemDealerCode, name: l.dealer.name }))
    : [];
  const count = (a: PreviewRow['action']) => out.filter((r) => r.action === a).length;
  return { rows: out, summary: { total: out.length, add: count('ADD'), link: count('LINK'), update: count('UPDATE'), unchanged: count('UNCHANGED'), rejected: count('REJECT'), deactivate: toDeactivate.length }, toDeactivate };
}

/**
 * Applies a validated file for one OEM: valid rows create/update dealers and their links to the OEM;
 * optionally deactivates this OEM's links missing from the file. Dealers are never deleted.
 * One audit entry + one history row.
 */
export async function commitImport(fileName: string, rows: RawRow[], deactivateMissing: boolean, oemId: string, actor: { id: string; role: Role }, ip?: string | null) {
  const preview = await previewImport(rows, deactivateMissing, oemId);
  return prisma.$transaction(
    async (tx) => {
      let added = 0;
      let linked = 0;
      let updated = 0;
      for (const r of preview.rows) {
        if (!r.dealer || r.action === 'UNCHANGED' || r.action === 'REJECT') continue;
        const d = r.dealer;
        const data = { name: d.name, gstin: d.gstin, emails: d.emails, phone: d.phone, billingAddress: d.billingAddress, city: d.city, state: d.state, pincode: d.pincode, active: true };
        if (r.action === 'ADD') {
          const created = await tx.dealer.create({ data });
          await tx.oemDealer.create({ data: { oemId, dealerId: created.id, oemDealerCode: d.dealerCode } });
          added++;
        } else if (r.action === 'LINK') {
          await tx.dealer.update({ where: { id: r.dealerId! }, data });
          await tx.oemDealer.create({ data: { oemId, dealerId: r.dealerId!, oemDealerCode: d.dealerCode } });
          linked++;
        } else {
          await tx.dealer.update({ where: { id: r.dealerId! }, data });
          await tx.oemDealer.update({ where: { id: r.linkId! }, data: { active: true } });
          updated++;
        }
      }
      let deactivated = 0;
      if (deactivateMissing && preview.toDeactivate.length) {
        deactivated = (await tx.oemDealer.updateMany({ where: { id: { in: preview.toDeactivate.map((d) => d.id) } }, data: { active: false } })).count;
      }
      const rejectedRows = preview.rows.filter((r) => r.action === 'REJECT').map((r) => ({ rowNumber: r.rowNumber, values: r.values, errors: r.errors }));
      const imp = await tx.dealerImport.create({
        data: { oemId, fileName, added, linked, updated, deactivated, rejected: rejectedRows.length, deactivateMissing, rejectedRows: rejectedRows as unknown as Prisma.InputJsonValue, uploadedById: actor.id },
      });
      await tx.auditLog.create({
        data: {
          actorId: actor.id,
          actorRole: actor.role,
          action: 'DEALER_IMPORT',
          entityType: 'dealer_import',
          entityId: imp.id,
          after: { oemId, fileName, added, linked, updated, unchanged: preview.summary.unchanged, deactivated, rejected: rejectedRows.length, deactivateMissing, deactivatedCodes: preview.toDeactivate.map((d) => d.dealerCode) },
          ip: ip ?? null,
        },
      });
      return { importId: imp.id, added, linked, updated, unchanged: preview.summary.unchanged, deactivated, rejected: rejectedRows.length };
    },
    { timeout: 60_000 },
  );
}

export function rejectedCsv(rows: { rowNumber: number; values: RawRow; errors: string[] }[]) {
  const head = ['row', ...DEALER_COLUMNS, 'errors'];
  const lines = rows.map((r) => [String(r.rowNumber), ...DEALER_COLUMNS.map((c) => r.values[c] ?? ''), r.errors.join('; ')].map(csvCell).join(','));
  return '﻿' + [head.join(','), ...lines].join('\r\n') + '\r\n';
}
