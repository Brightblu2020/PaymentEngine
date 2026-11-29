import type { GstMode, PaymentChannel, Prisma, Role, StageType } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { toPaise } from '../lib/money.js';
import { fill, formatInr, loadTemplates, renderEmail, type RequestBlock, type TemplateKey, type Vars } from './email.js';
import { nextSubject, sendBookingEmail } from './emailThread.js';
import { gstBreakdown } from './gst.js';
import { canRequestPayment } from './interlock.js';
import { logFollowUp } from './dealerDues.js';
import { getPricing } from './settings.js';
import { enqueueJob } from './jobs.js';
import { gatewayErrorMessage, razorpay } from './razorpay/index.js';
import { readStored, saveFile } from './storage.js';

type Tx = Prisma.TransactionClient;
export type Actor = { id: string; role: Role } | null;

export const STAGE_LABEL: Record<StageType, string> = { SURVEY: 'Site Survey', INSTALLATION_KIT: 'Installation Kit' };
const STAGE_CODE: Record<StageType, string> = { SURVEY: 'SURVEY', INSTALLATION_KIT: 'KIT' };
export const OPEN_STATUSES = ['CREATED', 'SENT'] as const;

/** Row-locks both stages of a booking for the rest of the transaction. */
export async function lockStages(tx: Tx, bookingId: string) {
  await tx.$queryRaw`SELECT id FROM booking_stages WHERE booking_id = ${bookingId} FOR UPDATE`;
}

/** Touch bookings.updated_at so the list (sorted by last update) reflects stage and request changes. */
export const touchBooking = (tx: Tx, bookingId: string) => tx.booking.update({ where: { bookingId }, data: { updatedAt: new Date() } });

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
async function pricingFor(db: Tx | typeof prisma, stage: StageType, mode?: GstMode) {
  const p = await getPricing(db);
  const amount = stage === 'SURVEY' ? p.surveyAmountPaise : p.kitAmountPaise;
  return { gst: gstBreakdown(amount, p.gstRate, mode ?? p.gstMode), amount, rate: p.gstRate, defaultMode: p.gstMode };
}

