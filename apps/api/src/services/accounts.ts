import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { AuthTokenType, Prisma, Role, User } from '@prisma/client';
import { env } from '../env.js';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { BCRYPT_COST } from '../auth/passwordProvider.js';
import { accountsAddress, sendEmail } from './email.js';
import { getSettings } from './settingsStore.js';

/**
 * Step 7a: user accounts. Invite links (set password, 72 h) and reset links (60 min) are single-use; only the
 * SHA-256 of a token is stored, and a token never goes into logs, audit entries or error messages.
 */

export const APP_NAME = 'BLUOps Payments Engine';
export const INVITE_HOURS = 72;
export const RESET_MINUTES = 60;
export const ACCOUNT_EMAIL_SETTING = 'account_email_templates';

type Tx = Prisma.TransactionClient;
type Actor = { id: string; role: Role } | null;

/* ---------- tokens ---------- */

export const hashToken = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');

/** A new link token for the user; older unused links of the same type stop working. Returns the plain token. */
export async function issueToken(tx: Tx, userId: string, type: AuthTokenType, ip?: string | null) {
  const now = new Date();
  await tx.authToken.updateMany({ where: { userId, type, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
  const token = randomBytes(32).toString('base64url');
  const ttlMs = type === 'INVITE' ? INVITE_HOURS * 3_600_000 : RESET_MINUTES * 60_000;
  const row = await tx.authToken.create({ data: { userId, type, tokenHash: hashToken(token), expiresAt: new Date(now.getTime() + ttlMs), createdIp: ip ?? null } });
  return { token, expiresAt: row.expiresAt };
}

export type LinkProblem = 'INVALID' | 'EXPIRED' | 'USED';

/** Checks a link token without using it. A revoked, superseded or wrong-type token counts as INVALID. */
export async function checkToken(db: Tx | typeof prisma, token: string, type: AuthTokenType) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return { problem: 'INVALID' as LinkProblem };
  const row = await db.authToken.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: true } });
  if (!row || row.type !== type || row.revokedAt || row.user.isService) return { problem: 'INVALID' as LinkProblem };
  if (row.usedAt) return { problem: 'USED' as LinkProblem };
  if (row.expiresAt <= new Date()) return { problem: 'EXPIRED' as LinkProblem };
  const wanted = type === 'INVITE' ? 'INVITED' : 'ACTIVE';
  if (row.user.status !== wanted) return { problem: 'INVALID' as LinkProblem };
  return { problem: null, row };
}

export function linkError(problem: LinkProblem): never {
  const msg = { INVALID: 'This link is not valid.', EXPIRED: 'This link has expired.', USED: 'This link was already used.' }[problem];
  throw new HttpError(410, `LINK_${problem}`, `${msg} Request a new link.`);
}

/* ---------- password rules ---------- */

/** At least 10 characters with a letter and a number, and not the email (or its name part). Null = fine. */
export function passwordProblem(password: string, email: string): string | null {
  if (password.length < 10) return 'Use at least 10 characters';
  if (password.length > 200) return 'Use at most 200 characters';
  const p = password.toLowerCase();
  const e = email.toLowerCase();
  if (p === e || p === e.split('@')[0]) return 'The password cannot be your email';
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return 'Use at least one letter and one number';
  return null;
}

export const hashPassword = (password: string) => bcrypt.hash(password, BCRYPT_COST);

/* ---------- account emails (global, Settings → Email → Account emails) ---------- */

export type AccountEmailKey = 'INVITE' | 'RESET' | 'PASSWORD_CHANGED';
export type AccountTemplate = { subject: string; body: string };
export const ACCOUNT_PLACEHOLDERS = ['name', 'link', 'expiry_hours', 'expiry_minutes', 'app_name', 'support_contact'] as const;

