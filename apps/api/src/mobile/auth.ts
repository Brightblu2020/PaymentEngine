import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { env } from '../env.js';
import { HttpError } from '../lib/errors.js';

/** Who is calling from the mobile app. There is no user login in v1; these come from request headers. */
export type MobileActor = {
  deviceId: string;
  appVersion: string;
  engineerName: string;
  engineerMobile: string;
};

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      mobile?: MobileActor;
    }
  }
}

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/** Constant-time string compare (hashing first makes both sides the same length). */
function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

/**
 * Checks that the request comes from our mobile app. Today: the shared X-App-Key.
 * Step 7 adds Firebase App Check here; the routes do not change.
 */
export async function verifyAppIdentity(req: Request): Promise<void> {
  const key = req.get('X-App-Key');
  if (!key || !env.MOBILE_APP_KEY || !safeEqual(key, env.MOBILE_APP_KEY)) {
    throw new HttpError(401, 'INVALID_APP_KEY', 'Missing or invalid app key');
  }
}

const DeviceHeaders = z.object({
  deviceId: z.string().trim().uuid(),
  appVersion: z.string().trim().regex(/^[0-9A-Za-z.+_-]{1,40}$/),
  engineerName: z.string().trim().min(1).max(100),
  engineerMobile: z.string().trim().regex(/^[6-9]\d{9}$/, 'Must be 10 digits starting with 6-9'),
});

/** For every /api/v1/mobile/* route: app identity, then the required device and engineer headers. */
export const mobileAppAuth: RequestHandler = async (req, _res, next) => {
  try {
    await verifyAppIdentity(req);
    const parsed = DeviceHeaders.safeParse({
      deviceId: req.get('X-Device-Id') ?? '',
      appVersion: req.get('X-App-Version') ?? '',
      engineerName: req.get('X-Engineer-Name') ?? '',
      engineerMobile: req.get('X-Engineer-Mobile') ?? '',
    });
    if (!parsed.success) {
      throw new HttpError(400, 'INVALID_DEVICE_HEADERS', 'Missing or invalid device / engineer headers', parsed.error.flatten().fieldErrors);
    }
    req.mobile = { ...parsed.data, deviceId: parsed.data.deviceId.toLowerCase() };
    next();
  } catch (e) {
    next(e);
  }
};

/** Rate limit per device ID + IP. Use after mobileAppAuth. A new limiter (own counter store) per call. */
export function mobileRateLimit(limit: number, windowMs = 10 * 60 * 1000): RequestHandler {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `${req.mobile?.deviceId ?? 'none'}|${req.ip}`,
    handler: (_req, _res, next) => next(new HttpError(429, 'RATE_LIMITED', 'Too many requests. Try again in a few minutes')),
  });
}
