import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import type { PartnerActor } from '../partner/auth.js';
import { istIso, PartnerDate, PartnerDateTime } from '../partner/dates.js';
import { createBookingTx } from './bookingCreate.js';
import { cancelRequestTx, createPaymentRequest, lockStages } from './paymentRequests.js';
import { refundableBalance, requestRefund } from './refunds.js';
import { enqueueJob } from './jobs.js';

/* ---------- shared ---------- */

const CASE_RE = /^[A-Za-z0-9][A-Za-z0-9/_.-]*$/;
export const CaseIdParam = z.object({ caseId: z.string().trim().min(1).max(40).regex(CASE_RE, 'Invalid case ID') });

const optText = (max: number) => z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().trim().max(max).optional());

/** The partner's actor for services: the client's service user (OPERATIONS role). */
export const partnerActor = (p: PartnerActor) => ({ id: p.serviceUserId, role: 'OPERATIONS' as const });

/** The OEM of the call: the client's only OEM, or `oem` (code) when the client has several. */
async function oemFor(p: PartnerActor, oemCode?: string) {
  if (!oemCode) {
    if (p.oemIds.length === 1) return p.oemIds[0];
    throw new HttpError(400, 'VALIDATION_ERROR', 'Send "oem" (OEM code): this API key works for several OEMs', { oem: ['Required'] });
  }
  const oem = await prisma.oem.findUnique({ where: { code: oemCode.trim().toUpperCase() }, select: { id: true } });
  if (!oem || !p.oemIds.includes(oem.id)) throw new HttpError(422, 'UNKNOWN_OEM', `OEM ${oemCode} is not enabled for this API key`);
  return oem.id;
}

/** The booking of a case, only within the client's OEMs. */
export async function findCase(p: PartnerActor, caseId: string) {
  const rows = await prisma.booking.findMany({ where: { caseId, oemId: { in: p.oemIds } }, select: { id: true, publicId: true, oemBookingId: true, caseId: true, oemId: true, status: true } });
  if (rows.length === 0) throw new HttpError(404, 'CASE_NOT_FOUND', `Case ${caseId} was never received. Send the booking first (POST /bookings).`);
  if (rows.length > 1) throw new HttpError(409, 'AMBIGUOUS_CASE_ID', `Case ${caseId} exists under more than one OEM`);
  return rows[0];
}

/* ---------- 1. create booking ---------- */

export const PartnerBookingBody = z
  .object({
    case_id: z.string().trim().min(1, 'Required').max(40).regex(CASE_RE, 'Use letters, numbers, - / _ . only'),
    booking_id: z
      .string()
      .trim()
      .min(1, 'Required')
      .max(40)
      .regex(/^[A-Za-z0-9][A-Za-z0-9/_-]*$/, 'Use letters, numbers, - / _ only')
      .transform((v) => v.toUpperCase()),
    oem: optText(20),
    booked_at: PartnerDateTime.optional(),
    expected_delivery_date: PartnerDate.optional(),
    dealer: z.object({ code: z.string().trim().min(1, 'Required').max(40), name: optText(160) }).strict(),
    car_model: optText(120),
    charger_model: z.string().trim().min(1, 'Required').max(60),
    customer: z
      .object({
        name: optText(120),
        phone: optText(20),
        email: optText(254),
        address: optText(500),
        city: optText(80),
        state: optText(80),
        pincode: optText(6),
      })
      .strict()
      .optional(),
    remarks: optText(1000),
  })
  .strict();
export type PartnerBookingInput = z.infer<typeof PartnerBookingBody>;

/** Phone: +91 / 0 prefixes accepted; stored as 10 digits. */
function phone10(v?: string) {
  if (!v) return null;
  let d = v.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (!/^[6-9]\d{9}$/.test(d)) throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid request', { 'customer.phone': ['Enter a valid 10-digit Indian mobile number'] });
  return d;
}
function email(v?: string) {
  if (!v) return null;
  const e = v.toLowerCase();
  if (!z.string().email().safeParse(e).success) throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid request', { 'customer.email': ['Enter a valid email'] });
  return e;
}
function pincode(v?: string) {
  if (!v) return null;
  if (!/^[1-9]\d{5}$/.test(v)) throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid request', { 'customer.pincode': ['Pincode must be 6 digits'] });
  return v;
}

