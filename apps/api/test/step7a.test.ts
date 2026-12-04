/**
 * Step 7a: invite with a set-password link, forgot / reset password, login lockout, disabling ends sessions,
 * account email templates. Tokens are stored hashed and never written to logs, audit or email logs.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { hashToken } from '../src/services/accounts.js';
import { getEmailSender, setEmailSender, type EmailSender, type OutgoingEmail } from '../src/services/email.js';
import { createDealer, HONDA_OEM_ID, resetDb, userWithCookie } from './helpers.js';

const app = createApp();
const GOOD = 'Strong-Pass-2026';
let admin = { id: '', cookie: '' };

const mails: OutgoingEmail[] = [];
const original = getEmailSender();
class Recorder implements EmailSender {
  async send(mail: OutgoingEmail & { messageId: string }) {
    mails.push(mail);
    return { messageId: mail.messageId };
  }
}
/** The token in the latest email to `to` of the given kind. */
const tokenFor = (to: string, template: OutgoingEmail['template']) => {
  const m = [...mails].reverse().find((x) => x.to.includes(to) && x.template === template);
  return m?.text.match(/token=([A-Za-z0-9_-]+)/)?.[1] ?? null;
};
const invite = (body: Record<string, unknown>) => request(app).post('/api/v1/users').set('Cookie', admin.cookie).send({ phone: '9820022233', designation: 'Executive', role: 'OPERATIONS', ...body });
const login = (email: string, password: string) => request(app).post('/api/v1/auth/login').send({ email, password });
const cookieOf = (r: request.Response) => r.headers['set-cookie'] as unknown as string[];
const until = async (fn: () => unknown) => {
  for (let i = 0; i < 50 && !fn(); i++) await new Promise((r) => setTimeout(r, 20));
};

beforeAll(async () => {
  await resetDb();
  setEmailSender(new Recorder());
  admin = await userWithCookie('ADMIN');
});
afterAll(() => setEmailSender(original));

