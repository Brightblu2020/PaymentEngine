import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type Commissioning, type CommissioningPhotoType } from '@prisma/client';
import type { Request } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { mobileAudit } from '../mobile/audit.js';
import { computeReadiness, getCommissioningConfig, resolveMobileBooking, type CommissioningConfig } from './commissioning.js';
import { enqueueJob } from './jobs.js';
import { deleteStored, saveFile } from './storage.js';

type Tx = Prisma.TransactionClient;

// ---- Helpers ----

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/** 7 kW chargers (JOLT7, JOLTHOME7, JOLTHOME7-...) also need the INPUT_TERMINAL photo. */
/** How the serial was captured, as shown in checks and the report. */
export const SERIAL_SOURCE_TEXT: Record<'BLE' | 'MANUAL' | 'BARCODE', string> = { BLE: 'read over BLE', MANUAL: 'typed from label', BARCODE: 'scanned from label' };
export const is7kWModel = (model: string | null | undefined) => !!model && /^JOLT(HOME)?7(\b|[-_]|$)/i.test(model.trim());

export const REQUIRED_PHOTOS = (model: string | null | undefined): CommissioningPhotoType[] =>
  is7kWModel(model) ? ['EARTHING_PIT', 'SERIAL_PLATE', 'CHARGER_FRONT', 'INPUT_TERMINAL'] : ['EARTHING_PIT', 'SERIAL_PLATE', 'CHARGER_FRONT'];

export const MAX_OTHER_PHOTOS = 5;

/** Loads a commissioning that belongs to the calling device. */
async function loadOwn(db: Tx | typeof prisma, id: string, deviceId: string, opts: { draftOnly?: boolean; lock?: boolean } = {}) {
  if (opts.lock) await db.$queryRaw`SELECT id FROM commissionings WHERE id = ${id}::uuid FOR UPDATE`;
  const c = await db.commissioning.findUnique({ where: { id } });
  if (!c) throw new HttpError(404, 'COMMISSIONING_NOT_FOUND', 'Commissioning not found');
  if (c.deviceId.toLowerCase() !== deviceId.toLowerCase()) throw new HttpError(403, 'NOT_YOUR_COMMISSIONING', 'This commissioning was started on another device');
  if (opts.draftOnly && c.status !== 'DRAFT') {
    // failureReason SUPERSEDED tells the old phone that another engineer took the booking over.
    throw new HttpError(409, 'NOT_DRAFT', `Only a DRAFT can be changed (status is ${c.status})`, { status: c.status, ...(c.failureReason ? { failureReason: c.failureReason } : {}) });
  }
  return c;
}

/** Locks both stages of the booking so a refund cannot change the kit status mid-way. */
async function readinessInTx(tx: Tx, bookingId: string, deviceId: string) {
  await tx.$queryRaw`SELECT id FROM booking_stages WHERE booking_id = ${bookingId}::uuid FOR UPDATE`;
  const stages = await tx.bookingStage.findMany({ where: { bookingId }, select: { stage: true, status: true } });
  const commissionings = await tx.commissioning.findMany({ where: { bookingId }, select: { id: true, status: true, deviceId: true, engineerName: true, engineerMobile: true } });
  const booking = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { status: true, siteReadinessStatus: true } });
  const readiness = computeReadiness({
    bookingStatus: booking.status,
    siteReadiness: booking.siteReadinessStatus,
    surveyStatus: stages.find((s) => s.stage === 'SURVEY')?.status ?? null,
    kitStatus: stages.find((s) => s.stage === 'INSTALLATION_KIT')?.status ?? null,
    commissionings,
    deviceId,
  });
  return { readiness, commissionings, kitStatus: stages.find((s) => s.stage === 'INSTALLATION_KIT')?.status ?? null };
}

// ---- Start ----

export const StartBody = z
  .object({
    bookingId: z.string().trim().toUpperCase().regex(/^[A-Z0-9\-/_.]{1,40}$/, 'Invalid booking ID'),
    clientId: z.string().trim().min(8).max(100).regex(/^[A-Za-z0-9-_]+$/),
  })
  .strict();

