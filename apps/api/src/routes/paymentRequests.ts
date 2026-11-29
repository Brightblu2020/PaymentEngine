import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../auth/middleware.js';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { none, validate } from '../lib/validate.js';
import { cancelRequest, createPaymentRequest, previewRequest, resendRequest } from '../services/paymentRequests.js';
import { readStored } from '../services/storage.js';

const WRITE = requireRole('ADMIN', 'MANAGER', 'OPERATIONS');
const StageParams = z.object({ id: z.string().trim().min(1).max(40), stage: z.enum(['SURVEY', 'INSTALLATION_KIT']) });
const Channel = z.enum(['RAZORPAY_LINK', 'RAZORPAY_QR']);
const GstModeSchema = z.enum(['INCLUSIVE', 'EXCLUSIVE']);
const CreateBody = z.object({ channel: Channel, gst_mode: GstModeSchema.optional() }).strict();
const PreviewQuery = z.object({ channel: Channel, gst_mode: GstModeSchema.optional() }).strict();
const IdParams = z.object({ id: z.string().uuid() });
const CancelBody = z.object({ reason: z.string().trim().min(3, 'Give a reason').max(300), includeReasonInEmail: z.boolean().default(false) }).strict();

/** Mounted under /api/v1/bookings/:id/stages/:stage/requests */
export const stageRequestRouter = Router({ mergeParams: true });

stageRequestRouter.get('/preview', WRITE, validate({ params: StageParams, query: PreviewQuery }), async (req, res) => {
  const { id, stage } = StageParams.parse(req.params);
  const q = PreviewQuery.parse(req.query);
  res.json(await previewRequest(id.toUpperCase(), stage, q.channel, q.gst_mode));
});

stageRequestRouter.post('/', WRITE, validate({ params: StageParams, body: CreateBody, query: none }), async (req, res) => {
  const { id, stage } = StageParams.parse(req.params);
  const body = req.body as z.infer<typeof CreateBody>;
  const r = await createPaymentRequest({ bookingId: id.toUpperCase(), stage, channel: body.channel, gstMode: body.gst_mode, actor: req.user!, ip: req.ip });
  res.status(201).json(r);
});

/** Mounted under /api/v1/payment-requests */
export const paymentRequestRouter = Router();

paymentRequestRouter.post('/:id/resend', WRITE, validate({ params: IdParams, query: none }), async (req, res) => {
  await resendRequest(String(req.params.id), req.user!, req.ip);
  res.json({ ok: true });
});

paymentRequestRouter.post('/:id/cancel', WRITE, validate({ params: IdParams, body: CancelBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof CancelBody>;
  await cancelRequest(String(req.params.id), b.reason, req.user!, req.ip, b.includeReasonInEmail);
  res.json({ ok: true });
});

/** QR image for the UI. Any signed-in role except Accountant. */
paymentRequestRouter.get('/:id/qr.png', WRITE, validate({ params: IdParams, query: none }), async (req, res) => {
  const r = await prisma.paymentRequest.findUnique({ where: { id: String(req.params.id) }, select: { qrImagePath: true } });
  if (!r?.qrImagePath) throw new HttpError(404, 'NOT_FOUND', 'No QR image for this request');
  res.type('png').set('Cache-Control', 'private, max-age=300').send(await readStored(r.qrImagePath));
});
