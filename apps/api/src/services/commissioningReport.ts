import type { Prisma } from '@prisma/client';
import PDFDocument from 'pdfkit';
import { prisma } from '../lib/db.js';
import { safeSegment, SERIAL_SOURCE_TEXT, type Checks } from './commissioningFlow.js';
import { getCompany } from './company.js';
import { financialYear } from './invoiceNumber.js';
import { readStored, saveFile } from './storage.js';

/** BB/CM/{FY}/{SEQ:4}, e.g. BB/CM/26-27/0001. */
export const formatReportNumber = (fy: string, seq: number) => `BB/CM/${fy}/${String(seq).padStart(4, '0')}`;

/** Next report number for the FY of `at`. Gap-free: the counter row stays locked until the caller's transaction commits. */
export async function nextReportNumber(tx: Prisma.TransactionClient, at: Date) {
  const fy = financialYear(at);
  await tx.$executeRaw`INSERT INTO commissioning_counters (fy, last_seq) VALUES (${fy}, 0) ON CONFLICT (fy) DO NOTHING`;
  const [row] = await tx.$queryRaw<{ last_seq: number }[]>`SELECT last_seq FROM commissioning_counters WHERE fy = ${fy} FOR UPDATE`;
  const seq = row!.last_seq + 1;
  if (seq > 9999) throw new Error(`Commissioning report sequence for FY ${fy} exceeded 9999`);
  await tx.$executeRaw`UPDATE commissioning_counters SET last_seq = ${seq} WHERE fy = ${fy}`;
  return formatReportNumber(fy, seq);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** DD MMM YYYY (and HH:mm) in Asia/Kolkata. */
export function istFormat(d: Date | null | undefined, withTime = true) {
  if (!d) return '-';
  const x = new Date(d.getTime() + 5.5 * 3600_000);
  const date = `${String(x.getUTCDate()).padStart(2, '0')} ${MONTHS[x.getUTCMonth()]} ${x.getUTCFullYear()}`;
  return withTime ? `${date}, ${String(x.getUTCHours()).padStart(2, '0')}:${String(x.getUTCMinutes()).padStart(2, '0')} IST` : date;
}
const dateOnly = (d: Date | null) => {
  if (!d) return '-';
  return `${String(d.getUTCDate()).padStart(2, '0')} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; // DATE column, no timezone shift
};

const PHOTO_LABEL: Record<string, string> = { EARTHING_PIT: 'Earthing pit', INPUT_TERMINAL: 'Input terminal', SERIAL_PLATE: 'Serial plate', CHARGER_FRONT: 'Charger front', OTHER: 'Other' };
const v = (x: unknown) => (x == null || x === '' ? '-' : String(x));

async function renderReportPdf(id: string, reportNumber: string, completedAt: Date): Promise<Buffer> {
  const c = await prisma.commissioning.findUniqueOrThrow({
    where: { id },
    include: { booking: { include: { dealer: { select: { name: true } } } }, photos: { orderBy: [{ type: 'asc' }, { uploadedAt: 'asc' }] } },
  });
  const company = await getCompany();
  const doc = new PDFDocument({ size: 'A4', margin: 50 });
  const chunks: Buffer[] = [];
  doc.on('data', (b: Buffer) => chunks.push(b));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  // Header (same text header as the invoice PDF).
  doc.fontSize(18).text('CHARGER COMMISSIONING REPORT', { align: 'right' }).moveDown(0.2);
  doc.fontSize(12).text(company.tradeName || company.legalName || 'BrightBlu Charging Private Limited').fontSize(10);
  if (company.gstin) doc.text(`GSTIN: ${company.gstin}`);
  if (company.address) doc.text([company.address, company.city, company.pincode].filter(Boolean).join(', '));
  doc.moveDown(0.5).text(`Report number: ${reportNumber}`).text(`Date: ${istFormat(completedAt, false)}`).moveDown();

  /** `keep` = space the first lines need, so a heading never sits alone at the page bottom. */
  const section = (title: string, keep = 70) => {
    if (doc.y + keep > 790) doc.addPage();
    doc.moveDown(0.4).fontSize(12).fillColor('#0f172a').text(title).fontSize(10).fillColor('black').moveDown(0.2);
  };
  const row = (k: string, val: unknown) => doc.text(`${k}: `, { continued: true }).text(v(val));
  const b = c.booking;

  section('1. Booking');
  row('Booking ID', b.oemBookingId);
  row('Booking reference', b.publicId);
  row('Dealer', b.dealer.name);
  row('Car model', b.carModel);
  section('2. Customer');
  row('Name', b.customerName);
  row('Address', [b.address, b.city, b.state, b.pincode].filter(Boolean).join(', '));
  section('3. Charger');
  row('Charger ID', c.chargerId);
  row('Serial', c.chargerSerial ? `${c.chargerSerial}${c.serialSource ? ` (${SERIAL_SOURCE_TEXT[c.serialSource]})` : ''}` : null);
  row('Model', c.model);
  row('Phase', c.phase);
  row('Firmware', c.firmwareVersion);
  row('Charge box firmware', c.chargeBoxFirmware);
  section('4. Readings');
  const phases = c.phase === 'THREE' ? (['L1', 'L2', 'L3'] as const) : (['L1'] as const);
  for (const p of phases) row(`${p}`, `${v(c[`voltage${p}`])} V, ${v(c[`current${p}`])} A`);
  row('Charger state', c.chargerState);
  row('Error code', c.errorCode);
  row('Wi-Fi', c.wifiEnabled == null ? null : c.wifiEnabled ? `On${c.wifiSsid ? ` (${c.wifiSsid})` : ''}` : 'Off');
  row('Network', c.networkType);
  row('RFID cards', c.rfidCards.length ? c.rfidCards.join(', ') : null);
  section('5. Manual entries');
  row('SKU', c.sku);
  row('N-E voltage', c.neVoltage == null ? null : `${c.neVoltage} V`);
  section('6. Warranty');
  row('Warranty start date', dateOnly(c.warrantyStartDate));

  section('7. Checks');
  const checks = (c.checks as unknown as Checks | null)?.items ?? [];
  for (const it of checks) {
    if (doc.y > 760) doc.addPage();
    const y = doc.y;
    doc.fillColor(it.result === 'PASS' ? '#15803d' : '#b45309').text(it.result, 50, y, { width: 70 });
    doc.fillColor('black').text(`${it.label}${it.value != null ? `: ${it.value}` : ''}${it.detail ? ` (${it.detail})` : ''}`, 120, y, { width: 425 });
  }
  doc.x = 50;

  section('8. Photos', c.photos.length ? 230 : 70);
  const W = 235;
  const H = 180;
  let col = 0;
  for (const p of c.photos) {
    if (col === 0 && doc.y + H + 30 > 790) doc.addPage();
    const x = 50 + col * (W + 25);
    const y = doc.y;
    doc.fontSize(9).text(PHOTO_LABEL[p.type] ?? p.type, x, y, { width: W });
    try {
      doc.image(await readStored(p.filePath), x, y + 12, { fit: [W, H] });
    } catch {
      doc.text('(image could not be read)', x, y + 12, { width: W });
    }
    if (col === 1) doc.y = y + H + 24;
    else doc.y = y;
    col = 1 - col;
  }
  if (col === 1) doc.y += H + 24;
  doc.x = 50;
  doc.fontSize(10);

  section('9. Engineer and device');
  row('Engineer', `${c.engineerName}, ${c.engineerMobile}`);
  row('Device ID', c.deviceId);
  row('App version', c.appVersion);
  row('GPS', c.gpsLat != null && c.gpsLng != null ? `${c.gpsLat}, ${c.gpsLng}` : null);
  row('Submitted', istFormat(c.submittedAt));
  row('Completed', istFormat(completedAt));
  doc.end();
  return done;
}

/** Hook for later: notify the dealer when a report is ready. No dealer email in this step. */
async function onReportCompleted(_commissioningId: string) {
  // TODO(commissioning emails): send the report to the dealer via sendBookingEmail() once the template is agreed.
}

/** Job COMMISSIONING_REPORT (ref = commissioning id). Safe to retry. */
export async function generateCommissioningReport(id: string) {
  const c = await prisma.commissioning.findUniqueOrThrow({ where: { id } });
  if (c.status !== 'SUBMITTED') return; // already done, or cancelled/failed meanwhile

  // The number is reserved once and kept on the row, so a retry reuses it (no gaps from retries).
  let reportNumber = c.reportNumber;
  if (!reportNumber) {
    reportNumber = await prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ report_number: string | null }[]>`SELECT report_number FROM commissionings WHERE id = ${id}::uuid FOR UPDATE`;
      if (row?.report_number) return row.report_number;
      const n = await nextReportNumber(tx, c.submittedAt ?? new Date());
      await tx.commissioning.update({ where: { id }, data: { reportNumber: n } });
      return n;
    });
  }

  const completedAt = new Date();
  const pdf = await renderReportPdf(id, reportNumber, completedAt);
  const { relPath, sha256 } = await saveFile(`commissioning/${safeSegment(c.bookingId)}/${id}/report.pdf`, pdf);
  const updated = await prisma.$transaction(async (tx) => {
    const r = await tx.commissioning.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: 'COMPLETED', completedAt, reportPdfPath: relPath, reportSha256: sha256 } });
    if (r.count) {
      await tx.auditLog.create({
        data: { action: 'commissioning.complete', entityType: 'commissioning', entityId: id, after: { status: 'COMPLETED', reportNumber, reportPdfPath: relPath, sha256, actor: { type: 'system', job: 'COMMISSIONING_REPORT' } } },
      });
    }
    return r.count > 0;
  });
  if (updated) await onReportCompleted(id);
}

/** Last attempt failed: FAILED with REPORT_FAILED. */
export async function failCommissioningReport(id: string, error: string) {
  await prisma.$transaction(async (tx) => {
    const r = await tx.commissioning.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: 'FAILED', failureReason: 'REPORT_FAILED' } });
    if (r.count) {
      await tx.auditLog.create({ data: { action: 'commissioning.fail', entityType: 'commissioning', entityId: id, after: { status: 'FAILED', failureReason: 'REPORT_FAILED', error: error.slice(0, 500), actor: { type: 'system', job: 'COMMISSIONING_REPORT' } } } });
    }
  });
}