/** What the Send panel shows before anything is created. */
export async function previewRequest(bookingId: string, stage: StageType, channel: PaymentChannel, mode?: GstMode) {
  const s = await loadStage(prisma, bookingId, stage);
  const { gst, defaultMode } = await pricingFor(prisma, stage, mode);
  const check = await canRequestPayment(bookingId, stage);
  const open = await prisma.paymentRequest.findFirst({ where: { bookingStageId: s.id, channel, status: { in: [...OPEN_STATUSES] } }, select: { id: true } });
  const block: RequestBlock = {
    bookingId,
    customerName: s.booking.customerName,
    carModel: s.booking.carModel,
    stageLabel: STAGE_LABEL[stage],
    channel,
    totalPaise: gst.totalPaise,
    taxablePaise: gst.taxablePaise,
    gstPaise: gst.gstPaise,
    gstRate: gst.ratePercent,
    shortUrl: 'https://rzp.io/i/xxxxxxxx',
    qrCid: 'qr-preview',
  };
  const template: TemplateKey = channel === 'RAZORPAY_QR' ? 'PAYMENT_REQUEST_QR' : 'PAYMENT_REQUEST_LINK';
  const next = await nextSubject(bookingId, template, requestVars(block));
  const { html } = renderEmail(fill(next.templates[template].body, next.vars), { dealerName: s.booking.dealer.name, supportContact: next.templates.supportContact, block });
  return {
    allowed: check.allowed && !open,
    reason: !check.allowed ? check.message : open ? `An open ${channel === 'RAZORPAY_QR' ? 'UPI QR' : 'link'} request already exists for this stage` : null,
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
 * Creates a payment request. The interlock check, the "one open request per channel" check and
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
  /** Set when a closed QR is being replaced; the new request joins the old email thread. */
  reissueOf?: { id: string; emailMessageId: string | null; emailSubject: string | null; reissueCount: number };
}) {
  const { bookingId, stage, channel, actor } = input;

  const req = await prisma.$transaction(async (tx) => {
    await lockStages(tx, bookingId);
    const check = await canRequestPayment(bookingId, stage, tx);
    if (!check.allowed) interlockError(check.reason, check.message);

    const s = await loadStage(tx, bookingId, stage);
    const open = await tx.paymentRequest.findFirst({ where: { bookingStageId: s.id, channel, status: { in: [...OPEN_STATUSES] } } });
    if (open) throw new HttpError(409, 'OPEN_REQUEST_EXISTS', `An open ${channel === 'RAZORPAY_QR' ? 'UPI QR' : 'payment link'} request already exists for this stage. Resend or cancel it first.`);
    if (s.booking.dealer.emails.length === 0) throw new HttpError(422, 'NO_DEALER_EMAIL', 'The dealer has no email address');

    const { gst, amount, rate, defaultMode } = await pricingFor(tx, stage, input.gstMode);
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
        referenceId: `${bookingId}-${STAGE_CODE[stage]}-${n}`,
        createdById: actor?.id ?? null,
        reissueCount: input.reissueOf ? input.reissueOf.reissueCount + 1 : 0,
        emailMessageId: input.reissueOf?.emailMessageId ?? null,
        emailSubject: input.reissueOf?.emailSubject ?? null,
      },
    });
    await tx.auditLog.create({
      data: {
        actorId: actor?.id ?? null,
        actorRole: actor?.role ?? null,
        action: input.reissueOf ? 'QR_REISSUED' : 'PAYMENT_REQUEST_CREATED',
        entityType: 'payment_request',
        entityId: created.id,
        after: { bookingId, stage, channel, amountPaise: gst.totalPaise, gstMode: gst.mode, referenceId: created.referenceId, replaces: input.reissueOf?.id ?? null },
        ip: input.ip ?? null,
      },
    });
    await touchBooking(tx, bookingId);
    return { ...created, dealer: s.booking.dealer, customerName: s.booking.customerName };
  });

  // Gateway call outside the transaction.
  try {
    const notes = { booking_id: bookingId, stage, payment_request_id: req.id };
    const amountPaise = toPaise(req.amountPaise);
    const description = `${STAGE_LABEL[stage]} - ${bookingId}`;
    if (channel === 'RAZORPAY_LINK') {
      const link = await razorpay().createPaymentLink({
        amountPaise,
        referenceId: req.referenceId!,
        description,
        customer: { name: req.dealer.name, email: req.dealer.emails[0] },
        notes,
      });
      await prisma.paymentRequest.update({ where: { id: req.id }, data: { razorpayLinkId: link.id, shortUrl: link.shortUrl } });
    } else {
      const qr = await razorpay().createUpiQr({ amountPaise, name: req.dealer.name, description, notes });
      const { relPath } = await saveFile(`qr/${req.id}.png`, qr.image);
      await prisma.paymentRequest.update({ where: { id: req.id }, data: { razorpayQrId: qr.id, qrImagePath: relPath, qrCloseBy: qr.closeBy } });
    }
  } catch (e) {
    await prisma.paymentRequest.update({
      where: { id: req.id },
      data: { status: 'CANCELLED', cancelReason: `GATEWAY_ERROR: ${gatewayErrorMessage(e)}`.slice(0, 500), cancelledAt: new Date() },
    });
    throw new HttpError(502, 'GATEWAY_ERROR', `Razorpay could not create the request: ${gatewayErrorMessage(e)}`.slice(0, 300));
  }

  // Email. A failure here leaves the request open (CREATED) so the user can resend.
  let emailError: string | null = null;
  try {
    await sendRequestEmail(req.id, input.reissueOf ? 'QR_REISSUED' : 'PAYMENT_REQUEST', actor, input.ip);
  } catch (e) {
    emailError = e instanceof Error ? e.message : String(e);
  }
  return { id: req.id, emailError };
}

/**
 * Sends (or re-sends) the request email in the booking's single thread. Survey and Kit requests,
 * resends and QR re-issues all reply to the same thread.
 */