export async function startCommissioning(req: Request, body: z.infer<typeof StartBody>): Promise<{ status: number; body: { id: string; status: string } }> {
  const m = req.mobile!;
  // The app sends the OEM booking ID (or the public_id); everything below uses the booking uuid.
  const ref = await resolveMobileBooking(body.bookingId);
  const existing = await prisma.commissioning.findUnique({ where: { clientId: body.clientId } });
  if (existing) return replayStart(existing, ref.id);

  try {
    return await prisma.$transaction(async (tx) => {
      const { readiness, commissionings } = await readinessInTx(tx, ref.id, m.deviceId);
      const device = m.deviceId.toLowerCase();
      const sameDevice = (c: { deviceId: string }) => c.deviceId.toLowerCase() === device;
      const open = commissionings.filter((c) => c.status === 'DRAFT' || c.status === 'SUBMITTED');
      // A DRAFT elsewhere no longer blocks (it is superseded below); a SUBMITTED one elsewhere still does.
      const draftOnlyElsewhere = readiness === 'IN_PROGRESS_ELSEWHERE' && !open.some((c) => c.status === 'SUBMITTED' && !sameDevice(c));
      if (readiness !== 'READY' && !draftOnlyElsewhere) throw new HttpError(409, 'BOOKING_NOT_READY', 'This booking cannot be commissioned now', { readiness });

      // Resume only for the same engineer on the same phone (a SUBMITTED one on this phone is always returned).
      const own = open.find((c) => sameDevice(c) && (c.status === 'SUBMITTED' || c.engineerMobile === m.engineerMobile));
      if (own) return { status: 200, body: { id: own.id, status: own.status } };

      // Anyone else replaces the half-done DRAFT. Cancel it before the insert (partial unique index).
      const superseded = open.filter((c) => c.status === 'DRAFT');
      for (const old of superseded) {
        await tx.commissioning.update({ where: { id: old.id }, data: { status: 'CANCELLED', failureReason: 'SUPERSEDED' } });
      }

      const c = await tx.commissioning.create({
        data: {
          clientId: body.clientId,
          bookingId: ref.id,
          engineerName: m.engineerName,
          engineerMobile: m.engineerMobile,
          deviceId: m.deviceId,
          appVersion: m.appVersion,
          startedAt: new Date(),
        },
      });
      await mobileAudit(req, { action: 'commissioning.start', entityType: 'commissioning', entityId: c.id, after: { bookingId: c.bookingId, clientId: c.clientId, status: c.status } }, tx);
      for (const old of superseded) {
        await mobileAudit(req, {
          action: 'commissioning.supersede',
          entityType: 'commissioning',
          entityId: old.id,
          before: { status: 'DRAFT', deviceId: old.deviceId, engineerName: old.engineerName, engineerMobile: old.engineerMobile },
          after: { status: 'CANCELLED', reason: 'SUPERSEDED', supersededById: c.id, by: { deviceId: m.deviceId, engineerName: m.engineerName, engineerMobile: m.engineerMobile } },
        }, tx);
      }
      return { status: 201, body: { id: c.id, status: c.status } };
    });
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    // Race: the same clientId was created by a parallel retry, or another device won the booking.
    const again = await prisma.commissioning.findUnique({ where: { clientId: body.clientId } });
    if (again) return replayStart(again, ref.id);
    throw new HttpError(409, 'BOOKING_NOT_READY', 'This booking cannot be commissioned now', { readiness: 'IN_PROGRESS_ELSEWHERE' });
  }
}

function replayStart(c: Commissioning, bookingId: string) {
  if (c.bookingId !== bookingId) throw new HttpError(409, 'CLIENT_ID_CONFLICT', 'This clientId is already used for another booking');
  return { status: 200, body: { id: c.id, status: c.status } };
}

// ---- Update (PATCH) ----

const volt = z.number().min(0).max(500);
const amp = z.number().min(0).max(100);
const short = (max = 100) => z.string().trim().max(max);

