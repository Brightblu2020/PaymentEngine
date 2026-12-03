import { assertZohoReady, createQuoteAndLink, enqueueQuoteAndLink, quoteOfRequest, zohoSetupFor } from './quotes.js';
import { readStored } from './storage.js';
import type { GstMode, PaymentChannel, Prisma, Role, StageType } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { toPaise } from '../lib/money.js';
import { fill, formatInr, loadTemplates, renderEmail, type RequestBlock, type TemplateKey, type Vars } from './email.js';
import { nextSubject, sendBookingEmail } from './emailThread.js';
import { gstBreakdown } from './gst.js';
import { canRequestPayment } from './interlock.js';
import { logFollowUp } from './dealerDues.js';
import { assertOemTakesRequests } from './oems.js';
import { getPricing } from './settings.js';
import { enqueueJob } from './jobs.js';
import { gatewayErrorMessage, razorpay } from './razorpay/index.js';

type Tx = Prisma.TransactionClient;
export type Actor = { id: string; role: Role } | null;

export const STAGE_LABEL: Record<StageType, string> = { SURVEY: 'Site Survey', INSTALLATION_KIT: 'Installation Kit' };
const STAGE_CODE: Record<StageType, string> = { SURVEY: 'SURVEY', INSTALLATION_KIT: 'KIT' };
/** Open = blocks a second request for the stage and can be cancelled. Failed ones wait for Retry or Cancel. */
export const OPEN_STATUSES = ['CREATED', 'SENT', 'FAILED_QUOTE', 'FAILED_LINK'] as const;

/** Row-locks both stages of a booking for the rest of the transaction. */
export async function lockStages(tx: Tx, bookingId: string) {
  await tx.$queryRaw`SELECT id FROM booking_stages WHERE booking_id = ${bookingId}::uuid FOR UPDATE`;
}

/** Touch bookings.updated_at so the list (sorted by last update) reflects stage and request changes. */
/** `bookingId` is the booking's uuid everywhere in the services. */
export const touchBooking = (tx: Tx, bookingId: string) => tx.booking.update({ where: { id: bookingId }, data: { updatedAt: new Date() } });

function interlockError(reason: string, message: string): never {
  if (reason === 'BOOKING_NOT_FOUND' || reason === 'STAGE_NOT_FOUND') throw new HttpError(404, 'NOT_FOUND', message);
  if (reason === 'SURVEY_NOT_PAID') throw new HttpError(409, 'LOCKED', message);
  throw new HttpError(409, reason, message);
}

async function loadStage(db: Tx | typeof prisma, bookingId: string, stage: StageType) {
  const s = await db.bookingStage.findUnique({
    where: { bookingId_stage: { bookingId, stage } },
    include: { booking: { include: { dealer: true } } },
  });
  if (!s) throw new HttpError(404, 'NOT_FOUND', 'Booking or stage not found');
  return s;
}

/**
 * Amount and GST for a new request come from the current Settings (amount for the stage, GST rate,
 * default mode), so a Settings change applies to new requests only. Requests already sent keep
 * their own snapshot.
 */
async function pricingFor(db: Tx | typeof prisma, stage: StageType, oemId: string, mode?: GstMode) {
  const p = await getPricing(db, oemId);
  const amount = stage === 'SURVEY' ? p.surveyAmountPaise : p.kitAmountPaise;
  return { gst: gstBreakdown(amount, p.gstRate, mode ?? p.gstMode), amount, rate: p.gstRate, defaultMode: p.gstMode };
}

