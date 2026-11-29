import { Router } from 'express';
import { z } from 'zod';
import { none, validate } from '../lib/validate.js';
import { mobileAppAuth, mobileRateLimit } from '../mobile/auth.js';
import { CommissioningConfigSchema, getCommissioningConfig, lookupBookingForMobile, normaliseBookingId } from '../services/commissioning.js';

/** Raw param; the format check (400 INVALID_BOOKING_ID) happens in normaliseBookingId. */
const LookupParams = z.object({ bookingId: z.string().max(200) }).strict();

/**
 * /api/v1/mobile/commissioning. Built per app so each app instance has its own rate-limit counters.
 * Lookup: 30 / 10 min per device + IP. Other routes: 120 / 10 min.
 */
export function createMobileCommissioningRouter() {
  const router = Router();
  const lookupLimit = mobileRateLimit(30);
  const generalLimit = mobileRateLimit(120);

  router.use(mobileAppAuth);

  router.get('/config', generalLimit, validate({ query: none }), async (_req, res) => {
    res.json(CommissioningConfigSchema.parse(await getCommissioningConfig()));
  });

  router.get('/bookings/:bookingId', lookupLimit, validate({ params: LookupParams, query: none }), async (req, res) => {
    const bookingId = normaliseBookingId(String(req.params.bookingId));
    res.json(await lookupBookingForMobile(bookingId, req.mobile!.deviceId));
  });

  return router;
}
