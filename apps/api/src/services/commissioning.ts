import type { BookingStatus, CommissioningStatus, SiteReadinessStatus, StageStatus } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { resolveBooking } from './bookingRef.js';
import { HttpError } from '../lib/errors.js';
import { DEFAULT_COMMISSIONING_CONFIG, getSettings } from './settingsStore.js';

export const COMMISSIONING_CONFIG_KEY = 'commissioning_config';

/** Statuses that block a second commissioning on the same booking (matches the partial unique index). */
export const ACTIVE_COMMISSIONING_STATUSES: CommissioningStatus[] = ['DRAFT', 'SUBMITTED', 'COMPLETED'];

/** OEM booking ID, public ID (BK-…) or partner case ID (which may also contain a dot). */
export const BOOKING_ID_RE = /^[A-Z0-9\-/_.]{1,40}$/;

/** Uppercases the ID and checks the format. Throws 400 INVALID_BOOKING_ID. */
export function normaliseBookingId(raw: string): string {
  const id = raw.trim().toUpperCase();
  if (!BOOKING_ID_RE.test(id)) throw new HttpError(400, 'INVALID_BOOKING_ID', 'Booking ID format is invalid');
  return id;
}

export type Readiness = 'READY' | 'SURVEY_PENDING' | 'KIT_PENDING' | 'ALREADY_COMMISSIONED' | 'IN_PROGRESS_ELSEWHERE' | 'BOOKING_CANCELLED' | 'SITE_NOT_READY';
export const READINESS_VALUES = ['READY', 'SURVEY_PENDING', 'KIT_PENDING', 'ALREADY_COMMISSIONED', 'IN_PROGRESS_ELSEWHERE', 'BOOKING_CANCELLED', 'SITE_NOT_READY'] as const;

export type ReadinessInput = {
  surveyStatus: StageStatus | null;
  kitStatus: StageStatus | null;
  /** Commissionings of this booking (any status). */
  commissionings: { status: CommissioningStatus; deviceId: string }[];
  /** Device asking. */
  deviceId: string;
  /** CANCELLED (e.g. by Tata Power) blocks commissioning. */
  bookingStatus?: BookingStatus;
  /** Latest partner site readiness; NG blocks commissioning until an OK arrives. Null = never sent. */
  siteReadiness?: SiteReadinessStatus | null;
};

/**
 * Pure readiness rule for the mobile app. Only READY lets the engineer start or continue
 * (a DRAFT/SUBMITTED from the same device also gives READY, so they can resume).
 */
export function computeReadiness(i: ReadinessInput): Readiness {
  if (i.bookingStatus === 'CANCELLED') return 'BOOKING_CANCELLED';
  if (!i.surveyStatus || i.surveyStatus === 'PAUSE') return 'SURVEY_PENDING';
  if (i.kitStatus !== 'INITIATE_INSTALLATION') return 'KIT_PENDING';
  if (i.commissionings.some((c) => c.status === 'COMPLETED')) return 'ALREADY_COMMISSIONED';
  if (i.siteReadiness === 'NG') return 'SITE_NOT_READY';
  const device = i.deviceId.toLowerCase();
  if (i.commissionings.some((c) => (c.status === 'DRAFT' || c.status === 'SUBMITTED') && c.deviceId.toLowerCase() !== device)) {
    return 'IN_PROGRESS_ELSEWHERE';
  }
  return 'READY';
}

// ---- Booking lookup (slim, no phone/email/money) ----