/** What the Send panel shows before anything is created. */
export async function previewRequest(bookingId: string, stage: StageType, channel: PaymentChannel, mode?: GstMode) {
  const s = await loadStage(prisma, bookingId, stage);
  const { gst, defaultMode } = await pricingFor(prisma, stage, s.booking.oemId, mode);
  const check = await canRequestPayment(bookingId, stage);
  const zohoSetup = await zohoSetupFor(prisma, { oemId: s.booking.oemId, stage, dealer: s.booking.dealer });
  const oem = await prisma.oem.findUniqueOrThrow({ where: { id: s.booking.oemId }, select: { status: true, name: true } });
  const open = await prisma.paymentRequest.findFirst({ where: { bookingStageId: s.id, channel, status: { in: [...OPEN_STATUSES] } }, select: { id: true } });
  const block: RequestBlock = {
    bookingId: s.booking.oemBookingId,
    customerName: s.booking.customerName,
    carModel: s.booking.carModel,
    stageLabel: STAGE_LABEL[stage],
    channel,
    totalPaise: gst.totalPaise,
    taxablePaise: gst.taxablePaise,
    gstPaise: gst.gstPaise,
    gstRate: gst.ratePercent,
    shortUrl: 'https://rzp.io/i/xxxxxxxx',
  };
  const template: TemplateKey = 'PAYMENT_REQUEST_LINK';
  const next = await nextSubject(bookingId, template, requestVars(block));
  const { html } = renderEmail(fill(next.templates[template].body, next.vars), { dealerName: s.booking.dealer.name, supportContact: next.vars.support_contact ?? next.templates.supportContact, brand: next.vars.oem_name || undefined, block });
  return {
    allowed: check.allowed && !open && oem.status === 'ACTIVE' && zohoSetup.ok,
    reason:
      oem.status !== 'ACTIVE'
        ? `${oem.name} is ${oem.status.toLowerCase()}: no new payment requests`
        : !check.allowed
          ? check.message
          : open
            ? 'An open payment link already exists for this stage'
            : !zohoSetup.ok
              ? zohoSetup.message
              : null,
    defaultGstMode: defaultMode,
    gst,
    to: s.booking.dealer.emails,
    subject: next.subject,
    inThread: !!s.booking.emailThreadSubject,
    html,
  };
}

/** Placeholder values for a payment request email. */
function requestVars(c: RequestBlock): Vars {
  return {
    stage: c.stageLabel,
    amount: formatInr(c.totalPaise),
    gst_breakdown: `${formatInr(c.taxablePaise)} + ${formatInr(c.gstPaise)} GST at ${c.gstRate}%`,
    payment_link: c.shortUrl ?? '',
  };
}

/**
 * Creates a payment link request. The interlock check, the "one open link per stage" check and
 * the insert happen in one transaction with the stage rows locked. The Razorpay call happens
 * after commit; if it fails the request is cancelled so the slot frees up.
 */
