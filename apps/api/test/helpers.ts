import type { Prisma, Role } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { prisma } from '../src/lib/db.js';
import { ensurePermissionCatalog } from '../src/services/permissions.js';

/** Wipes every table. Refuses to run unless connected to a *_test database. */
export async function resetDb() {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  if (!db.endsWith('_test')) throw new Error(`Refusing to wipe ${db}`);
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
  // Reference data that the migrations insert: Honda is the default OEM for dealers and bookings.
  await prisma.oem.create({ data: { id: HONDA_OEM_ID, name: 'Honda', code: 'HONDA', invoiceClientCode: 'HD', status: 'ACTIVE' } });
  // The example charger SKU that migration 20261130120000 seeds.
  await prisma.chargerSku.create({ data: { id: EXAMPLE_SKU_ID, skuCode: 'JOLT-LITE', modelName: 'BrightBlu Jolt Lite', chargerType: 'JOLTHOME', warrantyPeriodDays: 365, connectors: [{ standard: 'Type 2', type: 'Socket' }] } });
  await prisma.oemChargerSku.create({ data: { oemId: HONDA_OEM_ID, chargerSkuId: EXAMPLE_SKU_ID } });
  // Permission catalog and role defaults (Step 5i): every role starts with its default permissions.
  await ensurePermissionCatalog(prisma);
}

/** The mock Zoho items per stage (OEM settings → Pricing); quotes need them since Step 6b. */
export const ZOHO_ITEMS = { surveyZohoItemId: 'mock-item-survey', kitZohoItemId: 'mock-item-kit' } as const;

export const HONDA_OEM_ID = '00000000-0000-4000-8000-000000000001';
export const EXAMPLE_SKU_ID = '00000000-0000-4000-8000-0000000000a1';

/** Creates a user and returns a ready session cookie. */
export async function userWithCookie(role: Role, email = `${role.toLowerCase()}@test.local`) {
  const u = await prisma.user.create({ data: { email, name: `Test ${role}`, role } });
  return { id: u.id, cookie: `bb_session=${jwt.sign({ role }, process.env.JWT_SECRET!, { subject: u.id, expiresIn: 600 })}` };
}

/** Global GST rate + company state, and Honda's pricing (prices are per OEM since Step 5h). */
export async function seedPricing() {
  await prisma.setting.createMany({
    data: [
      { key: 'gst_rate', value: 18 },
      // Same as the migration default (Option A): company state 27 = Maharashtra.
      { key: 'company', value: { stateCode: '27', stateName: 'Maharashtra', gstin: '' } },
      // Zoho GST taxes of the mock Zoho (quotes need them since Step 6b).
      { key: 'accounting_rules', value: { zohoTaxIntraId: 'mock-tax-gst18', zohoTaxInterId: 'mock-tax-igst18', zohoDepositAccountId: 'mock-account-clearing' } },
    ],
  });
  await prisma.oemPricing.create({ data: { oemId: HONDA_OEM_ID, surveyAmountPaise: 177000n, kitAmountPaise: 5723000n, gstMode: 'INCLUSIVE', ...ZOHO_ITEMS } });
}

/** Booking uuid for an OEM booking ID (tests create bookings by their OEM ID). */
export const bid = async (oemBookingId: string) => (await prisma.booking.findFirstOrThrow({ where: { oemBookingId: oemBookingId.toUpperCase() }, select: { id: true } })).id;

/** Creates a dealer owned by an OEM (Honda by default) with the given dealer code. */
/** A dealer already linked to a Zoho contact (payment requests need one since Step 6a); pass zohoContactId: null to skip. */
export async function createDealer(data: Omit<Prisma.DealerUncheckedCreateInput, 'id' | 'oemId' | 'dealerCode'>, code: string, oemId = HONDA_OEM_ID) {
  const zoho = data.zohoContactId === null ? {} : { zohoContactId: `test-contact-${oemId.slice(0, 4)}-${code}`, zohoSyncStatus: 'SYNCED' as const };
  return prisma.dealer.create({ data: { ...zoho, ...data, oemId, dealerCode: code } });
}

/** A password that meets the Step 7a rules (10+ characters, a letter and a number). */
export const INVITED_PASSWORD = 'Invited-User-2026';

/** Accepts the invite of an INVITED user the way the email link does (a fresh link, then set-password). */
export async function acceptInvite(app: import('express').Express, email: string, password = INVITED_PASSWORD) {
  const { issueToken } = await import('../src/services/accounts.js');
  const supertest = (await import('supertest')).default;
  const u = await prisma.user.findUniqueOrThrow({ where: { email: email.toLowerCase() } });
  const { token } = await prisma.$transaction((tx) => issueToken(tx, u.id, 'INVITE'));
  await supertest(app).post('/api/v1/auth/set-password').send({ token, password }).expect(200);
  return password;
}