type CaseView = { id: string; publicId: string; oemBookingId: string; caseId: string | null };

async function surveyView(bookingId: string) {
  const r = await prisma.paymentRequest.findFirst({
    where: { bookingStage: { bookingId, stage: 'SURVEY' } },
    orderBy: { createdAt: 'desc' },
    select: { status: true },
  });
  return { status: r?.status ?? 'NOT_SENT' };
}

function bookingResponse(result: string, b: CaseView, survey: { status: string; message?: string }, at: Date) {
  return {
    result,
    case_id: b.caseId,
    booking_id: b.oemBookingId,
    brightblu_id: b.publicId,
    survey_payment: survey,
    received_at: istIso(at),
  };
}

/**
 * POST /bookings. Same case again with the same booking ID, dealer and charger → 200 ALREADY_EXISTS (nothing changes);
 * with other values → 409 CASE_CONFLICT. A new booking gets the Survey payment request right away (quote + link +
 * email to the dealer); if that fails (Zoho, dealer email…), the booking is still stored and staff retry the request.
 */
export async function createPartnerBooking(p: PartnerActor, input: PartnerBookingInput, ip?: string | null) {
  const now = new Date();
  const oemId = await oemFor(p, input.oem);
  const actor = partnerActor(p);

  const existing = await prisma.booking.findUnique({
    where: { oemId_caseId: { oemId, caseId: input.case_id } },
    include: { dealer: { select: { dealerCode: true } }, chargerSku: { select: { skuCode: true } } },
  });
  if (existing) {
    const diff: Record<string, { stored: string; received: string }> = {};
    if (existing.oemBookingId !== input.booking_id) diff.booking_id = { stored: existing.oemBookingId, received: input.booking_id };
    if (existing.dealer.dealerCode.toUpperCase() !== input.dealer.code.toUpperCase()) diff['dealer.code'] = { stored: existing.dealer.dealerCode, received: input.dealer.code };
    if (existing.chargerSku.skuCode !== input.charger_model.toUpperCase()) diff.charger_model = { stored: existing.chargerSku.skuCode, received: input.charger_model };
    if (Object.keys(diff).length > 0) throw new HttpError(409, 'CASE_CONFLICT', `Case ${input.case_id} was already received with different values`, diff);
    return { status: 200, body: bookingResponse('ALREADY_EXISTS', existing, await surveyView(existing.id), now) };
  }

  const dealer = await prisma.dealer.findFirst({ where: { oemId, dealerCode: { equals: input.dealer.code, mode: 'insensitive' } }, select: { id: true, active: true, dealerCode: true } });
  if (!dealer) throw new HttpError(422, 'UNKNOWN_DEALER', `Dealer code ${input.dealer.code} is not in the dealer master`, { 'dealer.code': input.dealer.code });
  if (!dealer.active) throw new HttpError(422, 'DEALER_INACTIVE', `Dealer ${dealer.dealerCode} is inactive`, { 'dealer.code': dealer.dealerCode });

  const c = input.customer ?? {};
  const fields = {
    caseId: input.case_id,
    expectedDeliveryDate: input.expected_delivery_date ?? null,
    carModel: input.car_model ?? null,
    customerName: c.name ?? null,
    phone: phone10(c.phone),
    email: email(c.email),
    address: c.address ?? null,
    city: c.city ?? null,
    state: c.state ?? null,
    pincode: pincode(c.pincode),
    remarks: input.remarks ?? null,
  };

  let created: CaseView;
  try {
    created = await prisma.$transaction(async (tx) => {
      const b = await createBookingTx(
        tx,
        { oemId, oemBookingId: input.booking_id, dealerId: dealer.id, chargerSku: input.charger_model, fields },
        { actorId: actor.id, actorRole: actor.role, actorType: 'API_CLIENT', ip, source: 'API', apiClientId: p.clientId },
      );
      await tx.auditLog.create({
        data: {
          actorId: actor.id,
          actorRole: actor.role,
          actorType: 'API_CLIENT',
          action: 'PARTNER_BOOKING_RECEIVED',
          entityType: 'booking',
          entityId: b.id,
          after: { apiClient: p.clientName, caseId: input.case_id, bookingId: input.booking_id, bookedAt: input.booked_at?.toISOString() ?? null, dealerName: input.dealer.name ?? null },
          ip: ip ?? null,
        },
      });
      return b;
    });
  } catch (e) {
    if (e instanceof HttpError && (e.code === 'UNKNOWN_SKU' || e.code === 'INACTIVE_SKU' || e.code === 'SKU_NOT_FOR_OEM')) {
      throw new HttpError(422, 'UNKNOWN_CHARGER_MODEL', `Charger model ${input.charger_model} is not known or not enabled for this OEM`, { charger_model: input.charger_model });
    }
    if (e instanceof HttpError && e.code === 'DUPLICATE_BOOKING') throw new HttpError(409, 'DUPLICATE_BOOKING_ID', `Booking ID ${input.booking_id} already exists under another case`, e.details);
    if (e instanceof HttpError && e.code === 'OEM_NOT_ACTIVE') throw new HttpError(422, 'OEM_NOT_ACTIVE', e.message);
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      // Two calls for the same case at the same moment: the first one won.
      const again = await prisma.booking.findUnique({ where: { oemId_caseId: { oemId, caseId: input.case_id } } });
      if (again) return { status: 200, body: bookingResponse('ALREADY_EXISTS', again, await surveyView(again.id), now) };
      throw new HttpError(409, 'DUPLICATE_BOOKING_ID', `Booking ID ${input.booking_id} already exists under another case`);
    }
    throw e;
  }

  // Survey payment request: quote + link + email to the dealer. Never fails the call.
  let survey: { status: string; message?: string };
  try {
    const r = await createPaymentRequest({ bookingId: created.id, stage: 'SURVEY', channel: 'RAZORPAY_LINK', actor, ip });
    survey = { status: r.status };
  } catch (e) {
    const message = e instanceof HttpError ? `${e.code}: ${e.message}` : 'Unexpected error';
    survey = { status: 'NOT_SENT', message: 'BrightBlu will send the survey payment request' };
    await audit({ actorId: actor.id, actorRole: actor.role, actorType: 'API_CLIENT', action: 'PARTNER_SURVEY_REQUEST_FAILED', entityType: 'booking', entityId: created.id, after: { error: message }, ip });
  }
  return { status: 201, body: bookingResponse('CREATED', created, survey, now) };
}