export const UpdateBody = z
  .object({
    chargerBleName: short().nullable(),
    chargerId: short().nullable(),
    chargerSerial: short(60).toUpperCase().nullable(),
    serialSource: z.enum(['BLE', 'MANUAL', 'BARCODE']).nullable(),
    sku: short(40).toUpperCase().nullable(),
    model: short(40).toUpperCase().nullable(),
    phase: z.enum(['SINGLE', 'THREE']).nullable(),
    firmwareVersion: short(60).nullable(),
    chargeBoxFirmware: short(60).nullable(),
    voltageL1: volt.nullable(),
    voltageL2: volt.nullable(),
    voltageL3: volt.nullable(),
    currentL1: amp.nullable(),
    currentL2: amp.nullable(),
    currentL3: amp.nullable(),
    chargerState: short(40).nullable(),
    errorCode: short(60).nullable(),
    warrantyStartDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), 'Invalid date').nullable(),
    wifiEnabled: z.boolean().nullable(),
    wifiSsid: short(64).nullable(),
    networkType: short(30).nullable(),
    rfidCards: z.array(short(40).min(1)).max(20),
    neVoltage: z.number().min(0).max(50).nullable(),
    rawReadings: z.record(z.unknown()).nullable(),
    gpsLat: z.number().min(-90).max(90).nullable(),
    gpsLng: z.number().min(-180).max(180).nullable(),
    // Report v2 (the app sends these only when /config says features.reportV2). Never a customer phone or email.
    customerEntered: z
      .object({
        name: short(120).nullable(),
        address: short(300).nullable(),
        city: short(80).nullable(),
        state: short(80).nullable(),
        pincode: z.string().regex(/^[1-9]\d{5}$/).nullable(),
        source: z.literal('ENGINEER'),
      })
      .strict()
      .nullable(),
    siteLocation: z
      .object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        accuracyM: z.number().min(0).max(100000),
        capturedAt: z.string().datetime({ offset: true }),
        address: short(300).nullable(),
        lowAccuracy: z.boolean(),
      })
      .strict()
      .nullable(),
    engineer: z
      .object({
        name: short(60),
        mobile: z.string().regex(/^[6-9]\d{9}$/),
        company: short(60).nullable(),
        employeeId: short(30).nullable(),
      })
      .strict()
      .nullable(),
    startedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .partial()
  .strict();
export type UpdateInput = z.infer<typeof UpdateBody>;

/**
 * Report v2 blocks -> columns. A block left out changes nothing; null clears it.
 * - customerEntered is stored on the commissioning only; the booking's customer is never touched.
 * - engineer: name and mobile stay what start stored from the headers. Company and employee ID are taken
 *   only when the block's mobile is the stored one; otherwise the block is ignored (no error).
 * - startedAt: the server's value stays, unless the app's is earlier and not in the future.
 */
function reportV2Data(c: Commissioning, b: Pick<UpdateInput, 'customerEntered' | 'siteLocation' | 'engineer' | 'startedAt'>, now = new Date()): Prisma.CommissioningUpdateInput {
  const data: Prisma.CommissioningUpdateInput = {};
  if (b.customerEntered !== undefined) data.customerEntered = b.customerEntered === null ? Prisma.DbNull : b.customerEntered;
  if (b.siteLocation !== undefined) {
    const s = b.siteLocation;
    data.siteLat = s?.lat ?? null;
    data.siteLng = s?.lng ?? null;
    data.siteAccuracyM = s?.accuracyM ?? null;
    data.siteCapturedAt = s ? new Date(s.capturedAt) : null;
    data.siteAddress = s?.address || null;
    data.siteLowAccuracy = s?.lowAccuracy ?? null;
  }
  if (b.engineer === null) {
    data.engineerCompany = null;
    data.engineerEmployeeId = null;
  } else if (b.engineer && b.engineer.mobile === c.engineerMobile) {
    data.engineerCompany = b.engineer.company || null;
    data.engineerEmployeeId = b.engineer.employeeId || null;
  }
  if (b.startedAt) {
    const app = new Date(b.startedAt);
    const server = c.startedAt ?? c.createdAt;
    if (app < server && app <= now) data.startedAt = app;
  }
  return data;
}

