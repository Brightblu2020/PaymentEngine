import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../../env.js';
import { MockRazorpayClient } from './mock.js';
import { RealRazorpayClient } from './real.js';
import type { RazorpayClient } from './types.js';

export type { RazorpayClient } from './types.js';

let client: RazorpayClient =
  env.RAZORPAY_MODE === 'mock' ? new MockRazorpayClient() : new RealRazorpayClient(env.RAZORPAY_MODE, env.RAZORPAY_KEY_ID, env.RAZORPAY_KEY_SECRET);

export const razorpay = () => client;

/** Tests only: swap the client (e.g. to make a gateway call fail). */
export const setRazorpayClient = (c: RazorpayClient) => {
  client = c;
};

/** HMAC-SHA256 of the raw body with the webhook secret, as Razorpay signs it. */
export function signWebhook(rawBody: Buffer | string, secret = env.webhookSecret): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

export function verifyWebhookSignature(rawBody: Buffer, signature: string | undefined): boolean {
  if (!signature || !env.webhookSecret) return false;
  const expected = Buffer.from(signWebhook(rawBody), 'hex');
  const given = Buffer.from(signature, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Razorpay SDK errors are plain objects ({ statusCode, error: { code, description } }), not Error instances. */
export function gatewayErrorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  const o = e as { statusCode?: number; error?: { code?: string; description?: string; reason?: string } };
  if (o?.error) return [o.statusCode, o.error.code, o.error.description, o.error.reason].filter(Boolean).join(' ');
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}