describe('invite → set password → sign in', () => {
  it('emails a 72-hour single-use link, stores only its hash, and an invited user cannot sign in before', async () => {
    mails.length = 0;
    const r = await invite({ email: 'Asha@BrightBlu.test', name: 'Asha Rao' }).expect(201);
    expect(r.body).toMatchObject({ email: 'asha@brightblu.test', status: 'INVITED', inviteState: 'INVITED', phone: '9820022233', designation: 'Executive', inviteEmail: 'SENT' });
    const mail = mails.find((m) => m.template === 'ACCOUNT_INVITE')!;
    expect(mail.subject).toBe("You're invited to BLUOps Payments Engine");
    expect(mail.fromName).toBe('BRIGHTBLU – BLUOps Payments Engine');
    const token = tokenFor('asha@brightblu.test', 'ACCOUNT_INVITE')!;
    expect(mail.text).toContain(`http://localhost:5173/set-password?token=${token}`);

    const row = await prisma.authToken.findFirstOrThrow({ where: { userId: r.body.id, type: 'INVITE' } });
    expect(row.tokenHash).toBe(hashToken(token));
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeGreaterThan(71.9 * 3600_000);
    // The token itself is nowhere in the database.
    const dump = JSON.stringify([await prisma.auditLog.findMany(), await prisma.emailLog.findMany(), await prisma.authToken.findMany()]);
    expect(dump).not.toContain(token);

    const early = await login('asha@brightblu.test', GOOD);
    expect(early.status).toBe(403);
    expect(early.body.error.code).toBe('USER_INVITED');

    const info = await request(app).get(`/api/v1/auth/link?type=invite&token=${token}`).expect(200);
    expect(info.body).toMatchObject({ name: 'Asha Rao', email: 'asha@brightblu.test' });
    for (const [pw, msg] of [['short1', '10 characters'], ['onlyletterslong', 'letter and one number'], ['asha@brightblu.test', 'cannot be your email']]) {
      const bad = await request(app).post('/api/v1/auth/set-password').send({ token, password: pw }).expect(422);
      expect(bad.body.error.message).toContain(msg);
    }
    await request(app).post('/api/v1/auth/set-password').send({ token, password: GOOD }).expect(200);
    const u = await prisma.user.findUniqueOrThrow({ where: { id: r.body.id } });
    expect(u).toMatchObject({ status: 'ACTIVE', active: true });
    expect(u.passwordSetAt).not.toBeNull();
    expect((await request(app).post('/api/v1/auth/set-password').send({ token, password: GOOD }).expect(410)).body.error.code).toBe('LINK_USED');
    await login('asha@brightblu.test', GOOD).expect(200);
    expect((await prisma.auditLog.findMany({ where: { entityId: r.body.id } })).map((a) => a.action)).toEqual(expect.arrayContaining(['USER_CREATED', 'USER_INVITE_SENT', 'PASSWORD_SET', 'LOGIN']));
  });

  it('an expired link is refused and shown as "Invite expired"; a resend gives a new link and kills the old one', async () => {
    const r = await invite({ email: 'ravi@brightblu.test', name: 'Ravi' }).expect(201);
    const first = tokenFor('ravi@brightblu.test', 'ACCOUNT_INVITE')!;
    await prisma.authToken.updateMany({ where: { userId: r.body.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await request(app).get(`/api/v1/auth/link?type=invite&token=${first}`).expect(410)).body.error.code).toBe('LINK_EXPIRED');
    const list = await request(app).get('/api/v1/users?orgType=ALL').set('Cookie', admin.cookie).expect(200);
    expect(list.body.items.find((u: { id: string }) => u.id === r.body.id).inviteState).toBe('INVITE_EXPIRED');

    await request(app).post(`/api/v1/users/${r.body.id}/resend-invite`).set('Cookie', admin.cookie).expect(200);
    const second = tokenFor('ravi@brightblu.test', 'ACCOUNT_INVITE')!;
    expect(second).not.toBe(first);
    expect((await request(app).post('/api/v1/auth/set-password').send({ token: first, password: GOOD }).expect(410)).body.error.code).toBe('LINK_INVALID');
    await request(app).post('/api/v1/auth/set-password').send({ token: second, password: GOOD }).expect(200);
  });

  it('a revoked invite cannot be used', async () => {
    const r = await invite({ email: 'meera@brightblu.test', name: 'Meera' }).expect(201);
    const token = tokenFor('meera@brightblu.test', 'ACCOUNT_INVITE')!;
    const rev = await request(app).post(`/api/v1/users/${r.body.id}/revoke-invite`).set('Cookie', admin.cookie).expect(200);
    expect(rev.body.inviteState).toBe('INVITE_REVOKED');
    expect((await request(app).post('/api/v1/auth/set-password').send({ token, password: GOOD }).expect(410)).body.error.code).toBe('LINK_INVALID');
  });

  it('invites OEM and dealer users from the same screen, with every required field', async () => {
    const dealer = await createDealer({ name: 'Pune Honda', emails: ['acc@pune.example'] }, 'INV-PUN');
    const oem = await invite({ email: 'oem.user@honda.test', name: 'OEM User', orgType: 'OEM', role: 'OEM_USER', oemId: HONDA_OEM_ID }).expect(201);
    expect(oem.body).toMatchObject({ orgType: 'OEM', role: 'OEM_USER', oemId: HONDA_OEM_ID, status: 'INVITED' });
    const d = await invite({ email: 'dealer.user@pune.test', name: 'Dealer User', orgType: 'DEALER', role: 'DEALER_USER', oemId: HONDA_OEM_ID, dealerId: dealer.id }).expect(201);
    expect(d.body).toMatchObject({ orgType: 'DEALER', dealerId: dealer.id });
    const bad = await request(app).post('/api/v1/users').set('Cookie', admin.cookie).send({ email: 'x@y.test', name: 'X', role: 'OPERATIONS' }).expect(400);
    expect(Object.keys(bad.body.error.details)).toEqual(expect.arrayContaining(['phone', 'designation']));
    expect((await invite({ email: 'x2@y.test', name: 'X', orgType: 'DEALER', role: 'DEALER_USER', oemId: HONDA_OEM_ID }).expect(400)).body.error.details.dealerId).toBeDefined();
  });
});

describe('forgot and reset password', () => {
  it('answers the same for known and unknown emails; only an ACTIVE user gets a 60-minute link', async () => {
    mails.length = 0;
    const known = await request(app).post('/api/v1/auth/forgot-password').send({ email: 'asha@brightblu.test' }).expect(200);
    const unknown = await request(app).post('/api/v1/auth/forgot-password').send({ email: 'nobody@brightblu.test' }).expect(200);
    const invited = await request(app).post('/api/v1/auth/forgot-password').send({ email: 'meera@brightblu.test' }).expect(200);
    expect(unknown.body).toEqual(known.body);
    expect(invited.body).toEqual(known.body);
    await until(() => tokenFor('asha@brightblu.test', 'ACCOUNT_RESET'));
    expect(tokenFor('asha@brightblu.test', 'ACCOUNT_RESET')).not.toBeNull();
    expect(mails.filter((m) => m.template === 'ACCOUNT_RESET')).toHaveLength(1);
    const meera = await prisma.user.findUniqueOrThrow({ where: { email: 'meera@brightblu.test' } });
    expect(await prisma.authToken.count({ where: { userId: meera.id, type: 'RESET' } })).toBe(0);
    const row = await prisma.authToken.findFirstOrThrow({ where: { type: 'RESET', user: { email: 'asha@brightblu.test' } } });
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeLessThanOrEqual(60 * 60_000 + 1000);
  });

  it('a reset ends every session, kills other reset links and emails "password changed"', async () => {
    const session = cookieOf(await login('asha@brightblu.test', GOOD).expect(200));
    await request(app).get('/api/v1/auth/me').set('Cookie', session).expect(200);
    mails.length = 0;
    await request(app).post('/api/v1/auth/forgot-password').send({ email: 'asha@brightblu.test' }).expect(200);
    await until(() => tokenFor('asha@brightblu.test', 'ACCOUNT_RESET'));
    const older = tokenFor('asha@brightblu.test', 'ACCOUNT_RESET')!;
    await request(app).post('/api/v1/auth/forgot-password').send({ email: 'asha@brightblu.test' }).expect(200);
    await until(() => mails.filter((m) => m.template === 'ACCOUNT_RESET').length === 2);
    const latest = tokenFor('asha@brightblu.test', 'ACCOUNT_RESET')!;
    expect((await request(app).post('/api/v1/auth/reset-password').send({ token: older, password: 'New-Pass-2026x' }).expect(410)).body.error.code).toBe('LINK_INVALID');

    await request(app).post('/api/v1/auth/reset-password').send({ token: latest, password: 'New-Pass-2026x' }).expect(200);
    await request(app).get('/api/v1/auth/me').set('Cookie', session).expect(401);
    expect(mails.some((m) => m.template === 'ACCOUNT_PASSWORD_CHANGED' && m.to.includes('asha@brightblu.test'))).toBe(true);
    await login('asha@brightblu.test', GOOD).expect(401);
    await login('asha@brightblu.test', 'New-Pass-2026x').expect(200);
    expect((await request(app).post('/api/v1/auth/reset-password').send({ token: latest, password: 'Other-Pass-2026' }).expect(410)).body.error.code).toBe('LINK_USED');
  });

  it('allows at most 3 reset requests per email per hour', async () => {
    for (let i = 0; i < 3; i++) await request(app).post('/api/v1/auth/forgot-password').send({ email: 'limit@brightblu.test' }).expect(200);
    expect((await request(app).post('/api/v1/auth/forgot-password').send({ email: 'limit@brightblu.test' }).expect(429)).body.error.code).toBe('TOO_MANY_ATTEMPTS');
  });
});

describe('lockout, disable and enable', () => {
  it('five wrong passwords lock the account for 15 minutes, even for the right password', async () => {
    await invite({ email: 'lock@brightblu.test', name: 'Lock Test' }).expect(201);
    await request(app).post('/api/v1/auth/set-password').send({ token: tokenFor('lock@brightblu.test', 'ACCOUNT_INVITE'), password: GOOD }).expect(200);
    for (let i = 0; i < 4; i++) await login('lock@brightblu.test', 'Wrong-Pass-123').expect(401);
    const fifth = await login('lock@brightblu.test', 'Wrong-Pass-123').expect(423);
    expect(fifth.body.error).toMatchObject({ code: 'ACCOUNT_LOCKED' });
    expect(fifth.body.error.message).toMatch(/15 minutes/);
    await login('lock@brightblu.test', GOOD).expect(423);
    await prisma.user.update({ where: { email: 'lock@brightblu.test' }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    await login('lock@brightblu.test', GOOD).expect(200);
  });

  it('disabling ends open sessions on the next request; enabling lets the user back in', async () => {
    const u = await prisma.user.findUniqueOrThrow({ where: { email: 'lock@brightblu.test' } });
    const session = cookieOf(await login('lock@brightblu.test', GOOD).expect(200));
    const off = await request(app).post(`/api/v1/users/${u.id}/disable`).set('Cookie', admin.cookie).expect(200);
    expect(off.body).toMatchObject({ status: 'DISABLED', inviteState: 'DISABLED', active: false });
    await request(app).get('/api/v1/auth/me').set('Cookie', session).expect(401);
    expect((await login('lock@brightblu.test', GOOD).expect(403)).body.error.code).toBe('USER_INACTIVE');
    expect((await request(app).post(`/api/v1/users/${admin.id}/disable`).set('Cookie', admin.cookie).expect(422)).body.error.code).toBe('SELF_CHANGE');
    await request(app).post(`/api/v1/users/${u.id}/enable`).set('Cookie', admin.cookie).expect(200);
    await login('lock@brightblu.test', GOOD).expect(200);
  });

  it('an API service user never signs in and is not managed here', async () => {
    const svc = await prisma.user.create({ data: { email: 'api.svc@service.brightblu.invalid', name: 'Svc API', role: 'OPERATIONS', isService: true } });
    await login('api.svc@service.brightblu.invalid', GOOD).expect(401);
    await request(app).post(`/api/v1/users/${svc.id}/disable`).set('Cookie', admin.cookie).expect(404);
  });
});

describe('account email templates', () => {
  it('are global, versioned, and the invite must keep {link}', async () => {
    const g = await request(app).get('/api/v1/settings/account-emails').set('Cookie', admin.cookie).expect(200);
    const t = g.body.templates;
    const bad = await request(app).put('/api/v1/settings/account-emails').set('Cookie', admin.cookie).send({ ...t, INVITE: { subject: 'Hi {name}', body: 'No link here {oops}' } }).expect(422);
    expect(bad.body.error.details.INVITE[0]).toContain('{oops}');
    await request(app).put('/api/v1/settings/account-emails').set('Cookie', admin.cookie).send({ ...t, INVITE: { subject: 'Welcome to {app_name}', body: 'Hi {name}, start here: {link}' } }).expect(200);
    mails.length = 0;
    await invite({ email: 'tpl@brightblu.test', name: 'Tpl' }).expect(201);
    expect(mails.find((m) => m.template === 'ACCOUNT_INVITE')?.subject).toBe('Welcome to BLUOps Payments Engine');
    expect(await prisma.auditLog.count({ where: { action: 'SETTINGS_UPDATED', entityId: 'account_email_templates' } })).toBe(1);
  });
});