export async function updateCommissioning(req: Request, id: string, body: UpdateInput) {
  return prisma.$transaction(async (tx) => {
    const own = await loadOwn(tx, id, req.mobile!.deviceId, { draftOnly: true, lock: true });
    const { warrantyStartDate, rawReadings, customerEntered, siteLocation, engineer, startedAt, ...rest } = body;
    const c = await tx.commissioning.update({
      where: { id },
      data: {
        ...rest,
        ...(warrantyStartDate !== undefined ? { warrantyStartDate: warrantyStartDate ? new Date(`${warrantyStartDate}T00:00:00Z`) : null } : {}),
        ...(rawReadings !== undefined ? { rawReadings: rawReadings === null ? Prisma.DbNull : (rawReadings as Prisma.InputJsonObject) } : {}),
        ...reportV2Data(own, { customerEntered, siteLocation, engineer, startedAt }),
      },
    });
    await mobileAudit(req, { action: 'commissioning.update', entityType: 'commissioning', entityId: id, after: { fields: Object.keys(body) } }, tx);
    return { id: c.id, status: c.status, updatedAt: c.updatedAt.toISOString() };
  });
}

// ---- Photos ----

export const PhotoFields = z
  .object({
    type: z.enum(['EARTHING_PIT', 'INPUT_TERMINAL', 'SERIAL_PLATE', 'CHARGER_FRONT', 'OTHER']),
    sha256: z.string().trim().toLowerCase().regex(/^[0-9a-f]{64}$/, 'sha256 must be 64 hex characters'),
    capturedAt: z.string().datetime({ offset: true }).optional(),
    gpsLat: z.coerce.number().min(-90).max(90).optional(),
    gpsLng: z.coerce.number().min(-180).max(180).optional(),
    gpsAccuracyM: z.coerce.number().min(0).max(100000).optional(),
  })
  .strict();

const isJpeg = (b: Buffer) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

export async function uploadPhoto(req: Request, id: string, fields: z.infer<typeof PhotoFields>, file: { buffer: Buffer; mimetype: string }) {
  const deviceId = req.mobile!.deviceId;
  const c = await loadOwn(prisma, id, deviceId, { draftOnly: true });
  if (file.mimetype !== 'image/jpeg' || !isJpeg(file.buffer)) throw new HttpError(415, 'PHOTO_TYPE_NOT_ALLOWED', 'Only JPEG photos are allowed');
  const actual = createHash('sha256').update(file.buffer).digest('hex');
  if (actual !== fields.sha256) throw new HttpError(400, 'PHOTO_HASH_MISMATCH', 'The photo hash does not match the file', { expected: fields.sha256, actual });

  const relPath = `commissioning/${safeSegment(c.bookingId)}/${c.id}/${fields.type}_${randomUUID()}.jpg`;
  await saveFile(relPath, file.buffer);
  let oldFiles: string[] = [];
  try {
    const photo = await prisma.$transaction(async (tx) => {
      await loadOwn(tx, id, deviceId, { draftOnly: true, lock: true });
      const same = await tx.commissioningPhoto.findMany({ where: { commissioningId: id, type: fields.type } });
      if (fields.type === 'OTHER') {
        if (same.length >= MAX_OTHER_PHOTOS) throw new HttpError(409, 'PHOTO_LIMIT_REACHED', `At most ${MAX_OTHER_PHOTOS} OTHER photos`);
      } else if (same.length) {
        await tx.commissioningPhoto.deleteMany({ where: { id: { in: same.map((p) => p.id) } } });
        oldFiles = same.map((p) => p.filePath);
      }
      const p = await tx.commissioningPhoto.create({
        data: {
          commissioningId: id,
          type: fields.type,
          filePath: relPath,
          sha256: actual,
          sizeBytes: file.buffer.length,
          mime: 'image/jpeg',
          capturedAt: fields.capturedAt ? new Date(fields.capturedAt) : null,
          gpsLat: fields.gpsLat,
          gpsLng: fields.gpsLng,
          gpsAccuracyM: fields.gpsAccuracyM,
        },
      });
      await mobileAudit(
        req,
        { action: 'commissioning.photo_upload', entityType: 'commissioning', entityId: id, after: { photoId: p.id, type: p.type, sha256: actual, sizeBytes: p.sizeBytes, replaced: same.length && fields.type !== 'OTHER' ? same.map((x) => x.id) : [] } },
        tx,
      );
      return p;
    });
    await Promise.all(oldFiles.map((f) => deleteStored(f).catch(() => undefined)));
    return { id: photo.id, type: photo.type, sha256: photo.sha256, sizeBytes: photo.sizeBytes };
  } catch (e) {
    await deleteStored(relPath).catch(() => undefined);
    throw e;
  }
}

