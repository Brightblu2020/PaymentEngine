import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { getCommissioningConfig } from './commissioning.js';
import { safeSegment, SITE_ACCURACY_LIMIT_M, type CheckItem, type Checks } from './commissioningFlow.js';
import { renderCommissioningReportPdf, type ReportData } from './commissioningReportPdf.js';
import { syncWarranty } from './warrantySync.js';
import { financialYear } from '../lib/fy.js';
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

const PHOTO_LABEL: Record<string, string> = { EARTHING_PIT: 'Earthing pit', INPUT_TERMINAL: 'Input terminal connections', SERIAL_PLATE: 'Charger serial number', CHARGER_FRONT: 'Charger front', OTHER: 'Additional' };
const num = (d: Prisma.Decimal | null) => (d == null ? null : Number(d));
const clean = (s: string | null | undefined) => (s && s.trim() ? s.trim() : null);

/** The booking's value first; the engineer's value only where the booking has none. */
function pick(booking: string | null | undefined, engineer: string | null | undefined) {
  const b = clean(booking);
  if (b) return { value: b, byEngineer: false };
  const e = clean(engineer);
  return { value: e, byEngineer: !!e };
}

/** The note beside a stored check: its value (with the unit for voltages) and the detail. */
function checkNote(it: CheckItem) {
  const has = it.value != null && it.value !== '';
  if (it.key === 'serial_source') return it.detail ?? (has ? String(it.value) : '');
  const value = has ? (/^(voltage_l\d|ne_voltage)$/.test(it.key) ? `${it.value} V` : String(it.value)) : null;
  return [value, it.detail].filter(Boolean).join(' · ');
}

/**
 * Everything the report shows, from the saved commissioning. The customer's phone and email are never read into it.
 * Old commissionings (no site location, no customerEntered) give `site: null` and untagged booking values.
 */
export async function loadReportData(id: string, reportNumber: string, completedAt: Date): Promise<ReportData> {
  const c = await prisma.commissioning.findUniqueOrThrow({
    where: { id },
    include: {
      booking: { select: { oemBookingId: true, caseId: true, carModel: true, customerName: true, address: true, city: true, state: true, pincode: true, dealer: { select: { name: true } } } },
      photos: { orderBy: [{ type: 'asc' }, { uploadedAt: 'asc' }] },
    },
  });
  const b = c.booking;
  const entered = (c.customerEntered ?? null) as { name?: string | null; address?: string | null; city?: string | null; state?: string | null; pincode?: string | null } | null;
  const name = pick(b.customerName, entered?.name);
  const street = pick(b.address, entered?.address);
  const city = pick(b.city, entered?.city);
  const state = pick(b.state, entered?.state);
  const pincode = pick(b.pincode, entered?.pincode);
  const address = [street.value, city.value, [state.value, pincode.value].filter(Boolean).join(' ')].filter(Boolean).join(', ');

  const stored = c.checks as unknown as Checks | null;
  const photos: ReportData['photos'] = [];
  for (const p of c.photos) {
    let image: Buffer | null = null;
    try {
      image = await readStored(p.filePath);
    } catch {
      image = null; // the card then says the photo could not be read
    }
    photos.push({ label: PHOTO_LABEL[p.type] ?? p.type, capturedAt: p.capturedAt, lat: num(p.gpsLat), lng: num(p.gpsLng), accuracyM: num(p.gpsAccuracyM), image });
  }

  return {
    reportNumber,
    issuedAt: completedAt,
    booking: { bookingId: b.oemBookingId, caseId: clean(b.caseId), dealerName: b.dealer.name, carModel: b.carModel },
    customer: { name: name.value, nameByEngineer: name.byEngineer, address: address || null, addressByEngineer: [street, city, state, pincode].some((x) => x.byEngineer) },
    site:
      c.siteLat != null && c.siteLng != null
        ? { lat: Number(c.siteLat), lng: Number(c.siteLng), accuracyM: num(c.siteAccuracyM), capturedAt: c.siteCapturedAt, address: clean(c.siteAddress), lowAccuracy: c.siteLowAccuracy === true || (num(c.siteAccuracyM) ?? 0) > SITE_ACCURACY_LIMIT_M }
        : null,
    charger: { chargerId: c.chargerId, serial: c.chargerSerial, serialSource: c.serialSource, sku: c.sku, model: c.model, phase: c.phase, firmware: c.firmwareVersion },
    readings: {
      voltage: [num(c.voltageL1), num(c.voltageL2), num(c.voltageL3)],
      current: [num(c.currentL1), num(c.currentL2), num(c.currentL3)],
      neVoltage: num(c.neVoltage),
      // The limit the checks were made with, so the report agrees with them.
      neLimitV: stored?.config?.neLimitV ?? (await getCommissioningConfig()).neLimitV,
      chargerState: c.chargerState,
      wifiEnabled: c.wifiEnabled,
      wifiSsid: c.wifiSsid,
      rfidCards: c.rfidCards,
    },
    warrantyStart: c.warrantyStartDate,
    checks: (stored?.items ?? []).map((it) => ({ label: it.label, result: it.result, note: checkNote(it) })),
    photos,
    engineer: { name: c.engineerName, company: c.engineerCompany, mobile: c.engineerMobile, employeeId: c.engineerEmployeeId, deviceId: c.deviceId, startedAt: c.startedAt ?? c.createdAt, submittedAt: c.submittedAt },
  };
}

/** Hook for later: notify the dealer when a report is ready. No dealer email in this step. */
async function onReportCompleted(commissioningId: string, bookingId: string) {
  // TODO(commissioning emails): send the report to the dealer via sendBookingEmail() once the template is agreed.
  // Step 7b: the warranty starts now. A failure here never fails the report; the 15-minute sync retries it.
  await syncWarranty(bookingId).catch((e) => console.error('[warranty] sync after report failed', commissioningId, e instanceof Error ? e.message : e));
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
  const { pdf } = await renderCommissioningReportPdf(await loadReportData(id, reportNumber, completedAt));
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
  if (updated) await onReportCompleted(id, c.bookingId);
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