/* ---------- Kit request after site readiness OK ---------- */

const OPEN = ['CREATED', 'SENT', 'FAILED_QUOTE', 'FAILED_LINK'] as const;

/**
 * Sends the Installation Kit payment request when the site is ready (OK) and the Survey is paid. Called on a site
 * readiness OK and, through job AUTO_KIT_REQUEST, when the Survey gets paid later. Safe to repeat: an open or paid
 * Kit request is left alone. Returns what happened (for the API response).
 */
export async function autoKitRequest(bookingId: string, actor: { id: string; role: 'OPERATIONS' } | null, ip?: string | null): Promise<{ status: string; message?: string }> {
  const b = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: { status: true, siteReadinessStatus: true, apiClient: { select: { serviceUserId: true } }, stages: { select: { stage: true, status: true, paidAt: true, paymentRequests: { select: { status: true } } } } },
  });
  if (!b) return { status: 'NOT_SENT', message: 'Booking not found' };
  if (b.status === 'CANCELLED') return { status: 'NOT_SENT', message: 'Booking cancelled' };
  if (b.siteReadinessStatus !== 'OK') return { status: 'NOT_SENT', message: 'Site not ready' };
  const survey = b.stages.find((s) => s.stage === 'SURVEY');
  const kit = b.stages.find((s) => s.stage === 'INSTALLATION_KIT');
  if (kit?.paidAt) return { status: 'PAID' };
  const open = kit?.paymentRequests.find((r) => (OPEN as readonly string[]).includes(r.status));
  if (open) return { status: open.status === 'SENT' ? 'SENT' : open.status };
  if (!survey?.paidAt) return { status: 'WAITING_FOR_SURVEY_PAYMENT' };

  const who = actor ?? (b.apiClient?.serviceUserId ? { id: b.apiClient.serviceUserId, role: 'OPERATIONS' as const } : null);
  try {
    const r = await createPaymentRequest({ bookingId, stage: 'INSTALLATION_KIT', channel: 'RAZORPAY_LINK', actor: who, ip });
    return { status: r.status };
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
    await audit({ actorId: who?.id ?? null, actorRole: who?.role ?? null, actorType: who ? 'API_CLIENT' : null, action: 'AUTO_KIT_REQUEST_FAILED', entityType: 'booking', entityId: bookingId, after: { error: `${e.code}: ${e.message}` }, ip });
    return { status: 'NOT_SENT', message: 'BrightBlu will send the installation kit payment request' };
  }
}