export const BookingLookupResponse = z
  .object({
    bookingId: z.string(),
    dealerName: z.string(),
    carModel: z.string().nullable(),
    customer: z
      .object({
        name: z.string().nullable(),
        address: z.string().nullable(),
        city: z.string().nullable(),
        state: z.string().nullable(),
        pincode: z.string().nullable(),
      })
      .strict(),
    /** Partner (Tata Power) case ID and expected car delivery date (YYYY-MM-DD). */
    caseId: z.string().nullable(),
    expectedDeliveryDate: z.string().nullable(),
    /** Latest site readiness from the partner (null = never sent). */
    siteReadiness: z
      .object({ status: z.enum(['OK', 'NG']), at: z.string().nullable(), comments: z.string().nullable() })
      .strict()
      .nullable(),
    kitPaidAt: z.string().nullable(),
    readiness: z.enum(READINESS_VALUES),
    existingCommissioning: z
      .object({
        id: z.string(),
        status: z.enum(['DRAFT', 'SUBMITTED', 'COMPLETED', 'FAILED', 'CANCELLED']),
        startedAt: z.string(),
        completedAt: z.string().nullable(),
        engineerName: z.string(),
        reportNumber: z.string().nullable(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type BookingLookup = z.infer<typeof BookingLookupResponse>;

/**
 * What the engineer typed: the OEM booking ID, the public ID (BK-…) or the partner case ID (Tata Power engineers
 * know the case). Booking IDs win; a case ID is matched without regard to letter case. 404 BOOKING_NOT_FOUND.
 */
export async function resolveMobileBooking(input: string) {
  try {
    return await resolveBooking(input);
  } catch (e) {
    if (!(e instanceof HttpError) || e.status !== 404) throw e;
  }
  const rows = await prisma.booking.findMany({ where: { caseId: { equals: input, mode: 'insensitive' } }, select: { id: true, publicId: true, oemBookingId: true, oemId: true }, take: 2 });
  if (rows.length === 0) throw new HttpError(404, 'BOOKING_NOT_FOUND', 'No booking with this ID');
  if (rows.length > 1) throw new HttpError(409, 'AMBIGUOUS_BOOKING_ID', 'This case ID exists for more than one OEM. Use the booking ID.');
  return rows[0];
}

/** `bookingId` is what the app sends: the OEM booking ID (or the public_id). The response echoes the OEM booking ID. */
export async function lookupBookingForMobile(bookingId: string, deviceId: string): Promise<BookingLookup> {
  const ref = await resolveMobileBooking(bookingId);
  const b = await prisma.booking.findUnique({
    where: { id: ref.id },
    select: {
      oemBookingId: true,
      caseId: true,
      expectedDeliveryDate: true,
      status: true,
      siteReadinessStatus: true,
      siteReadinessAt: true,
      siteReadinessComments: true,
      carModel: true,
      customerName: true,
      address: true,
      city: true,
      state: true,
      pincode: true,
      dealer: { select: { name: true } },
      stages: { select: { stage: true, status: true, paidAt: true } },
      commissionings: {
        select: { id: true, status: true, deviceId: true, startedAt: true, completedAt: true, engineerName: true, reportNumber: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      },
    },
  });
  if (!b) throw new HttpError(404, 'BOOKING_NOT_FOUND', 'No booking with this ID');

  const survey = b.stages.find((s) => s.stage === 'SURVEY');
  const kit = b.stages.find((s) => s.stage === 'INSTALLATION_KIT');
  const readiness = computeReadiness({ surveyStatus: survey?.status ?? null, kitStatus: kit?.status ?? null, commissionings: b.commissionings, deviceId, bookingStatus: b.status, siteReadiness: b.siteReadinessStatus });
  // At most one active row exists (partial unique index); fall back to null when there is none.
  const active = b.commissionings.find((c) => ACTIVE_COMMISSIONING_STATUSES.includes(c.status));

  return BookingLookupResponse.parse({
    bookingId: b.oemBookingId,
    dealerName: b.dealer.name,
    carModel: b.carModel,
    customer: { name: b.customerName, address: b.address, city: b.city, state: b.state, pincode: b.pincode },
    caseId: b.caseId,
    expectedDeliveryDate: b.expectedDeliveryDate ? b.expectedDeliveryDate.toISOString().slice(0, 10) : null,
    siteReadiness: b.siteReadinessStatus
      ? { status: b.siteReadinessStatus, at: b.siteReadinessAt?.toISOString() ?? null, comments: b.siteReadinessComments }
      : null,
    kitPaidAt: kit?.paidAt?.toISOString() ?? null,
    readiness,
    existingCommissioning: active
      ? { id: active.id, status: active.status, startedAt: (active.startedAt ?? active.createdAt).toISOString(), completedAt: active.completedAt?.toISOString() ?? null, engineerName: active.engineerName, reportNumber: active.reportNumber }
      : null,
  });
}

// ---- Config (Settings key commissioning_config) ----

export const CommissioningConfigSchema = z
  .object({
    minAppVersion: z.string().trim().regex(/^\d+\.\d+\.\d+$/, 'Use x.y.z'),
    voltageRange: z.object({ min: z.number().positive(), max: z.number().positive() }).strict().refine((r) => r.min < r.max, 'min must be below max'),
    neLimitV: z.number().positive().max(50),
    skus: z
      .array(
        z
          .object({
            code: z.string().trim().regex(/^[A-Z0-9-]{1,40}$/),
            label: z.string().trim().min(1).max(100),
            models: z.array(z.string().trim().regex(/^[A-Z0-9_-]{1,40}$/)).min(1).max(20),
          })
          .strict(),
      )
      .min(1)
      .max(100)
      .refine((s) => new Set(s.map((x) => x.code)).size === s.length, 'SKU codes must be unique'),
    photoRules: z.object({ maxBytes: z.number().int().positive().max(20 * 1024 * 1024) }).strict(),
    /**
     * reportV2: the app sends customerEntered, siteLocation, engineer and startedAt in the PATCH only when this is
     * true, and submit then needs a site location. A config saved before this field existed reads as false.
     */
    features: z.object({ reportV2: z.boolean() }).strict().default({ reportV2: false }),
  })
  .strict();
export type CommissioningConfig = z.infer<typeof CommissioningConfigSchema>;

/** Saved config, or the defaults when the row is missing or invalid. */
export async function getCommissioningConfig(): Promise<CommissioningConfig> {
  const { [COMMISSIONING_CONFIG_KEY]: value } = await getSettings([COMMISSIONING_CONFIG_KEY]);
  const parsed = CommissioningConfigSchema.safeParse(value);
  return parsed.success ? parsed.data : CommissioningConfigSchema.parse(DEFAULT_COMMISSIONING_CONFIG);
}