export const DEFAULT_ACCOUNT_TEMPLATES: Record<AccountEmailKey, AccountTemplate> = {
  INVITE: {
    subject: "You're invited to {app_name}",
    body: 'Hi {name},\n\nYou have been added to {app_name}. Set your password with the link below to sign in.\n\n{link}\n\nThe link works once and expires in {expiry_hours} hours. If you did not expect this email, ignore it or contact {support_contact}.',
  },
  RESET: {
    subject: 'Reset your {app_name} password',
    body: 'Hi {name},\n\nWe received a request to reset your {app_name} password. Use the link below to choose a new one.\n\n{link}\n\nThe link works once and expires in {expiry_minutes} minutes. If you did not ask for this, ignore this email: your password stays the same.',
  },
  PASSWORD_CHANGED: {
    subject: 'Your {app_name} password was changed',
    body: 'Hi {name},\n\nThe password of your {app_name} account was just changed, and every open session was signed out.\n\nIf this was not you, contact {support_contact} at once.',
  },
};

export const ACCOUNT_EMAIL_KIND = { INVITE: 'ACCOUNT_INVITE', RESET: 'ACCOUNT_RESET', PASSWORD_CHANGED: 'ACCOUNT_PASSWORD_CHANGED' } as const;

export async function loadAccountTemplates(db: Tx | typeof prisma = prisma) {
  const s = await getSettings([ACCOUNT_EMAIL_SETTING, 'email_support_contact'], db);
  const saved = (s[ACCOUNT_EMAIL_SETTING] ?? {}) as Partial<Record<AccountEmailKey, AccountTemplate>>;
  const templates = Object.fromEntries((Object.keys(DEFAULT_ACCOUNT_TEMPLATES) as AccountEmailKey[]).map((k) => [k, { ...DEFAULT_ACCOUNT_TEMPLATES[k], ...(saved[k] ?? {}) }])) as Record<AccountEmailKey, AccountTemplate>;
  return { templates, supportContact: String(s.email_support_contact ?? '') };
}

export const unknownAccountPlaceholders = (text: string) =>
  [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!))].filter((k) => !(ACCOUNT_PLACEHOLDERS as readonly string[]).includes(k));

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Plain account email (not a booking thread): the body text with the link as a button. */
export function renderAccountEmail(body: string, link: string | null) {
  const parts = body.split('\n\n').map((p) => (link && p.trim() === link ? `<p style="margin:20px 0"><a href="${esc(link)}" style="background:#1d4ed8;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Open the link</a></p><p style="font-size:12px;color:#6b7280;word-break:break-all">${esc(link)}</p>` : `<p style="margin:0 0 12px;line-height:1.5">${esc(p).replace(/\n/g, '<br/>')}</p>`));
  const html = `<!doctype html><html><body style="margin:0;background:#f4f6fb;font-family:Arial,Helvetica,sans-serif;color:#0e1220">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px">
<table width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:#101a45;color:#ffffff;padding:16px 24px;font-weight:bold;letter-spacing:1px">BRIGHTBLU <span style="color:#01c1e3">${esc(APP_NAME.toUpperCase())}</span></td></tr>
<tr><td style="padding:24px">${parts.join('')}</td></tr>
</table></td></tr></table></body></html>`;
  return { html, text: body };
}

/** Sender of account emails: AUTH_EMAIL_FROM, or the accounts address with the app's display name. */
export function accountSender(): { fromName: string; fromAddress: string } {
  const custom = env.AUTH_EMAIL_FROM.trim();
  const m = custom.match(/^(.*)<([^>]+)>$/);
  if (m) return { fromName: m[1]!.trim().replace(/^"|"$/g, '') || `BRIGHTBLU – ${APP_NAME}`, fromAddress: m[2]!.trim() };
  return { fromName: `BRIGHTBLU – ${APP_NAME}`, fromAddress: custom || accountsAddress() };
}