/* ---------- 2. site readiness ---------- */

export const SiteReadinessBody = z
  .object({
    site_readiness_status: z.preprocess((v) => (typeof v === 'string' ? v.trim().toUpperCase() : v), z.enum(['OK', 'NG'], { errorMap: () => ({ message: 'Use OK or NG' }) })),
    site_readiness_datetime: PartnerDateTime,
    site_readiness_comments: optText(1000),
  })
  .strict();
export type SiteReadinessInput = z.infer<typeof SiteReadinessBody>;

/**
 * POST /cases/:caseId/site-readiness. Stores the latest status (OK / NG), time and comments (each call audited).
 * OK → the Kit payment request goes to the dealer now (Survey paid) or as soon as the Survey is paid.
 */
export async function recordSiteReadiness(p: PartnerActor, caseId: string, input: SiteReadinessInput, ip?: string | null) {
  const now = new Date();
  const c = await findCase(p, caseId);
  if (c.status === 'CANCELLED') throw new HttpError(409, 'CASE_CANCELLED', `Case ${caseId} is cancelled`);
  const actor = partnerActor(p);
  const comments = input.site_readiness_comments ?? null;

  const same = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${c.id}::uuid FOR UPDATE`;
    const cur = await tx.booking.findUniqueOrThrow({ where: { id: c.id }, select: { siteReadinessStatus: true, siteReadinessAt: true, siteReadinessComments: true } });
    const unchanged = cur.siteReadinessStatus === input.site_readiness_status && cur.siteReadinessAt?.getTime() === input.site_readiness_datetime.getTime() && (cur.siteReadinessComments ?? null) === comments;
    if (unchanged) return true;
    await tx.booking.update({
      where: { id: c.id },
      data: { siteReadinessStatus: input.site_readiness_status, siteReadinessAt: input.site_readiness_datetime, siteReadinessComments: comments, siteReadinessReceivedAt: now },
    });
    await tx.auditLog.create({
      data: {
        actorId: actor.id,
        actorRole: actor.role,
        actorType: 'API_CLIENT',
        action: 'SITE_READINESS_RECEIVED',
        entityType: 'booking',
        entityId: c.id,
        before: { status: cur.siteReadinessStatus, at: cur.siteReadinessAt?.toISOString() ?? null, comments: cur.siteReadinessComments },
        after: { status: input.site_readiness_status, at: input.site_readiness_datetime.toISOString(), comments, apiClient: p.clientName },
        ip: ip ?? null,
      },
    });
    return false;
  });

  const kit = input.site_readiness_status === 'OK' ? await autoKitRequest(c.id, actor, ip) : { status: 'NOT_SENT', message: 'Site not ready (NG)' };
  return {
    result: same ? 'ALREADY_RECORDED' : 'RECORDED',
    case_id: c.caseId,
    booking_id: c.oemBookingId,
    brightblu_id: c.publicId,
    site_readiness_status: input.site_readiness_status,
    kit_payment: kit,
    received_at: istIso(now),
  };
}

/* ---------- 3. case status (cancel) ---------- */

export const CaseStatusBody = z
  .object({
    status: z.preprocess((v) => (typeof v === 'string' ? v.trim().toUpperCase() : v), z.enum(['CANCELLED'], { errorMap: () => ({ message: 'Only CANCELLED is supported' }) })),
    cancelled_at: PartnerDateTime.optional(),
    reason: optText(500),
  })
  .strict();
export type CaseStatusInput = z.infer<typeof CaseStatusBody>;

/**
 * POST /cases/:caseId/status with CANCELLED. In one transaction: the booking is CANCELLED (no new requests),
 * every open payment request is cancelled (the dealer gets the "link cancelled" email with the reason when the
 * request was emailed). Then every paid stage gets a full refund request for Manager / Admin approval.
 */
export async function cancelCase(p: PartnerActor, caseId: string, input: CaseStatusInput, ip?: string | null) {
  const now = new Date();
  const c = await findCase(p, caseId);
  const actor = partnerActor(p);
  const reason = input.reason ?? 'Cancelled by Tata Power';
  const base = { case_id: c.caseId, booking_id: c.oemBookingId, brightblu_id: c.publicId };

  const tx = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${c.id}::uuid FOR UPDATE`;
    await lockStages(tx, c.id);
    const b = await tx.booking.findUniqueOrThrow({ where: { id: c.id }, select: { status: true } });
    if (b.status === 'CANCELLED') return { already: true, cancelled: [] as { stage: string }[] };
    await tx.booking.update({ where: { id: c.id }, data: { status: 'CANCELLED', cancelledAt: input.cancelled_at ?? now, cancelReason: reason, cancelledById: actor.id } });
    await tx.auditLog.create({
      data: { actorId: actor.id, actorRole: actor.role, actorType: 'API_CLIENT', action: 'BOOKING_CANCELLED', entityType: 'booking', entityId: c.id, before: { status: 'ACTIVE' }, after: { status: 'CANCELLED', reason, cancelledAt: (input.cancelled_at ?? now).toISOString(), apiClient: p.clientName }, ip: ip ?? null },
    });
    const open = await tx.paymentRequest.findMany({
      where: { bookingStage: { bookingId: c.id }, status: { in: [...OPEN] } },
      select: { id: true, sendCount: true, bookingStage: { select: { stage: true } } },
    });
    for (const r of open) {
      await cancelRequestTx(tx, r.id, reason, actor, ip);
      await tx.paymentRequest.update({ where: { id: r.id }, data: { cancelReasonInEmail: true } });
      if (r.sendCount > 0) await enqueueJob(tx, 'SEND_CANCEL_NOTICE', r.id);
    }
    return { already: false, cancelled: open.map((r) => ({ stage: r.bookingStage.stage })) };
  });
  if (tx.already) return { status: 200, body: { result: 'ALREADY_CANCELLED', ...base, received_at: istIso(now) } };

  // Paid stages: one full refund request per allocation with money left, for approval (maker-checker).
  const allocations = await prisma.paymentAllocation.findMany({
    where: { bookingStage: { bookingId: c.id }, payment: { status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED'] } } },
    select: { id: true, paymentId: true, bookingStage: { select: { stage: true } } },
  });
  const refunds: { stage: string; status: string; amount?: number }[] = [];
  for (const a of allocations) {
    const balance = await refundableBalance(a.paymentId, a.id);
    if (balance <= 0) continue;
    try {
      await requestRefund(a.paymentId, balance, `Booking cancelled: ${reason}`, actor, ip, a.id);
      refunds.push({ stage: a.bookingStage.stage, status: 'REFUND_REQUESTED', amount: balance / 100 });
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      await audit({ actorId: actor.id, actorRole: actor.role, actorType: 'API_CLIENT', action: 'CANCEL_REFUND_REQUEST_FAILED', entityType: 'booking', entityId: c.id, after: { allocationId: a.id, error: `${e.code}: ${e.message}` }, ip });
      refunds.push({ stage: a.bookingStage.stage, status: 'REFUND_NOT_REQUESTED' });
    }
  }

  return {
    status: 200,
    body: {
      result: 'CANCELLED',
      ...base,
      payment_links_cancelled: tx.cancelled.map((x) => x.stage),
      refunds,
      received_at: istIso(now),
    },
  };
}
