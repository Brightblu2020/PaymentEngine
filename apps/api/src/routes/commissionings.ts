import type { Prisma } from '@prisma/client';
import { Router } from 'express';
import { requirePermission } from '../auth/middleware.js';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { none, validate } from '../lib/validate.js';
import { assertAccessTo, resolveBookingFor } from '../services/bookingRef.js';
import { releaseDraft, reportFileName } from '../services/commissioningFlow.js';
import { mapsUrl } from '../services/commissioningReportPdf.js';
import { canSeePii, maskPii } from '../services/pii.js';
import { readStored } from '../services/storage.js';

const IdParams = z.object({ id: z.string().uuid() }).strict();
const PhotoParams = z.object({ id: z.string().uuid(), photoId: z.string().uuid() }).strict();
const BookingParams = z.object({ bookingId: z.string().min(1).max(40) }).strict();
const ReleaseBody = z.object({ reason: z.string().trim().max(300).optional() }).strict();

const num = (d: Prisma.Decimal | null) => (d == null ? null : Number(d));

/** Staff (ADMIN / MANAGER / OPERATIONS) read-only view of commissioning, plus the "release stuck DRAFT" action. */
export const commissioningRouter = Router();

commissioningRouter.get('/by-booking/:bookingId', validate({ params: BookingParams, query: none }), async (req, res) => {
  const { id: bookingId } = await resolveBookingFor(req, String(req.params.bookingId));
  const [kit, rows] = await Promise.all([
    prisma.bookingStage.findUnique({ where: { bookingId_stage: { bookingId, stage: 'INSTALLATION_KIT' } }, select: { status: true } }),
    prisma.commissioning.findMany({ where: { bookingId }, orderBy: { createdAt: 'desc' }, include: { photos: { orderBy: [{ type: 'asc' }, { uploadedAt: 'asc' }] } } }),
  ]);
  if (!kit) throw new HttpError(404, 'BOOKING_NOT_FOUND', 'No booking with this ID');
  // Show the active one (DRAFT/SUBMITTED/COMPLETED) when there is one, else the latest attempt.
  const c = rows.find((r) => ['DRAFT', 'SUBMITTED', 'COMPLETED'].includes(r.status)) ?? rows[0] ?? null;
  const completed = rows.some((r) => r.status === 'COMPLETED');
  // Report v2 data. The site is the customer's home: its address and coordinates follow the customer PII rule.
  const pii = canSeePii(req);
  const entered = (c?.customerEntered ?? null) as { name?: string | null; address?: string | null; city?: string | null; state?: string | null; pincode?: string | null } | null;
  const site =
    c && c.siteLat != null && c.siteLng != null
      ? {
          lat: pii ? Number(c.siteLat) : null,
          lng: pii ? Number(c.siteLng) : null,
          mapsUrl: pii ? mapsUrl(Number(c.siteLat), Number(c.siteLng)) : null,
          accuracyM: num(c.siteAccuracyM),
          capturedAt: c.siteCapturedAt,
          lowAccuracy: c.siteLowAccuracy === true,
          ...maskPii(req, { address: c.siteAddress }),
        }
      : null;
  res.json({
    kitStatus: kit.status,
    refundedAfterCommissioning: completed && kit.status !== 'INITIATE_INSTALLATION',
    current: c && {
      id: c.id,
      status: c.status,
      failureReason: c.failureReason,
      reportNumber: c.reportNumber,
      hasReport: !!c.reportPdfPath,
      engineerName: c.engineerName,
      engineerMobile: c.engineerMobile,
      engineerCompany: c.engineerCompany,
      engineerEmployeeId: c.engineerEmployeeId,
      customerEntered: entered ? maskPii(req, { name: entered.name ?? null, address: entered.address ?? null, city: entered.city ?? null, state: entered.state ?? null, pincode: entered.pincode ?? null }) : null,
      siteLocation: site,
      deviceId: c.deviceId,
      appVersion: c.appVersion,
      chargerId: c.chargerId,
      chargerSerial: c.chargerSerial,
      serialSource: c.serialSource,
      model: c.model,
      phase: c.phase,
      sku: c.sku,
      firmwareVersion: c.firmwareVersion,
      chargeBoxFirmware: c.chargeBoxFirmware,
      readings: {
        voltage: [num(c.voltageL1), num(c.voltageL2), num(c.voltageL3)],
        current: [num(c.currentL1), num(c.currentL2), num(c.currentL3)],
        chargerState: c.chargerState,
        errorCode: c.errorCode,
        wifiEnabled: c.wifiEnabled,
        wifiSsid: c.wifiSsid,
        networkType: c.networkType,
        rfidCards: c.rfidCards,
        neVoltage: num(c.neVoltage),
      },
      warrantyStartDate: c.warrantyStartDate?.toISOString().slice(0, 10) ?? null,
      gps: c.gpsLat != null && c.gpsLng != null ? { lat: num(c.gpsLat), lng: num(c.gpsLng) } : null,
      checks: c.checks,
      startedAt: c.startedAt,
      submittedAt: c.submittedAt,
      completedAt: c.completedAt,
      photos: c.photos.map((p) => ({ id: p.id, type: p.type, capturedAt: p.capturedAt, sizeBytes: p.sizeBytes })),
    },
    history: rows.filter((r) => r.id !== c?.id).map((r) => ({ id: r.id, status: r.status, failureReason: r.failureReason, engineerName: r.engineerName, createdAt: r.createdAt })),
  });
});

commissioningRouter.get('/:id/photos/:photoId', validate({ params: PhotoParams, query: none }), async (req, res) => {
  await assertAccessTo(req, 'commissioning', String(req.params.id));
  const p = await prisma.commissioningPhoto.findFirst({ where: { id: String(req.params.photoId), commissioningId: String(req.params.id) } });
  if (!p) throw new HttpError(404, 'NOT_FOUND', 'Photo not found');
  res.type(p.mime).set('Cache-Control', 'private, max-age=3600').send(await readStored(p.filePath));
});

commissioningRouter.get('/:id/report.pdf', validate({ params: IdParams, query: none }), async (req, res) => {
  await assertAccessTo(req, 'commissioning', String(req.params.id));
  const c = await prisma.commissioning.findUnique({ where: { id: String(req.params.id) }, include: { booking: { select: { oemBookingId: true } } } });
  if (!c) throw new HttpError(404, 'NOT_FOUND', 'Commissioning not found');
  if (!c.reportPdfPath) throw new HttpError(409, 'REPORT_NOT_READY', 'The report is not ready yet');
  res.type('application/pdf').attachment(reportFileName(c.booking.oemBookingId)).send(await readStored(c.reportPdfPath));
});

commissioningRouter.post('/:id/release', requirePermission('bookings.edit'), validate({ params: IdParams, body: ReleaseBody, query: none }), async (req, res) => {
  await assertAccessTo(req, 'commissioning', String(req.params.id));
  const b = req.body as z.infer<typeof ReleaseBody>;
  res.json(await releaseDraft(String(req.params.id), req.user!, req.ip ?? null, b.reason));
});