/** Booking IDs may contain "/", which must not create extra folders. */
export const safeSegment = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '-');

// ---- Submit ----

export type CheckResult = 'PASS' | 'WARNING' | 'NOT_MET' | 'INFO';
export type CheckItem = { key: string; label: string; result: CheckResult; value?: string | number | null; detail?: string };
export type Checks = { items: CheckItem[]; warnings: number; config: { voltageRange: { min: number; max: number }; neLimitV: number }; evaluatedAt: string };

const num = (d: Prisma.Decimal | null) => (d == null ? null : Number(d));

/** Required data and photos. Returns the list of missing items (empty when complete). */
export function findMissing(c: Commissioning, photoTypes: CommissioningPhotoType[], config: CommissioningConfig): string[] {
  const missing: string[] = [];
  const req: [keyof Commissioning, string][] = [
    ['chargerId', 'chargerId'],
    ['chargerSerial', 'chargerSerial'],
    ['serialSource', 'serialSource'],
    ['sku', 'sku'],
    ['model', 'model'],
    ['phase', 'phase'],
    ['firmwareVersion', 'firmwareVersion'],
    ['voltageL1', 'voltageL1'],
    ['currentL1', 'currentL1'],
    ['chargerState', 'chargerState'],
    ['warrantyStartDate', 'warrantyStartDate'],
    ['neVoltage', 'neVoltage'],
  ];
  if (c.phase === 'THREE') req.push(['voltageL2', 'voltageL2'], ['voltageL3', 'voltageL3'], ['currentL2', 'currentL2'], ['currentL3', 'currentL3']);
  for (const [k, name] of req) if (c[k] == null || c[k] === '') missing.push(name);
  for (const t of REQUIRED_PHOTOS(c.model)) if (!photoTypes.includes(t)) missing.push(`photo:${t}`);
  // Report v2: old app versions never send a site location, so it is required only once the feature is on.
  if (config.features.reportV2 && (c.siteLat == null || c.siteLng == null)) missing.push('siteLocation');
  if (c.chargerState && /^faulted$/i.test(c.chargerState.trim())) missing.push('chargerState:not_faulted');
  if (c.sku && c.model) {
    const sku = config.skus.find((s) => s.code === c.sku);
    if (!sku) missing.push('sku:unknown');
    else if (!sku.models.map((x) => x.toUpperCase()).includes(c.model.toUpperCase())) missing.push('sku:not_valid_for_model');
  }
  return missing;
}

/** Above this GPS accuracy the site location is marked LOW ACCURACY. */
export const SITE_ACCURACY_LIMIT_M = 50;

