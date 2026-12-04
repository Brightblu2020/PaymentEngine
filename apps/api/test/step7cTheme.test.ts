/** Step 7c: a user's own theme preference (PATCH /auth/me/preferences), for every org type, audited. */
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/db.js';
import { resetDb, seedPricing, userWithCookie, HONDA_OEM_ID, createDealer } from './helpers.js';

const app = createApp();
const cookieFor = (id: string, role: string) => `bb_session=${jwt.sign({ role }, process.env.JWT_SECRET!, { subject: id, expiresIn: 600 })}`;
const U: Record<string, { id: string; cookie: string }> = {};
const patch = (who: string, body: object) => request(app).patch('/api/v1/auth/me/preferences').set('Cookie', U[who]!.cookie).send(body);
const me = (who: string) => request(app).get('/api/v1/auth/me').set('Cookie', U[who]!.cookie);

beforeAll(async () => {
  await resetDb();
  await seedPricing();
  U.OPERATIONS = await userWithCookie('OPERATIONS');
  const dealer = await createDealer({ name: 'Theme Motors', emails: ['a@theme.example'] }, 'TH-1');
  const oemUser = await prisma.user.create({ data: { email: 'oem.theme@test.local', name: 'OEM user', role: 'OEM_USER', orgType: 'OEM', oemId: HONDA_OEM_ID } });
  const dealerUser = await prisma.user.create({ data: { email: 'dealer.theme@test.local', name: 'Dealer user', role: 'DEALER_USER', orgType: 'DEALER', oemId: HONDA_OEM_ID, dealerId: dealer.id } });
  U.OEM = { id: oemUser.id, cookie: cookieFor(oemUser.id, 'OEM_USER') };
  U.DEALER = { id: dealerUser.id, cookie: cookieFor(dealerUser.id, 'DEALER_USER') };
});

describe('theme preference', () => {
  it('is null until the user chooses (the web app then shows dark)', async () => {
    const r = await me('OPERATIONS');
    expect(r.status).toBe(200);
    expect(r.body.preferences).toEqual({ theme: null });
  });

  it('saves LIGHT / DARK / SYSTEM for the signed-in user, returns it on /auth/me and audits each change once', async () => {
    const r = await patch('OPERATIONS', { theme: 'LIGHT' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ preferences: { theme: 'LIGHT' } });
    expect((await me('OPERATIONS')).body.preferences).toEqual({ theme: 'LIGHT' });
    // The same value again writes nothing.
    await patch('OPERATIONS', { theme: 'LIGHT' }).expect(200);
    await patch('OPERATIONS', { theme: 'SYSTEM' }).expect(200);
    const logs = await prisma.auditLog.findMany({ where: { action: 'USER_THEME_CHANGED', entityId: U.OPERATIONS!.id }, orderBy: { createdAt: 'asc' } });
    expect(logs.map((l) => [l.before, l.after])).toEqual([
      [{ theme: null }, { theme: 'LIGHT' }],
      [{ theme: 'LIGHT' }, { theme: 'SYSTEM' }],
    ]);
    expect(logs[0]).toMatchObject({ actorId: U.OPERATIONS!.id, entityType: 'user' });
    // Only this user's row changed.
    expect((await prisma.user.findUniqueOrThrow({ where: { id: U.OEM!.id } })).themePreference).toBeNull();
  });

  it('refuses anything else', async () => {
    expect((await patch('OPERATIONS', { theme: 'BLUE' })).status).toBe(400);
    expect((await patch('OPERATIONS', { theme: 'light' })).status).toBe(400);
    expect((await patch('OPERATIONS', { theme: 'DARK', extra: 1 })).status).toBe(400);
    expect((await patch('OPERATIONS', {})).status).toBe(400);
    expect((await request(app).patch('/api/v1/auth/me/preferences').send({ theme: 'DARK' })).status).toBe(401);
  });

  it('read-only OEM and dealer users may save their own theme, and still nothing else', async () => {
    expect((await patch('OEM', { theme: 'LIGHT' })).status).toBe(200);
    expect((await patch('DEALER', { theme: 'DARK' })).status).toBe(200);
    expect((await me('DEALER')).body.preferences).toEqual({ theme: 'DARK' });
    // Any other write is still refused for them.
    const oemWrite = await request(app).post('/api/v1/bookings').set('Cookie', U.OEM!.cookie).send({});
    expect(oemWrite.status).toBe(403);
    expect(oemWrite.body.error.code).toBe('READ_ONLY');
    const dealerWrite = await request(app).post('/api/v1/bookings').set('Cookie', U.DEALER!.cookie).send({});
    expect(dealerWrite.status).toBe(403);
    expect(dealerWrite.body.error.code).toBe('DEALER_PORTAL_ONLY');
    // Only the exact preferences path is open: another PUT on the dealer portal is still read-only.
    const other = await request(app).put('/api/v1/dealer/warranties').set('Cookie', U.DEALER!.cookie).send({});
    expect(other.status).toBe(403);
    expect(other.body.error.code).toBe('READ_ONLY');
  });
});