export async function createPaymentRequest(input: {
  bookingId: string;
  stage: StageType;
  channel: PaymentChannel;
  gstMode?: GstMode;
  actor: Actor;
  ip?: string | null;
}) {
  const { bookingId, stage, channel, actor } = input;

  const req = await prisma.$transaction(async (tx) => {
    await lockStages(tx, bookingId);
    const check = await canRequestPayment(bookingId, stage, tx);
    if (!check.allowed) interlockError(check.reason, check.message);

    const s = await loadStage(tx, bookingId, stage);
    // A suspended OEM takes no new requests; its open links still complete.
    await assertOemTakesRequests(s.booking.oemId, tx);
    const open = await tx.paymentRequest.findFirst({ where: { bookingStageId: s.id, channel, status: { in: [...OPEN_STATUSES] } } });
    if (open) throw new HttpError(409, 'OPEN_REQUEST_EXISTS', 'An open payment link already exists for this stage. Resend or cancel it first.');
    if (s.booking.dealer.emails.length === 0) throw new HttpError(422, 'NO_DEALER_EMAIL', 'The dealer has no email address');
    // Quote needs: the dealer's Zoho contact, the OEM's Zoho item for the stage, the Zoho tax for the state.
    await assertZohoReady(tx, { oemId: s.booking.oemId, stage, dealer: s.booking.dealer });

    const { gst, amount, rate, defaultMode } = await pricingFor(tx, stage, s.booking.oemId, input.gstMode);
    // Keep the stage's price in line with the price actually requested.
    if (toPaise(s.amountPaise) !== amount || Number(s.gstRate) !== rate || s.gstMode !== defaultMode) {
      await tx.bookingStage.update({ where: { id: s.id }, data: { amountPaise: BigInt(amount), gstRate: rate, gstMode: defaultMode } });
      await tx.auditLog.create({
        data: {
          actorId: actor?.id ?? null,
          actorRole: actor?.role ?? null,
          action: 'STAGE_PRICE_UPDATED',
          entityType: 'booking_stage',
          entityId: s.id,
          before: { amountPaise: toPaise(s.amountPaise), gstRate: Number(s.gstRate), gstMode: s.gstMode },
          after: { amountPaise: amount, gstRate: rate, gstMode: defaultMode, reason: 'Settings changed before this request' },
          ip: input.ip ?? null,
        },
      });
    }
    const n = (await tx.paymentRequest.count({ where: { bookingStageId: s.id } })) + 1;
    const created = await tx.paymentRequest.create({
      data: {
        bookingStageId: s.id,
        channel,
        status: 'CREATED',
        amountPaise: BigInt(gst.totalPaise),
        taxablePaise: BigInt(gst.taxablePaise),
        gstPaise: BigInt(gst.gstPaise),
        gstRate: gst.ratePercent,
        gstMode: gst.mode,
        // Unique across OEMs: built from the booking's public_id.
        referenceId: `${s.booking.publicId}-${STAGE_CODE[stage]}-${n}`,
        createdById: actor?.id ?? null,
      },
    });
    await tx.auditLog.create({
      data: {
        actorId: actor?.id ?? null,
        actorRole: actor?.role ?? null,
        action: 'PAYMENT_REQUEST_CREATED',
        entityType: 'payment_request',
        entityId: created.id,
        after: { bookingId, publicId: s.booking.publicId, stage, channel, amountPaise: gst.totalPaise, gstMode: gst.mode, referenceId: created.referenceId },
        ip: input.ip ?? null,
      },
    });
    await enqueueQuoteAndLink(tx, created.id);
    await touchBooking(tx, bookingId);
    return { ...created, dealer: s.booking.dealer, customerName: s.booking.customerName, publicId: s.booking.publicId, oemBookingId: s.booking.oemBookingId };
  });

  // Zoho quote → Razorpay link → email, right away (Step 6b). The job queued with the request is the
  // safety net; a failure leaves the request FAILED_QUOTE / FAILED_LINK with Retry.
  const out = await createQuoteAndLink(req.id, actor, { throwRetryable: false });
  return { id: req.id, status: out.status === 'SKIPPED' ? 'SENT' : out.status, error: out.error, emailError: out.status === 'CREATED' ? out.error : null };
}

/** Retry (Admin, Manager, Ops): runs the missing quote / link / email step of a request again. Audited. */
export async function retryRequest(requestId: string, actor: Actor, ip?: string | null) {
  const r = await prisma.paymentRequest.findUnique({ where: { id: requestId }, select: { status: true, emailMessageId: true } });
  if (!r) throw new HttpError(404, 'NOT_FOUND', 'Payment request not found');
  const stuck = r.status === 'FAILED_QUOTE' || r.status === 'FAILED_LINK' || (r.status === 'CREATED' && !r.emailMessageId);
  if (!stuck) throw new HttpError(409, 'NOTHING_TO_RETRY', `This request is ${r.status.toLowerCase()}; there is nothing to retry`);
  await prisma.auditLog.create({ data: { actorId: actor?.id ?? null, actorRole: actor?.role ?? null, action: 'PAYMENT_REQUEST_RETRIED', entityType: 'payment_request', entityId: requestId, before: { status: r.status }, ip: ip ?? null } });
  const out = await createQuoteAndLink(requestId, actor, { throwRetryable: false });
  return { id: requestId, status: out.status, error: out.error };
}

/**
 * Sends (or re-sends) the request email in the booking's single thread. Survey and Kit requests,
 * and resends all reply to the same thread.
 */