export function buildChecks(c: Commissioning, config: CommissioningConfig, duplicateSerialOf: string[], now = new Date()): Checks {
  const { min, max } = config.voltageRange;
  const items: CheckItem[] = [];
  const phases = c.phase === 'THREE' ? (['L1', 'L2', 'L3'] as const) : (['L1'] as const);
  for (const p of phases) {
    const v = num(c[`voltage${p}`]);
    items.push({ key: `voltage_${p.toLowerCase()}`, label: `Voltage ${p}`, value: v, result: v != null && v >= min && v <= max ? 'PASS' : 'WARNING', detail: `Expected ${min}-${max} V` });
  }
  const ne = num(c.neVoltage);
  items.push({ key: 'ne_voltage', label: 'N-E voltage', value: ne, result: ne != null && ne <= config.neLimitV ? 'PASS' : 'WARNING', detail: `Max ${config.neLimitV} V` });
  items.push({ key: 'charger_state', label: 'Charger state', value: c.chargerState, result: 'PASS' });
  items.push({ key: 'error_code', label: 'Charger error code', value: c.errorCode, result: !c.errorCode || /^(0|none|noerror)$/i.test(c.errorCode) ? 'PASS' : 'WARNING' });
  items.push({ key: 'serial_source', label: 'Serial source', value: c.serialSource, result: c.serialSource ? 'PASS' : 'WARNING', detail: c.serialSource ? SERIAL_SOURCE_TEXT[c.serialSource] : undefined });
  items.push({
    key: 'serial_unique',
    label: 'Serial not used on another completed commissioning',
    value: c.chargerSerial,
    result: duplicateSerialOf.length ? 'WARNING' : 'PASS',
    detail: duplicateSerialOf.length ? `Also on booking ${duplicateSerialOf.join(', ')}` : undefined,
  });
  // Site location (report v2): missing = not met, accuracy above 50 m = warning. Left out for old app versions.
  const hasSite = c.siteLat != null && c.siteLng != null;
  if (hasSite || config.features.reportV2) {
    const acc = num(c.siteAccuracyM);
    const low = c.siteLowAccuracy === true || (acc != null && acc > SITE_ACCURACY_LIMIT_M);
    items.push({
      key: 'site_location',
      label: 'Site location',
      value: hasSite && acc != null ? `±${Math.round(acc)} m` : null,
      result: !hasSite ? 'NOT_MET' : low ? 'WARNING' : 'PASS',
      detail: !hasSite ? 'Not captured' : low ? `Accuracy is above ${SITE_ACCURACY_LIMIT_M} m` : 'Captured',
    });
  }
  return { items, warnings: items.filter((i) => i.result === 'WARNING').length, config: { voltageRange: { min, max }, neLimitV: config.neLimitV }, evaluatedAt: now.toISOString() };
}

export async function submitCommissioning(req: Request, id: string) {
  const deviceId = req.mobile!.deviceId;
  const config = await getCommissioningConfig();
  const outcome = await prisma.$transaction(async (tx) => {
    const c = await loadOwn(tx, id, deviceId, { lock: true });
    if (c.status === 'SUBMITTED' || c.status === 'COMPLETED') return { kind: 'ok' as const, status: c.status }; // retried submit
    if (c.status !== 'DRAFT') throw new HttpError(409, 'NOT_DRAFT', `Only a DRAFT can be submitted (status is ${c.status})`, { status: c.status, ...(c.failureReason ? { failureReason: c.failureReason } : {}) });

    // 1. Readiness re-check (kit refunded since start -> FAILED).
    const { readiness, kitStatus } = await readinessInTx(tx, c.bookingId, deviceId);
    if (kitStatus !== 'INITIATE_INSTALLATION' || readiness !== 'READY') {
      // Why it can no longer be commissioned: cancelled booking, site not ready (NG), or the kit refunded.
      const failureReason = readiness === 'BOOKING_CANCELLED' || readiness === 'SITE_NOT_READY' ? readiness : 'KIT_REFUNDED';
      await tx.commissioning.update({ where: { id }, data: { status: 'FAILED', failureReason } });
      await mobileAudit(req, { action: 'commissioning.fail', entityType: 'commissioning', entityId: id, after: { status: 'FAILED', failureReason, readiness } }, tx);
      return { kind: 'not_ready' as const, readiness };
    }

    // 2. Server-side validation.
    const photos = await tx.commissioningPhoto.findMany({ where: { commissioningId: id }, select: { type: true } });
    const missing = findMissing(c, photos.map((p) => p.type), config);
    if (missing.length) throw new HttpError(422, 'INCOMPLETE', 'Some required data or photos are missing', { missing });

    // 3 + 4. Checks, with a non-blocking duplicate-serial warning.
    const dups = await tx.commissioning.findMany({ where: { chargerSerial: c.chargerSerial, status: 'COMPLETED', id: { not: id } }, select: { id: true, booking: { select: { oemBookingId: true } } } });
    const checks = buildChecks(c, config, dups.map((d) => d.booking.oemBookingId));
    if (dups.length) {
      await mobileAudit(req, { action: 'commissioning.duplicate_serial', entityType: 'commissioning', entityId: id, after: { chargerSerial: c.chargerSerial, otherCommissionings: dups.map((d) => d.id) } }, tx);
    }

    // 5. SUBMITTED + report job (committed together).
    await tx.commissioning.update({ where: { id }, data: { status: 'SUBMITTED', submittedAt: new Date(), checks: checks as unknown as Prisma.InputJsonObject } });
    await enqueueJob(tx, 'COMMISSIONING_REPORT', id);
    await mobileAudit(req, { action: 'commissioning.submit', entityType: 'commissioning', entityId: id, after: { status: 'SUBMITTED', warnings: checks.warnings } }, tx);
    return { kind: 'ok' as const, status: 'SUBMITTED' as const };
  });
  // Thrown after commit so the FAILED status is saved.
  if (outcome.kind === 'not_ready') throw new HttpError(409, 'BOOKING_NOT_READY', 'The installation kit is no longer paid', { readiness: outcome.readiness });
  return { status: outcome.status };
}

