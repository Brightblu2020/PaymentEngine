import { Router, type CookieOptions } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { env } from '../env.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import { none, validate } from '../lib/validate.js';
import { authProvider, AuthError } from './index.js';
import { requireAuth, SESSION_COOKIE } from './middleware.js';
import { SESSION_TTL_SECONDS } from './testProvider.js';

const cookieOptions: CookieOptions = {
  httpOnly: true,
  secure: env.isProd,
  sameSite: 'lax',
  path: '/',
};

const LoginBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(200),
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  handler: (_req, _res, next) => next(new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Too many login attempts. Try again in 15 minutes')),
});

export const authRouter = Router();

authRouter.get('/config', validate({ query: none }), (_req, res) => {
  res.json({ mode: authProvider.mode, razorpayMode: env.RAZORPAY_MODE, devTools: env.devToolsEnabled });
});

authRouter.post('/login', loginLimiter, validate({ body: LoginBody, query: none }), async (req, res) => {
  const { email, password } = req.body as z.infer<typeof LoginBody>;
  try {
    const { user, token } = await authProvider.login({ email, password });
    res.cookie(SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_TTL_SECONDS * 1000 });
    await audit({ actorId: user.id, actorRole: user.role, action: 'LOGIN', entityType: 'user', entityId: user.id, ip: req.ip });
    res.json({ user });
  } catch (e) {
    if (e instanceof AuthError) {
      await audit({ action: 'LOGIN_FAILED', entityType: 'user', after: { email, reason: e.code }, ip: req.ip });
      if (e.code === 'USER_INACTIVE') throw new HttpError(403, 'USER_INACTIVE', 'This account is inactive. Contact an admin');
      if (e.code === 'ROLE_NOT_ENABLED') throw new HttpError(403, 'ROLE_NOT_ENABLED', 'This role is not enabled yet');
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Wrong email or password');
    }
    throw e;
  }
});

/** The signed-in user and their effective permissions (the UI hides what they cannot use; the API enforces it). */
authRouter.get('/me', validate({ query: none }), requireAuth, (req, res) => {
  res.json({ user: req.user, permissions: [...(req.permissions ?? [])].sort() });
});

authRouter.post('/logout', validate({ query: none }), requireAuth, async (req, res) => {
  res.clearCookie(SESSION_COOKIE, cookieOptions);
  await audit({ actorId: req.user!.id, actorRole: req.user!.role, action: 'LOGOUT', entityType: 'user', entityId: req.user!.id, ip: req.ip });
  res.json({ ok: true });
});