export async function sendRequestEmail(requestId: string, kind: 'PAYMENT_REQUEST' | 'PAYMENT_REMINDER' | 'QR_REISSUED', actor: Actor, ip?: string | null) {
  const r = await prisma.paymentRequest.findUniqueOrThrow({
    where: { id: requestId },
    include: { bookingStage: { include: { booking: { include: { dealer: true } } } } },
  });
  const b = r.bookingStage.booking;
  const block: RequestBlock = {
    bookingId: b.bookingId,
    customerName: b.customerName,
    carModel: b.carModel,
    stageLabel: STAGE_LABEL[r.bookingStage.stage],
    channel: r.channel,
    totalPaise: toPaise(r.amountPaise),
    taxablePaise: toPaise(r.taxablePaise),
    gstPaise: toPaise(r.gstPaise),
    gstRate: Number(r.gstRate ?? 0),
    shortUrl: r.shortUrl,
    qrCid: 'upi-qr',
  };
  const effectiveKind = r.sendCount === 0 && kind === 'PAYMENT_REMINDER' ? 'PAYMENT_REQUEST' : kind;
  const template: TemplateKey = effectiveKind === 'QR_REISSUED' ? 'QR_REISSUED' : r.channel === 'RAZORPAY_QR' ? 'PAYMENT_REQUEST_QR' : 'PAYMENT_REQUEST_LINK';
  const attachments = r.channel === 'RAZORPAY_QR' && r.qrImagePath ? [{ filename: `${r.referenceId}.png`, content: await readStored(r.qrImagePath), contentType: 'image/png', cid: 'upi-qr' }] : [];

  const messageId = await sendBookingEmail({
    bookingId: b.bookingId,
    template,
    kind: effectiveKind === 'PAYMENT_REMINDER' ? 'PAYMENT_REMINDER' : template,
    vars: requestVars(block),
    prefix: effectiveKind === 'PAYMENT_REMINDER' ? 'Reminder: this payment is still pending.\n\n' : undefined,
    block,
    attachments,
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
    await touchBooking(tx, b.bookingId);
  });
}

export async function resendRequest(requestId: string, actor: Actor, ip?: string | null) {
  const r = await prisma.paymentRequest.findUnique({ where: { id: requestId } });
  if (!r) throw new HttpError(404, 'NOT_FOUND', 'Payment request not found');
  if (!(OPEN_STATUSES as readonly string[]).includes(r.status)) throw new HttpError(409, 'NOT_OPEN', `This request is ${r.status.toLowerCase()} and cannot be resent`);
  try {
    await sendRequestEmail(requestId, 'PAYMENT_REMINDER', actor, ip);
  } catch (e) {
    throw new HttpError(502, 'EMAIL_FAILED', `Email could not be sent: ${e instanceof Error ? e.message : String(e)}`);
  }
  // Every resend counts as a dealer follow-up (Dealer Dues).
  const ctx = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: requestId }, select: { sendCount: true, bookingStage: { select: { stage: true, booking: { select: { bookingId: true, dealerId: true } } } } } });
  await logFollowUp(
    {
      dealerId: ctx.bookingStage.booking.dealerId,
      bookingId: ctx.bookingStage.booking.bookingId,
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
 * (link cancel / QR close) as a job, so a Razorpay outage never blocks the DB change.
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
  if (r.razorpayLinkId || r.razorpayQrId) await enqueueJob(tx, 'CANCEL_GATEWAY_REQUEST', r.id);
  await touchBooking(tx, r.bookingStage.bookingId);
}

/**
 * Manual cancel by a user. The dealer gets a "payment cancelled" email in the booking thread
 * (only if the request was emailed). Automatic closes (other channel paid, survey refunded) use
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

/** Job SEND_CANCEL_NOTICE: "this link/QR is no longer valid" in the booking thread. */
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

/** Job: cancel the link / close the QR at Razorpay. Safe to repeat. */
export async function cancelAtGateway(requestId: string) {
  const r = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: requestId } });
  if (r.razorpayLinkId) await razorpay().cancelPaymentLink(r.razorpayLinkId);
  if (r.razorpayQrId) await razorpay().closeQr(r.razorpayQrId);
}

/** Job: a QR closed by Razorpay while unpaid gets a new QR in the same email thread. */
export async function reissueQr(oldRequestId: string) {
  const old = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: oldRequestId }, include: { bookingStage: true } });
  const { bookingId, stage } = old.bookingStage;
  const check = await canRequestPayment(bookingId, stage);
  if (!check.allowed) return; // e.g. paid meanwhile: nothing to reissue
  const stillOpen = await prisma.paymentRequest.findFirst({ where: { bookingStageId: old.bookingStageId, channel: 'RAZORPAY_QR', status: { in: [...OPEN_STATUSES] } } });
  if (stillOpen) {
    // A previous run created the new QR but the email failed: retry just the email.
    if (stillOpen.sendCount === 0) await sendRequestEmail(stillOpen.id, 'QR_REISSUED', null);
    return;
  }
  const res = await createPaymentRequest({
    bookingId,
    stage,
    channel: 'RAZORPAY_QR',
    gstMode: old.gstMode ?? undefined,
    actor: null,
    reissueOf: { id: old.id, emailMessageId: old.emailMessageId, emailSubject: old.emailSubject, reissueCount: old.reissueCount },
  });
  if (res.emailError) throw new Error(`New QR created but email failed: ${res.emailError}`);
}