export async function sendRequestEmail(requestId: string, kind: 'PAYMENT_REQUEST' | 'PAYMENT_REMINDER', actor: Actor, ip?: string | null) {
  const r = await prisma.paymentRequest.findUniqueOrThrow({
    where: { id: requestId },
    include: { bookingStage: { include: { booking: { include: { dealer: true } } } } },
  });
  const b = r.bookingStage.booking;
  const block: RequestBlock = {
    bookingId: b.oemBookingId,
    customerName: b.customerName,
    carModel: b.carModel,
    stageLabel: STAGE_LABEL[r.bookingStage.stage],
    channel: r.channel,
    totalPaise: toPaise(r.amountPaise),
    taxablePaise: toPaise(r.taxablePaise),
    gstPaise: toPaise(r.gstPaise),
    gstRate: Number(r.gstRate ?? 0),
    shortUrl: r.shortUrl,
  };
  const effectiveKind = r.sendCount === 0 && kind === 'PAYMENT_REMINDER' ? 'PAYMENT_REQUEST' : kind;
  // The Zoho quote PDF goes with every request email and resend (Step 6b).
  const quote = await quoteOfRequest(r.id);
  const attachments = quote?.pdfPath ? [{ filename: `${(quote.zohoNumber ?? quote.publicId).replace(/[/\\ ]/g, '-')}.pdf`, content: await readStored(quote.pdfPath), contentType: 'application/pdf' }] : undefined;
  const template: TemplateKey = 'PAYMENT_REQUEST_LINK';

  const messageId = await sendBookingEmail({
    bookingId: b.id,
    template,
    kind: effectiveKind === 'PAYMENT_REMINDER' ? 'PAYMENT_REMINDER' : template,
    vars: { ...requestVars(block), quote_number: quote?.zohoNumber ?? '' },
    attachments,
    prefix: effectiveKind === 'PAYMENT_REMINDER' ? 'Reminder: this payment is still pending.\n\n' : undefined,
    block,
    refs: { paymentRequestId: r.id },
  });

  await prisma.$transaction(async (tx) => {
    await tx.paymentRequest.update({
      where: { id: r.id },
      data: {
        status: r.status === 'CREATED' ? 'SENT' : r.status,
        lastSentAt: new Date(),
        sendCount: { increment: 1 },
        ...(r.emailMessageId ? {} : { emailMessageId: messageId }),
      },
    });
    await tx.auditLog.create({
      data: {
        actorId: actor?.id ?? null,
        actorRole: actor?.role ?? null,
        action: r.sendCount === 0 && kind !== 'PAYMENT_REMINDER' ? 'PAYMENT_REQUEST_SENT' : 'PAYMENT_REQUEST_RESENT',
        entityType: 'payment_request',
        entityId: r.id,
        after: { to: b.dealer.emails, template: effectiveKind, messageId },
        ip: ip ?? null,
      },
    });
    await touchBooking(tx, b.id);
  });
}

export async function resendRequest(requestId: string, actor: Actor, ip?: string | null) {
  const r = await prisma.paymentRequest.findUnique({ where: { id: requestId } });
  if (!r) throw new HttpError(404, 'NOT_FOUND', 'Payment request not found');
  if (!(OPEN_STATUSES as readonly string[]).includes(r.status)) throw new HttpError(409, 'NOT_OPEN', `This request is ${r.status.toLowerCase()} and cannot be resent`);
  if (!r.shortUrl || r.status === 'FAILED_QUOTE' || r.status === 'FAILED_LINK') throw new HttpError(409, 'USE_RETRY', 'The quote or link is not ready yet. Use Retry.');
  try {
    await sendRequestEmail(requestId, 'PAYMENT_REMINDER', actor, ip);
  } catch (e) {
    throw new HttpError(502, 'EMAIL_FAILED', `Email could not be sent: ${e instanceof Error ? e.message : String(e)}`);
  }
  // Every resend counts as a dealer follow-up (Dealer Dues).
  const ctx = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: requestId }, select: { sendCount: true, bookingStage: { select: { stage: true, booking: { select: { id: true, dealerId: true } } } } } });
  await logFollowUp(
    {
      dealerId: ctx.bookingStage.booking.dealerId,
      bookingId: ctx.bookingStage.booking.id,
      paymentRequestId: requestId,
      type: 'RESEND',
      note: `${STAGE_LABEL[ctx.bookingStage.stage]} payment request re-sent (send #${ctx.sendCount})`,
    },
    actor,
    ip,
  );
}

