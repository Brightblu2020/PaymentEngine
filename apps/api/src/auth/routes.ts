import { Router, type CookieOptions } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { env } from '../env.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import { none, validate } from '../lib/validate.js';
import { authProvider, AuthError } from './index.js';
import { anySignedIn, requireAuth, SESSION_COOKIE } from './middleware.js';
import { SESSION_TTL_SECONDS } from './passwordProvider.js';
import { appLink, checkToken, issueToken, linkError, sendAccountEmail, usePasswordLink } from '../services/accounts.js';
import { prisma } from '../lib/db.js';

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
      if (e.code === 'USER_INVITED') throw new HttpError(403, 'USER_INVITED', 'Please set your password using the link in your invite email');
      if (e.code === 'ACCOUNT_LOCKED') {
        const minutes = Math.max(1, Math.ceil(((e.until?.getTime() ?? Date.now()) - Date.now()) / 60_000));
        throw new HttpError(423, 'ACCOUNT_LOCKED', `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}, or reset your password`, { lockedUntil: e.until?.toISOString() ?? null });
      }
      if (e.code === 'ROLE_NOT_ENABLED') throw new HttpError(403, 'ROLE_NOT_ENABLED', 'This role is not enabled yet');
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Wrong email or password');
    }
    throw e;
  }
});

/** The signed-in user and their effective permissions (the UI hides what they cannot use; the API enforces it). */
authRouter.get('/me', validate({ query: none }), requireAuth, async (req, res) => {
  const own = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { themePreference: true } });
  // preferences.theme: LIGHT / DARK / SYSTEM, or null when the user never chose one (the web app then shows dark).
  res.json({ user: req.user, permissions: [...(req.permissions ?? [])].sort(), preferences: { theme: own?.themePreference ?? null } });
});

/** Step 7c: the signed-in user's own preferences (theme). Any org type; audited like the OEM switcher. */
const PreferencesBody = z.object({ theme: z.enum(['LIGHT', 'DARK', 'SYSTEM']) }).strict();
authRouter.patch('/me/preferences', requireAuth, anySignedIn, validate({ body: PreferencesBody, query: none }), async (req, res) => {
  const { theme } = PreferencesBody.parse(req.body);
  const user = req.user!;
  const before = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { themePreference: true } });
  if (before.themePreference !== theme) {
    await prisma.$transaction([
      prisma.user.update({ where: { id: user.id }, data: { themePreference: theme } }),
      prisma.auditLog.create({ data: { actorId: user.id, actorRole: user.role, action: 'USER_THEME_CHANGED', entityType: 'user', entityId: user.id, before: { theme: before.themePreference }, after: { theme }, ip: req.ip ?? null } }),
    ]);
  }
  res.json({ preferences: { theme } });
});

authRouter.post('/logout', validate({ query: none }), requireAuth, async (req, res) => {
  res.clearCookie(SESSION_COOKIE, cookieOptions);
  await audit({ actorId: req.user!.id, actorRole: req.user!.role, action: 'LOGOUT', entityType: 'user', entityId: req.user!.id, ip: req.ip });
  res.json({ ok: true });
});

/* ---------- Step 7a: set password from an invite link (public; the token is the proof) ---------- */

const linkLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (_req, _res, next) => next(new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts. Try again in 15 minutes')),
});
const LinkQuery = z.object({ token: z.string().min(1).max(200), type: z.enum(['invite', 'reset']) }).strict();
const SetPasswordBody = z.object({ token: z.string().min(1).max(200), password: z.string().min(1).max(200) }).strict();

/** Who a link is for (name and email, shown read-only), or 410 LINK_INVALID / LINK_EXPIRED / LINK_USED. */
authRouter.get('/link', linkLimiter, validate({ query: LinkQuery }), async (req, res) => {
  const q = LinkQuery.parse(req.query);
  const c = await checkToken(prisma, q.token, q.type === 'invite' ? 'INVITE' : 'RESET');
  if (c.problem) linkError(c.problem);
  res.json({ type: q.type, name: c.row!.user.name, email: c.row!.user.email, expiresAt: c.row!.expiresAt });
});

/** Invite link: sets the first password (rules: 10+ characters, a letter and a number, not the email). The user then signs in. */
authRouter.post('/set-password', linkLimiter, validate({ body: SetPasswordBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof SetPasswordBody>;
  const user = await usePasswordLink('INVITE', b.token, b.password, req.ip);
  res.json({ ok: true, email: user.email });
});

/* ---------- Step 7a: forgot and reset password ---------- */

const FORGOT_MESSAGE = "If an account exists for this email, you'll receive a reset link";
const ForgotBody = z.object({ email: z.string().trim().toLowerCase().email('Enter a valid email').max(254) }).strict();
const hourLimit = (limit: number, key: (req: import('express').Request) => string) =>
  rateLimit({
    windowMs: 60 * 60 * 1000,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: key,
    handler: (_req, _res, next) => next(new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Too many reset requests. Try again in an hour')),
  });
/** At most 10 requests per IP and 3 per email address per hour. */
const forgotPerIp = hourLimit(10, (req) => `ip:${req.ip ?? 'none'}`);
const forgotPerEmail = hourLimit(3, (req) => `email:${String((req.body as { email?: unknown })?.email ?? '').trim().toLowerCase()}`);

/**
 * Always the same answer, so it never reveals whether an account exists. Only an ACTIVE user gets a reset link
 * (60 min, single use; older reset links stop working). The email is sent in the background.
 */
authRouter.post('/forgot-password', forgotPerIp, validate({ body: ForgotBody, query: none }), forgotPerEmail, async (req, res) => {
  const { email } = req.body as z.infer<typeof ForgotBody>;
  const user = await prisma.user.findUnique({ where: { email } });
  if (user && user.status === 'ACTIVE' && user.active && !user.isService) {
    const { token } = await prisma.$transaction(async (tx) => {
      const t = await issueToken(tx, user.id, 'RESET', req.ip);
      await tx.auditLog.create({ data: { action: 'PASSWORD_RESET_REQUESTED', entityType: 'user', entityId: user.id, after: { email: user.email }, ip: req.ip } });
      return t;
    });
    void sendAccountEmail('RESET', user, appLink('/reset-password', token)).catch(() => undefined);
  }
  res.json({ ok: true, message: FORGOT_MESSAGE });
});

/** Reset link: new password; every other reset link and every session of the user end; "password changed" email. */
authRouter.post('/reset-password', linkLimiter, validate({ body: SetPasswordBody, query: none }), async (req, res) => {
  const b = req.body as z.infer<typeof SetPasswordBody>;
  const user = await usePasswordLink('RESET', b.token, b.password, req.ip);
  res.json({ ok: true, email: user.email });
});
