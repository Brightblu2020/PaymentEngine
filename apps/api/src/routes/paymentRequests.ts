import { Router } from 'express';
import { z } from 'zod';
import {requirePermission } from '../auth/middleware.js';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { none, validate } from '../lib/validate.js';
import { assertAccessTo, resolveBookingFor } from '../services/bookingRef.js';
import { cancelRequest, createPaymentRequest, previewRequest, resendRequest, retryRequest } from '../services/paymentRequests.js';
import { quoteOfRequest } from '../services/quotes.js';
import { readStored } from '../services/storage.js';

const StageParams = z.object({ id: z.string().trim().min(1).max(40), stage: z.enum(['SURVEY', 'INSTALLATION_KIT']) });
/** Payment link only. Any other channel (e.g. the removed RAZORPAY_QR) is rejected with 400. */
const Channel = z.enum(['RAZORPAY_LINK']).default('RAZORPAY_LINK');
const GstModeSchema = z.enum(['INCLUSIVE', 'EXCLUSIVE']);
const CreateBody = z.object({ channel: Channel, gst_mode: GstModeSchema.optional() }).strict();
const PreviewQuery = z.object({ channel: Channel, gst_mode: GstModeSchema.optional() }).strict();
const IdParams = z.object({ id: z.string().uuid() });
const CancelBody = z.object({ reason: z.string().trim().min(3, 'Give a reason').max(300), includeReasonInEmail: z.boolean().default(false) }).strict();

/** Mounted under /api/v1/bookings/:id/stages/:stage/requests */
export const stageRequestRouter = Router({ mergeParams: true });

stageRequestRouter.get('/preview', requirePermission('requests.send'), validate({ params: StageParams, query: PreviewQuery }), async (req, res) => {
  const { id, stage } = StageParams.parse(req.params);
  const q = PreviewQuery.parse(req.query);
  const b = await resolveBookingFor(req, id);
  res.json(await previewRequest(b.id, stage, q.channel, q.gst_mode));
});

stageRequestRouter.post('/', requirePermission('requests.send'), validate({ params: StageParams, body: CreateBody, query: none }), async (req, res) => {
  const { id, stage } = StageParams.parse(req.params);
  const body = req.body as z.infer<typeof CreateBody>;
  const b = await resolveBookingFor(req, id);
  const r = await createPaymentRequest({ bookingId: b.id, stage, channel: body.channel, gstMode: body.gst_mode, actor: req.user!, ip: req.ip });
  res.status(201).json(r);
});

/** Mounted under /api/v1/payment-requests */
export const paymentRequestRouter = Router();

paymentRequestRouter.post('/:id/resend', requirePermission('requests.send'), validate({ params: IdParams, query: none }), async (req, res) => {
  await assertAccessTo(req, 'request', String(req.params.id));
  await resendRequest(String(req.params.id), req.user!, req.ip);
  res.json({ ok: true });
});

/** Retry a request stuck at the Zoho quote, the Razorpay link or the first email (Step 6b). */
paymentRequestRouter.post('/:id/retry', requirePermission('requests.send'), validate({ params: IdParams, query: none }), async (req, res) => {
  await assertAccessTo(req, 'request', String(req.params.id));
  res.json(await retryRequest(String(req.params.id), req.user!, req.ip));
});

/** The Zoho quote PDF of a request; only through the API. */
paymentRequestRouter.get('/:id/quote.pdf', requirePermission('invoices.download'), validate({ params: IdParams, query: none }), async (req, res) => {
  await assertAccessTo(req, 'request', String(req.params.id));
  const q = await quoteOfRequest(String(req.params.id));
  if (!q) throw new HttpError(404, 'NOT_FOUND', 'This request has no quote');
  if (!q.pdfPath) throw new HttpError(409, 'PDF_NOT_READY', 'The quote PDF is not ready yet');
  res.type('application/pdf').attachment(`${(q.zohoNumber ?? q.publicId).replace(/[/\\ ]/g, '-')}.pdf`).send(await readStored(q.pdfPath));
});

paymentRequestRouter.post('/:id/cancel', requirePermission('requests.cancel'), validate({ params: IdParams, body: CancelBody, query: none }), async (req, res) => {
  await assertAccessTo(req, 'request', String(req.params.id));
  const b = req.body as z.infer<typeof CancelBody>;
  await cancelRequest(String(req.params.id), b.reason, req.user!, req.ip, b.includeReasonInEmail);
  res.json({ ok: true });
});
