import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../auth/middleware.js';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { toPaise } from '../lib/money.js';
import { none, validate } from '../lib/validate.js';
import { runDueJobs } from '../services/jobs.js';
import { handleWebhook } from '../services/payments.js';
import { signWebhook } from '../services/razorpay/index.js';
import { mockPaymentId } from '../services/razorpay/mock.js';

/**
 * Dev-only (mock mode, not production): builds Razorpay-shaped events, signs them with the
 * webhook secret and runs them through the real webhook handler. Mounted only when enabled.
 */
const Body = z.discriminatedUnion('event', [
  z.object({ event: z.literal('paid'), requestId: z.string().uuid() }),
  z.object({ event: z.literal('failed'), requestId: z.string().uuid(), reason: z.string().max(200).optional() }),
  z.object({ event: z.literal('qr_closed'), requestId: z.string().uuid() }),
  z.object({ event: z.literal('refund_processed'), refundId: z.string().uuid() }),
  z.object({ event: z.literal('refund_failed'), refundId: z.string().uuid() }),
]);

export async function buildSimulatedEvent(input: z.infer<typeof Body>) {
  const now = Math.floor(Date.now() / 1000);
  if (input.event === 'refund_processed' || input.event === 'refund_failed') {
    const r = await prisma.refund.findUnique({ where: { id: input.refundId }, include: { payment: true } });
    if (!r?.razorpayRefundId) throw new HttpError(409, 'NOT_SUBMITTED', 'Refund has not been sent to Razorpay yet');
    const entity = { id: r.razorpayRefundId, payment_id: r.payment.razorpayPaymentId, amount: toPaise(r.amountPaise), status: input.event === 'refund_processed' ? 'processed' : 'failed' };
    return { event: input.event === 'refund_processed' ? 'refund.processed' : 'refund.failed', created_at: now, payload: { refund: { entity } } };
  }
  const r = await prisma.paymentRequest.findUnique({ where: { id: input.requestId } });
  if (!r) throw new HttpError(404, 'NOT_FOUND', 'Payment request not found');
  const payment = {
    id: mockPaymentId(),
    amount: toPaise(r.amountPaise),
    currency: 'INR',
    status: input.event === 'failed' ? 'failed' : 'captured',
    method: 'upi',
    vpa: 'dealer@okicici',
    fee: Math.round(toPaise(r.amountPaise) * 0.02),
    tax: Math.round(toPaise(r.amountPaise) * 0.0036),
    created_at: now,
    notes: { payment_request_id: r.id },
    ...(input.event === 'failed' ? { error_code: 'BAD_REQUEST_ERROR', error_description: input.reason ?? 'Payment declined by the bank' } : {}),
  };
  if (input.event === 'failed') return { event: 'payment.failed', created_at: now, payload: { payment: { entity: payment } } };
  if (input.event === 'qr_closed') {
    if (!r.razorpayQrId) throw new HttpError(409, 'NOT_QR', 'This request is not a QR code');
    return { event: 'qr_code.closed', created_at: now, payload: { qr_code: { entity: { id: r.razorpayQrId, status: 'closed', close_reason: 'on_demand' } } } };
  }
  if (r.razorpayLinkId) return { event: 'payment_link.paid', created_at: now, payload: { payment_link: { entity: { id: r.razorpayLinkId, status: 'paid' } }, payment: { entity: payment } } };
  if (r.razorpayQrId) return { event: 'qr_code.credited', created_at: now, payload: { qr_code: { entity: { id: r.razorpayQrId } }, payment: { entity: payment } } };
  throw new HttpError(409, 'NO_GATEWAY_ID', 'Request has no Razorpay link or QR');
}

export const devRouter = Router();

devRouter.post('/razorpay/simulate', requireRole('ADMIN', 'MANAGER', 'OPERATIONS'), validate({ body: Body, query: none }), async (req, res) => {
  const event = await buildSimulatedEvent(req.body as z.infer<typeof Body>);
  const raw = Buffer.from(JSON.stringify(event));
  const result = await handleWebhook(raw, signWebhook(raw), `evt_${randomUUID().replace(/-/g, '').slice(0, 14)}`);
  // Run the queued jobs right away so the UI shows the invoice and receipt without waiting.
  const jobsRun = await runDueJobs();
  res.status(result.status).json({ event: event.event, ...result.body, jobsRun });
});
