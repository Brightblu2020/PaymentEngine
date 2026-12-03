import { createHash } from 'node:crypto';
import type { RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { hashMatches, parseKey } from './keys.js';

/** The partner system calling /api/partner/v1 (set by partnerAuth). */
export type PartnerActor = {
  clientId: string;
  clientName: string;
  oemIds: string[];
  /** Non-login user the client acts as (refund requests, cancels, audit). */
  serviceUserId: string;
};

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      partner?: PartnerActor;
    }
  }
}

const LAST_USED_EVERY_MS = 60_000;

/** X-API-Key → active key of an active client with a service user. Partner code runs unscoped: filter by oemIds. */
export const partnerAuth: RequestHandler = async (req, _res, next) => {
  try {
    const key = req.get('X-API-Key') ?? '';
    const parsed = parseKey(key);
    if (!parsed) throw new HttpError(401, 'UNAUTHORIZED', 'Missing or invalid API key');
    const row = await prisma.apiKey.findUnique({
      where: { keyPrefix: parsed.prefix },
      include: { apiClient: { select: { id: true, name: true, status: true, allowedOemIds: true, serviceUserId: true } } },
    });
    const now = new Date();
    if (!row || row.revokedAt || (row.expiresAt && row.expiresAt <= now) || !hashMatches(key, row.keyHash)) {
      throw new HttpError(401, 'UNAUTHORIZED', 'Missing or invalid API key');
    }
    const c = row.apiClient;
    if (c.status !== 'ACTIVE') throw new HttpError(403, 'CLIENT_SUSPENDED', 'This API client is suspended');
    if (!c.serviceUserId || c.allowedOemIds.length === 0) throw new HttpError(403, 'CLIENT_NOT_CONFIGURED', 'This API client is not set up yet');
    req.partner = { clientId: c.id, clientName: c.name, oemIds: c.allowedOemIds, serviceUserId: c.serviceUserId };
    if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > LAST_USED_EVERY_MS) {
      await prisma.apiKey.update({ where: { id: row.id }, data: { lastUsedAt: now } });
    }
    next();
  } catch (e) {
    next(e);
  }
};

/** 60 requests per minute per API client. Use after partnerAuth. */
export const partnerRateLimit: RequestHandler = rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.partner?.clientId ?? req.ip ?? 'none',
  handler: (_req, _res, next) => next(new HttpError(429, 'RATE_LIMITED', 'Too many requests. Retry after the time in the Retry-After header')),
});

const IDEMPOTENCY_RE = /^[A-Za-z0-9_.:-]{8,100}$/;

/**
 * Optional Idempotency-Key header on POSTs. The same key with the same body replays the first response (2xx and 4xx
 * are stored; 5xx is not, so a retry runs again). The same key with another body → 409 IDEMPOTENCY_KEY_REUSED.
 */
export const partnerIdempotency: RequestHandler = async (req, res, next) => {
  try {
    const key = req.get('Idempotency-Key');
    if (!key || req.method !== 'POST' || !req.partner) return next();
    if (!IDEMPOTENCY_RE.test(key)) throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key must be 8-100 characters: letters, digits, - _ . :');
    const clientId = req.partner.clientId;
    const requestHash = createHash('sha256').update(`${req.method} ${req.originalUrl}\n${JSON.stringify(req.body ?? null)}`).digest('hex');

    const existing = await prisma.idempotencyKey.findUnique({ where: { apiClientId_key: { apiClientId: clientId, key } } });
    if (existing) {
      if (existing.requestHash !== requestHash) throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used with a different request');
      if (existing.responseStatus == null) throw new HttpError(409, 'IDEMPOTENCY_IN_PROGRESS', 'The first request with this Idempotency-Key is still running. Retry shortly');
      res.setHeader('Idempotent-Replay', 'true');
      res.status(existing.responseStatus).json(existing.responseSnapshot);
      return;
    }
    let row: { id: string };
    try {
      row = await prisma.idempotencyKey.create({ data: { apiClientId: clientId, key, requestHash }, select: { id: true } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new HttpError(409, 'IDEMPOTENCY_IN_PROGRESS', 'The first request with this Idempotency-Key is still running. Retry shortly');
      }
      throw e;
    }

    const json = res.json.bind(res);
    res.json = (body: unknown) => {
      const status = res.statusCode;
      const save = status < 500
        ? prisma.idempotencyKey.update({ where: { id: row.id }, data: { responseStatus: status, responseSnapshot: body as Prisma.InputJsonValue } })
        : prisma.idempotencyKey.delete({ where: { id: row.id } });
      save.catch((err) => console.error('idempotency save failed', err)).finally(() => json(body));
      return res;
    };
    next();
  } catch (e) {
    next(e);
  }
};