// ---- Status, cancel, release ----

export async function getStatus(req: Request, id: string) {
  const c = await loadOwn(prisma, id, req.mobile!.deviceId);
  return { id: c.id, status: c.status, reportNumber: c.reportNumber, failureReason: c.failureReason, completedAt: c.completedAt?.toISOString() ?? null };
}

export async function cancelCommissioning(req: Request, id: string) {
  return prisma.$transaction(async (tx) => {
    await loadOwn(tx, id, req.mobile!.deviceId, { draftOnly: true, lock: true });
    await tx.commissioning.update({ where: { id }, data: { status: 'CANCELLED' } });
    await mobileAudit(req, { action: 'commissioning.cancel', entityType: 'commissioning', entityId: id, before: { status: 'DRAFT' }, after: { status: 'CANCELLED' } }, tx);
    return { id, status: 'CANCELLED' as const };
  });
}

/** Staff action: release a stuck DRAFT so another device can start (unblocks IN_PROGRESS_ELSEWHERE). */
export async function releaseDraft(id: string, actor: { id: string; role: Prisma.AuditLogCreateInput['actorRole'] }, ip: string | null, reason?: string) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM commissionings WHERE id = ${id}::uuid FOR UPDATE`;
    const c = await tx.commissioning.findUnique({ where: { id } });
    if (!c) throw new HttpError(404, 'COMMISSIONING_NOT_FOUND', 'Commissioning not found');
    if (c.status !== 'DRAFT') throw new HttpError(409, 'NOT_DRAFT', `Only a DRAFT can be released (status is ${c.status})`);
    await tx.commissioning.update({ where: { id }, data: { status: 'CANCELLED', failureReason: 'RELEASED_BY_STAFF' } });
    await tx.auditLog.create({
      data: { actorId: actor.id, actorRole: actor.role, action: 'commissioning.release', entityType: 'commissioning', entityId: id, before: { status: 'DRAFT', deviceId: c.deviceId, engineerName: c.engineerName }, after: { status: 'CANCELLED', reason: reason ?? null }, ip },
    });
    return { id, status: 'CANCELLED' as const };
  });
}

/** Report download rule for the app: same device, or any device when the booking lookup says ALREADY_COMMISSIONED. */
export async function reportForDevice(id: string, deviceId: string) {
  const c = await prisma.commissioning.findUnique({ where: { id }, include: { booking: { select: { oemBookingId: true } } } });
  if (!c) throw new HttpError(404, 'COMMISSIONING_NOT_FOUND', 'Commissioning not found');
  if (c.deviceId.toLowerCase() !== deviceId.toLowerCase()) {
    const stages = await prisma.bookingStage.findMany({ where: { bookingId: c.bookingId }, select: { stage: true, status: true } });
    const others = await prisma.commissioning.findMany({ where: { bookingId: c.bookingId }, select: { status: true, deviceId: true } });
    const readiness = computeReadiness({ surveyStatus: stages.find((s) => s.stage === 'SURVEY')?.status ?? null, kitStatus: stages.find((s) => s.stage === 'INSTALLATION_KIT')?.status ?? null, commissionings: others, deviceId });
    if (readiness !== 'ALREADY_COMMISSIONED') throw new HttpError(403, 'NOT_YOUR_COMMISSIONING', 'This commissioning was started on another device');
  }
  if (c.status !== 'COMPLETED' || !c.reportPdfPath) throw new HttpError(409, 'REPORT_NOT_READY', 'The report is not ready yet', { status: c.status });
  return c;
}

export const reportFileName = (bookingId: string) => `${safeSegment(bookingId)}_commissioning_report.pdf`;
