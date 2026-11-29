import type { RequestHandler } from 'express';
import { z, type ZodTypeAny } from 'zod';

type Schemas = { body?: ZodTypeAny; query?: ZodTypeAny; params?: ZodTypeAny };

/** Empty object schema that rejects any unexpected keys. */
export const none = z.object({}).strict();

/** Validates body, query and params. Every route must use this. Validated body is written back to req.body. */
export const validate =
  (schemas: Schemas): RequestHandler =>
  (req, _res, next) => {
    if (schemas.body) req.body = schemas.body.parse(req.body ?? {});
    if (schemas.query) schemas.query.parse(req.query ?? {});
    if (schemas.params) schemas.params.parse(req.params ?? {});
    next();
  };