/**
 * Marks a request CANCELLED inside the caller's transaction and queues the gateway cancel
 * (link cancel) as a job, so a Razorpay outage never blocks the DB change.
 */
export async function cancelRequestTx(tx: Tx, requestId: string, reason: string, actor: Actor, ip?: string | null) {
  const r = await tx.paymentRequest.update({
    where: { id: requestId },
    data: { status: 'CANCELLED', cancelReason: reason, cancelledById: actor?.id ?? null, cancelledAt: new Date() },
    include: { bookingStage: { select: { bookingId: true } } },
  });
  await tx.auditLog.create({
    data: { actorId: actor?.id ?? null, actorRole: actor?.role ?? null, action: 'PAYMENT_REQUEST_CANCELLED', entityType: 'payment_request', entityId: r.id, after: { reason }, ip: ip ?? null },
  });
  if (r.razorpayLinkId) await enqueueJob(tx, 'CANCEL_GATEWAY_REQUEST', r.id);
  // A cancelled request's Zoho quote is marked declined (manual and automatic cancels alike). A request paid
  // inside a bulk payment is not cancelled (only its link is), so its quote stays for the tax invoice.
  if (await tx.zohoDocument.count({ where: { type: 'QUOTE', paymentRequestId: r.id, zohoId: { not: null } } })) await enqueueJob(tx, 'DECLINE_QUOTE', r.id);
  await touchBooking(tx, r.bookingStage.bookingId);
}

/**
 * Manual cancel by a user. The dealer gets a "payment cancelled" email in the booking thread
 * (only if the request was emailed). Automatic closes (survey refunded) use
 * cancelRequestTx directly and send no cancellation email.
 */
export async function cancelRequest(requestId: string, reason: string, actor: Actor, ip?: string | null, includeReasonInEmail = false) {
  await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ status: string; send_count: number }[]>`SELECT status, send_count FROM payment_requests WHERE id = ${requestId}::uuid FOR UPDATE`;
    if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Payment request not found');
    if (!(OPEN_STATUSES as readonly string[]).includes(rows[0].status)) throw new HttpError(409, 'NOT_OPEN', `This request is ${rows[0].status.toLowerCase()} and cannot be cancelled`);
    await cancelRequestTx(tx, requestId, reason, actor, ip);
    await tx.paymentRequest.update({ where: { id: requestId }, data: { cancelReasonInEmail: includeReasonInEmail } });
    if (rows[0].send_count > 0) await enqueueJob(tx, 'SEND_CANCEL_NOTICE', requestId);
  });
}

/** Job SEND_CANCEL_NOTICE: "this link is no longer valid" in the booking thread. */
export async function sendCancelNotice(requestId: string) {
  const r = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: requestId }, include: { bookingStage: true } });
  if (r.status !== 'CANCELLED') return;
  if (await prisma.emailLog.findFirst({ where: { paymentRequestId: r.id, template: 'PAYMENT_CANCELLED', status: 'SENT' } })) return;
  const reason = r.cancelReasonInEmail && r.cancelReason ? r.cancelReason : '';
  // The reason goes in only when the user ticked "include reason in email". If the template has
  // no {reason} placeholder, it is added at the end.
  const templateHasReason = (await loadTemplates()).PAYMENT_CANCELLED.body.includes('{reason}');
  await sendBookingEmail({
    bookingId: r.bookingStage.bookingId,
    template: 'PAYMENT_CANCELLED',
    vars: { stage: STAGE_LABEL[r.bookingStage.stage], amount: formatInr(toPaise(r.amountPaise)), reason },
    suffix: reason && !templateHasReason ? `\n\nReason: ${reason}` : undefined,
    refs: { paymentRequestId: r.id },
  });
}

/** Job: cancel the link at Razorpay. Safe to repeat. */
export async function cancelAtGateway(requestId: string) {
  const r = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: requestId } });
  if (r.razorpayLinkId) await razorpay().cancelPaymentLink(r.razorpayLinkId);
}