/** Sends one account email. The link (with its token) goes only into the email body. */
export async function sendAccountEmail(key: AccountEmailKey, user: { name: string; email: string }, link: string | null) {
  const { templates, supportContact } = await loadAccountTemplates();
  const vars: Record<string, string> = { name: user.name, link: link ?? '', expiry_hours: String(INVITE_HOURS), expiry_minutes: String(RESET_MINUTES), app_name: APP_NAME, support_contact: supportContact };
  const fill = (t: string) => t.replace(/\{(\w+)\}/g, (all, k: string) => vars[k] ?? all);
  const body = fill(templates[key].body);
  const { html, text } = renderAccountEmail(body, link);
  await sendEmail({ to: [user.email], subject: fill(templates[key].subject), html, text, template: ACCOUNT_EMAIL_KIND[key], ...accountSender() });
}

export const appLink = (path: '/set-password' | '/reset-password', token: string) => `${env.APP_BASE_URL.replace(/\/+$/, '')}${path}?token=${encodeURIComponent(token)}`;

/* ---------- invite, resend, revoke, disable, enable ---------- */

export type NewAccount = {
  email: string;
  name: string;
  phone: string;
  designation: string;
  role: Role;
  orgType: User['orgType'];
  oemId?: string | null;
  dealerId?: string | null;
};

/** Creates an INVITED user (no password) and an invite token, inside the caller's transaction. */
export async function createInvitedUserTx(tx: Tx, a: NewAccount, actor: { id: string; role: Role }, ip?: string | null) {
  const now = new Date();
  const user = await tx.user.create({
    data: { email: a.email, name: a.name, phone: a.phone, designation: a.designation, role: a.role, orgType: a.orgType, oemId: a.oemId ?? null, dealerId: a.dealerId ?? null, status: 'INVITED', passwordHash: null, invitedById: actor.id, invitedAt: now },
  });
  const { token } = await issueToken(tx, user.id, 'INVITE', ip);
  return { user, token };
}

/** After commit: email the invite. A failed email leaves the user INVITED; the Admin can resend. */
export async function deliverInvite(user: { id: string; name: string; email: string }, token: string, actor: Actor, ip?: string | null) {
  try {
    await sendAccountEmail('INVITE', user, appLink('/set-password', token));
    await prisma.auditLog.create({ data: { actorId: actor?.id ?? null, actorRole: actor?.role ?? null, action: 'USER_INVITE_SENT', entityType: 'user', entityId: user.id, after: { email: user.email, expiresInHours: INVITE_HOURS }, ip: ip ?? null } });
    return 'SENT' as const;
  } catch {
    return 'FAILED' as const;
  }
}

async function loadManaged(db: Tx | typeof prisma, userId: string) {
  const u = await db.user.findUnique({ where: { id: userId } });
  if (!u || u.isService) throw new HttpError(404, 'NOT_FOUND', 'User not found');
  return u;
}

/** A new invite link (the old one stops working). Only for INVITED users. */
export async function resendInvite(userId: string, actor: { id: string; role: Role }, ip?: string | null) {
  const { user, token } = await prisma.$transaction(async (tx) => {
    const u = await loadManaged(tx, userId);
    if (u.status !== 'INVITED') throw new HttpError(409, 'NOT_INVITED', 'Only an invited user (password not set yet) can get a new invite');
    const t = await issueToken(tx, u.id, 'INVITE', ip);
    await tx.user.update({ where: { id: u.id }, data: { invitedAt: new Date(), invitedById: actor.id } });
    await tx.auditLog.create({ data: { actorId: actor.id, actorRole: actor.role, action: 'USER_INVITE_RESENT', entityType: 'user', entityId: u.id, after: { email: u.email }, ip: ip ?? null } });
    return { user: u, token: t.token };
  });
  return deliverInvite(user, token, actor, ip);
}

