import { Router, type RequestHandler } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { HttpError } from '../lib/errors.js';
import { none, validate } from '../lib/validate.js';
import { mobileAppAuth, mobileRateLimit } from '../mobile/auth.js';
import { CommissioningConfigSchema, getCommissioningConfig, lookupBookingForMobile, normaliseBookingId } from '../services/commissioning.js';
import {
  cancelCommissioning,
  getStatus,
  PhotoFields,
  reportFileName,
  reportForDevice,
  StartBody,
  startCommissioning,
  submitCommissioning,
  UpdateBody,
  updateCommissioning,
  uploadPhoto,
} from '../services/commissioningFlow.js';
import { readStored } from '../services/storage.js';

/** Raw param; the format check (400 INVALID_BOOKING_ID) happens in normaliseBookingId. */
const LookupParams = z.object({ bookingId: z.string().max(200) }).strict();
const IdParams = z.object({ id: z.string().uuid() }).strict();

/** Multipart parser for one JPEG. The size limit comes from config.photoRules.maxBytes. */
const photoUpload: RequestHandler = async (req, res, next) => {
  try {
    const { photoRules } = await getCommissioningConfig();
    multer({ storage: multer.memoryStorage(), limits: { fileSize: photoRules.maxBytes, files: 1, fields: 10, fieldSize: 1024, parts: 12 } }).single('file')(req, res, (err: unknown) => {
      if (!err) return next();
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, 'PHOTO_TOO_LARGE', `Photo is larger than ${photoRules.maxBytes} bytes`, { maxBytes: photoRules.maxBytes }));
        return next(new HttpError(400, 'INVALID_UPLOAD', err.message, { code: err.code }));
      }
      next(err);
    });
  } catch (e) {
    next(e);
  }
};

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

  router.post('/', generalLimit, validate({ body: StartBody, query: none }), async (req, res) => {
    const r = await startCommissioning(req, req.body as z.infer<typeof StartBody>);
    res.status(r.status).json(r.body);
  });

  router.get('/:id', generalLimit, validate({ params: IdParams, query: none }), async (req, res) => {
    res.json(await getStatus(req, String(req.params.id)));
  });

  router.patch('/:id', generalLimit, validate({ params: IdParams, body: UpdateBody, query: none }), async (req, res) => {
    res.json(await updateCommissioning(req, String(req.params.id), req.body as z.infer<typeof UpdateBody>));
  });

  router.post('/:id/photos', generalLimit, validate({ params: IdParams, query: none }), photoUpload, async (req, res) => {
    if (!req.file) throw new HttpError(400, 'INVALID_UPLOAD', 'The "file" part is required');
    const fields = PhotoFields.parse(req.body ?? {});
    res.status(201).json(await uploadPhoto(req, String(req.params.id), fields, req.file));
  });

  router.post('/:id/submit', generalLimit, validate({ params: IdParams, body: none, query: none }), async (req, res) => {
    res.json(await submitCommissioning(req, String(req.params.id)));
  });

  router.post('/:id/cancel', generalLimit, validate({ params: IdParams, body: none, query: none }), async (req, res) => {
    res.json(await cancelCommissioning(req, String(req.params.id)));
  });

  router.get('/:id/report.pdf', generalLimit, validate({ params: IdParams, query: none }), async (req, res) => {
    const c = await reportForDevice(String(req.params.id), req.mobile!.deviceId);
    res.type('application/pdf').attachment(reportFileName(c.booking.oemBookingId)).send(await readStored(c.reportPdfPath!));
  });

  return router;
}
