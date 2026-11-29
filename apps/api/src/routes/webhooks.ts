import express, { Router } from 'express';
import { z } from 'zod';
import { none, validate } from '../lib/validate.js';
import { handleWebhook } from '../services/payments.js';

const Headers = z.object({ 'x-razorpay-signature': z.string().max(200).optional(), 'x-razorpay-event-id': z.string().max(100).optional() }).passthrough();

/** Public (no session). Authenticity comes from the HMAC signature on the raw body. */
export const webhookRouter = Router();

webhookRouter.post('/razorpay', express.raw({ type: '*/*', limit: '1mb' }), validate({ query: none }), async (req, res) => {
  const h = Headers.parse(req.headers);
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  const result = await handleWebhook(raw, h['x-razorpay-signature'], h['x-razorpay-event-id']);
  res.status(result.status).json(result.body);
});