/** The open invite link stops working. The user stays INVITED; Resend gives a new link. */
export async function revokeInvite(userId: string, actor: { id: string; role: Role }, ip?: string | null) {
  await prisma.$transaction(async (tx) => {
    const u = await loadManaged(tx, userId);
    if (u.status !== 'INVITED') throw new HttpError(409, 'NOT_INVITED', 'This user has no open invite');
    const r = await tx.authToken.updateMany({ where: { userId: u.id, type: 'INVITE', usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.auditLog.create({ data: { actorId: actor.id, actorRole: actor.role, action: 'USER_INVITE_REVOKED', entityType: 'user', entityId: u.id, after: { email: u.email, links: r.count }, ip: ip ?? null } });
  });
}

/**
 * The fields to write when a user is disabled or enabled. Disable: DISABLED, open links revoked (by the caller),
 * session_version and permissions_version bumped so open sessions end on their next request. Enable: ACTIVE when a
 * password is set, else INVITED.
 */
export function statusChange(current: Pick<User, 'passwordHash'>, enable: boolean): Prisma.UserUpdateInput {
  return enable
    ? { active: true, status: current.passwordHash ? 'ACTIVE' : 'INVITED', failedLoginCount: 0, lockedUntil: null, permissionsVersion: { increment: 1 } }
    : { active: false, status: 'DISABLED', sessionVersion: { increment: 1 }, permissionsVersion: { increment: 1 } };
}

export async function revokeOpenLinks(tx: Tx, userId: string) {
  await tx.authToken.updateMany({ where: { userId, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
}

/* ---------- set password (invite) and reset password ---------- */

/**
 * Uses a link: checks it under a row lock, sets the password and marks the link used. Invite: INVITED → ACTIVE.
 * Reset: other reset links end, session_version is bumped (every session signs out). Audited (never the token).
 */
export async function usePasswordLink(type: AuthTokenType, token: string, password: string, ip?: string | null) {
  const hashed = hashToken(token);
  const out = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM auth_tokens WHERE token_hash = ${hashed} FOR UPDATE`;
    const c = await checkToken(tx, token, type);
    if (c.problem) linkError(c.problem);
    const row = c.row!;
    const problem = passwordProblem(password, row.user.email);
    if (problem) throw new HttpError(422, 'WEAK_PASSWORD', problem);
    const now = new Date();
    await tx.authToken.update({ where: { id: row.id }, data: { usedAt: now } });
    await tx.authToken.updateMany({ where: { userId: row.userId, type, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
    const user = await tx.user.update({
      where: { id: row.userId },
      data: {
        passwordHash: await hashPassword(password),
        passwordSetAt: now,
        failedLoginCount: 0,
        lockedUntil: null,
        ...(type === 'INVITE' ? { status: 'ACTIVE', active: true } : { sessionVersion: { increment: 1 } }),
      },
    });
    await tx.auditLog.create({
      data: { actorId: user.id, actorRole: user.role, action: type === 'INVITE' ? 'PASSWORD_SET' : 'PASSWORD_RESET', entityType: 'user', entityId: user.id, after: { email: user.email, status: user.status }, ip: ip ?? null },
    });
    return user;
  });
  if (type === 'RESET') await sendAccountEmail('PASSWORD_CHANGED', out, null).catch(() => undefined);
  return out;
}

/* ---------- list view ---------- */

export type InviteState = 'INVITED' | 'INVITE_EXPIRED' | 'INVITE_REVOKED' | 'ACTIVE' | 'DISABLED';

/** Status for the Users list: INVITED users show whether their latest invite link expired or was revoked. */
export function inviteState(u: { status: User['status'] }, latestInvite: { expiresAt: Date; usedAt: Date | null; revokedAt: Date | null } | null | undefined): InviteState {
  if (u.status !== 'INVITED') return u.status;
  if (!latestInvite) return 'INVITE_REVOKED';
  if (latestInvite.revokedAt) return 'INVITE_REVOKED';
  if (latestInvite.expiresAt <= new Date()) return 'INVITE_EXPIRED';
  return 'INVITED';
}

/** Include for user queries: the latest invite link (for inviteState). */
export const LATEST_INVITE = { authTokens: { where: { type: 'INVITE' as const }, orderBy: { createdAt: 'desc' as const }, take: 1, select: { expiresAt: true, usedAt: true, revokedAt: true } } };
