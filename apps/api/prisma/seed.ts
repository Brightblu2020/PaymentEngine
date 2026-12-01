/**
 * Local dev seed. Safe to re-run: users and dealers are upserted, and the seeded
 * bookings (IDs starting with HND-SEED-) are recreated. Other data is not touched.
 */
import { PrismaClient, type PaymentChannel, type Prisma, type Role } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const SURVEY_PAISE = 177_000n; // ₹1,770 incl. 18% GST
const KIT_PAISE = 5_723_000n; // ₹57,230 incl. 18% GST

const USERS: { email: string; name: string; role: Role }[] = [
  { email: 'admin@brightblu.com', name: 'Test Admin', role: 'ADMIN' },
  { email: 'manager@brightblu.com', name: 'Test Manager', role: 'MANAGER' },
  { email: 'operations@brightblu.com', name: 'Test Operations', role: 'OPERATIONS' },
  { email: 'accountant@brightblu.com', name: 'Test Accountant', role: 'ACCOUNTANT' },
];

const DEALERS = [
  {
    dealerCode: 'HND-BLR-01',
    name: 'Dakshin Honda Bangalore',
    emails: ['accounts@dakshinhonda.example', 'ev@dakshinhonda.example'],
    gstin: '29AABCD1234E1Z5',
    billingAddress: 'Whitefield Main Road, Bengaluru 560066',
    state: 'Karnataka',
  },
  {
    dealerCode: 'HND-DEL-01',
    name: 'Ring Road Honda Delhi',
    emails: ['finance@ringroadhonda.example'],
    gstin: '07AABCR5678F1Z2',
    billingAddress: 'Ring Road, Lajpat Nagar, New Delhi 110024',
    state: 'Delhi',
  },
  {
    dealerCode: 'HND-MUM-01',
    name: 'Arya Honda Mumbai',
    emails: ['accounts@aryahonda.example', 'ops@aryahonda.example'],
    gstin: '27AABCA9012G1Z8',
    billingAddress: 'Prabhadevi, Mumbai 400025',
    state: 'Maharashtra',
  },
];

/**
 * Scenario per booking:
 * - survey_created:  survey request created, not sent yet. Kit LOCKED.
 * - survey_sent:     survey link sent `sentDaysAgo` days ago, unpaid. Kit LOCKED.
 * - kit_sent:        survey paid `paidDaysAgo` ago, kit unlocked, kit link sent `sentDaysAgo` ago.
 * - kit_paid:        both stages paid.
 */
type Scenario =
  | { kind: 'survey_created' }
  | { kind: 'survey_sent'; sentDaysAgo: number }
  | { kind: 'kit_sent'; paidDaysAgo: number; sentDaysAgo: number }
  | { kind: 'kit_paid'; surveyPaidDaysAgo: number; kitPaidHoursAgo: number };

const BOOKINGS: { name: string; phone: string; city: string; state: string; pincode: string; car: string; dealer: number; s: Scenario }[] = [
  { name: 'Rameshwar Rao', phone: '9845012345', city: 'Bengaluru', state: 'Karnataka', pincode: '560066', car: 'Honda Elevate EV', dealer: 0, s: { kind: 'survey_sent', sentDaysAgo: 16 } },
  { name: 'Vikramjit Singh Kohli', phone: '9810023456', city: 'New Delhi', state: 'Delhi', pincode: '110024', car: 'Honda e:Ny1', dealer: 1, s: { kind: 'kit_sent', paidDaysAgo: 14, sentDaysAgo: 12 } },
  { name: 'Meenakshi Sundaram', phone: '9840034567', city: 'Bengaluru', state: 'Karnataka', pincode: '560034', car: 'Honda Elevate EV', dealer: 0, s: { kind: 'survey_sent', sentDaysAgo: 9 } },
  { name: 'Kavita Deshmukh', phone: '9820045678', city: 'Mumbai', state: 'Maharashtra', pincode: '400025', car: 'Honda Elevate EV', dealer: 2, s: { kind: 'kit_sent', paidDaysAgo: 10, sentDaysAgo: 8 } },
  { name: 'Arjun Narayanan', phone: '9845056789', city: 'Bengaluru', state: 'Karnataka', pincode: '560001', car: 'Honda e:Ny1', dealer: 0, s: { kind: 'kit_paid', surveyPaidDaysAgo: 6, kitPaidHoursAgo: 1 } },
  { name: 'Shilpa Hegde', phone: '9845067890', city: 'Bengaluru', state: 'Karnataka', pincode: '560038', car: 'Honda Elevate EV', dealer: 0, s: { kind: 'kit_sent', paidDaysAgo: 0, sentDaysAgo: 0 } },
  { name: 'Rajiv Oberoi', phone: '9810078901', city: 'Gurugram', state: 'Haryana', pincode: '122002', car: 'Honda Elevate EV', dealer: 1, s: { kind: 'kit_paid', surveyPaidDaysAgo: 12, kitPaidHoursAgo: 30 } },
  { name: 'Tariq Mansoor', phone: '9820089012', city: 'Mumbai', state: 'Maharashtra', pincode: '400050', car: 'Honda e:Ny1', dealer: 2, s: { kind: 'survey_sent', sentDaysAgo: 2 } },
  { name: 'Tanvi Deshmukh', phone: '9820090123', city: 'Thane', state: 'Maharashtra', pincode: '400601', car: 'Honda Elevate EV', dealer: 2, s: { kind: 'kit_sent', paidDaysAgo: 3, sentDaysAgo: 3 } },
  { name: 'Priya Malhotra', phone: '9810001234', city: 'Noida', state: 'Uttar Pradesh', pincode: '201301', car: 'Honda Elevate EV', dealer: 1, s: { kind: 'survey_created' } },
  { name: 'Suresh Iyer', phone: '9845011122', city: 'Bengaluru', state: 'Karnataka', pincode: '560076', car: 'Honda e:Ny1', dealer: 0, s: { kind: 'survey_sent', sentDaysAgo: 1 } },
  { name: 'Neha Kulkarni', phone: '9820022233', city: 'Pune', state: 'Maharashtra', pincode: '411001', car: 'Honda Elevate EV', dealer: 2, s: { kind: 'kit_paid', surveyPaidDaysAgo: 20, kitPaidHoursAgo: 4 } },
  { name: 'Amandeep Gill', phone: '9810033344', city: 'New Delhi', state: 'Delhi', pincode: '110017', car: 'Honda Elevate EV', dealer: 1, s: { kind: 'survey_sent', sentDaysAgo: 11 } },
  { name: 'Lakshmi Prasad', phone: '9845044455', city: 'Mysuru', state: 'Karnataka', pincode: '570001', car: 'Honda e:Ny1', dealer: 0, s: { kind: 'kit_sent', paidDaysAgo: 40, sentDaysAgo: 35 } },
  { name: 'Farhan Qureshi', phone: '9820055566', city: 'Mumbai', state: 'Maharashtra', pincode: '400053', car: 'Honda Elevate EV', dealer: 2, s: { kind: 'survey_created' } },
];

async function main() {
  const password = process.env.TEST_USER_PASSWORD;
  if (!password || password.length < 8) {
    throw new Error('TEST_USER_PASSWORD must be set in .env (min 8 characters).');
  }
  const passwordHash = await bcrypt.hash(password, 12);

  const users: Record<Role, string> = {} as Record<Role, string>;
  for (const u of USERS) {
    const row = await prisma.user.upsert({
      where: { email: u.email },
      update: { name: u.name, role: u.role, passwordHash, active: true },
      create: { ...u, passwordHash },
    });
    users[u.role] = row.id;
  }

  // Honda is seed data (also inserted by the migrations; kept here so a fresh DB always has it).
  await prisma.oem.upsert({
    where: { id: '00000000-0000-4000-8000-000000000001' },
    update: {},
    create: { id: '00000000-0000-4000-8000-000000000001', publicId: 'oem_honda', name: 'Honda', code: 'HONDA', invoiceClientCode: 'HD', status: 'ACTIVE' },
  });

  const dealerIds: string[] = [];
  const HONDA = '00000000-0000-4000-8000-000000000001';
  for (const { dealerCode, ...d } of DEALERS) {
    // Dealer codes live per OEM (oem_dealers); the seed dealers are Honda's.
    const link = await prisma.oemDealer.findUnique({ where: { oemId_oemDealerCode: { oemId: HONDA, oemDealerCode: dealerCode } } });
    const row = link ? await prisma.dealer.update({ where: { id: link.dealerId }, data: d }) : await prisma.dealer.create({ data: d });
    if (!link) await prisma.oemDealer.create({ data: { oemId: HONDA, dealerId: row.id, oemDealerCode: dealerCode } });
    dealerIds.push(row.id);
  }

  // Pricing settings. Existing values are kept, so an Admin's later change is not overwritten.
  const defaults: Record<string, Prisma.InputJsonValue> = {
    survey_amount_paise: Number(SURVEY_PAISE),
    kit_amount_paise: Number(KIT_PAISE),
    gst_rate: 18,
    gst_mode: 'INCLUSIVE',
  };
  for (const [key, value] of Object.entries(defaults)) {
    await prisma.setting.upsert({ where: { key }, update: {}, create: { key, value, updatedById: users.ADMIN } });
  }

  // Recreate seeded bookings (stages and requests cascade).
  // Money tables use RESTRICT foreign keys, so clear them first (dev seed only).
  const seeded = { bookingStage: { booking: { oemBookingId: { startsWith: 'HND-SEED-' } } } };
  await prisma.refund.deleteMany({ where: { payment: seeded } });
  await prisma.invoice.deleteMany({ where: seeded });
  await prisma.payment.deleteMany({ where: seeded });
  await prisma.booking.deleteMany({ where: { oemBookingId: { startsWith: 'HND-SEED-' } } });

  const now = Date.now();
  const ops = users.OPERATIONS;
  const channels: PaymentChannel[] = ['RAZORPAY_LINK'];
  // EXAMPLE SKU (placeholder, also created by migration 20261130120000): replace with the real list in Settings → Charger SKUs.
  const exampleSku = await prisma.chargerSku.upsert({
    where: { skuCode: 'JOLT-LITE' },
    update: {},
    create: { skuCode: 'JOLT-LITE', modelName: 'BrightBlu Jolt Lite', chargerType: 'JOLTHOME', warrantyPeriodDays: 365, connectors: [{ standard: 'Type 2', type: 'Socket' }] },
  });
  await prisma.oemChargerSku.upsert({ where: { oemId_chargerSkuId: { oemId: HONDA, chargerSkuId: exampleSku.id } }, update: {}, create: { oemId: HONDA, chargerSkuId: exampleSku.id } });

  for (const [i, b] of BOOKINGS.entries()) {
    const bookingId = `HND-SEED-${String(1001 + i)}`;
    const s = b.s;
    const channel = channels[i % channels.length];
    const createdAt = new Date(now - 30 * DAY + i * HOUR);

    let survey: { status: 'PAUSE' | 'INITIATE_SURVEY'; paidAt?: Date; req?: { status: 'CREATED' | 'SENT' | 'PAID'; sentAt?: Date } };
    let kit: { status: 'LOCKED' | 'KIT_PAYMENT_PENDING' | 'INITIATE_INSTALLATION'; unlockedAt?: Date; paidAt?: Date; req?: { status: 'SENT' | 'PAID'; sentAt: Date } };

    switch (s.kind) {
      case 'survey_created':
        survey = { status: 'PAUSE', req: { status: 'CREATED' } };
        kit = { status: 'LOCKED' };
        break;
      case 'survey_sent':
        survey = { status: 'PAUSE', req: { status: 'SENT', sentAt: new Date(now - s.sentDaysAgo * DAY - 2 * HOUR) } };
        kit = { status: 'LOCKED' };
        break;
      case 'kit_sent': {
        const paidAt = new Date(now - s.paidDaysAgo * DAY - 3 * HOUR);
        survey = { status: 'INITIATE_SURVEY', paidAt, req: { status: 'PAID', sentAt: new Date(paidAt.getTime() - 2 * DAY) } };
        kit = { status: 'KIT_PAYMENT_PENDING', unlockedAt: paidAt, req: { status: 'SENT', sentAt: new Date(now - s.sentDaysAgo * DAY - HOUR) } };
        break;
      }
      case 'kit_paid': {
        const surveyPaidAt = new Date(now - s.surveyPaidDaysAgo * DAY);
        const kitPaidAt = new Date(now - s.kitPaidHoursAgo * HOUR);
        survey = { status: 'INITIATE_SURVEY', paidAt: surveyPaidAt, req: { status: 'PAID', sentAt: new Date(surveyPaidAt.getTime() - DAY) } };
        kit = {
          status: 'INITIATE_INSTALLATION',
          unlockedAt: surveyPaidAt,
          paidAt: kitPaidAt,
          req: { status: 'PAID', sentAt: new Date(kitPaidAt.getTime() - 2 * HOUR) },
        };
        break;
      }
    }

    await prisma.booking.create({
      data: {
        oemBookingId: bookingId,
        oemId: '00000000-0000-4000-8000-000000000001',
        customerName: b.name,
        phone: b.phone,
        email: `${b.name.split(' ')[0].toLowerCase()}@example.com`,
        address: `${10 + i}, Main Road`,
        city: b.city,
        state: b.state,
        pincode: b.pincode,
        carModel: b.car,
        dealerId: dealerIds[b.dealer],
        chargerSkuId: exampleSku.id,
        source: i % 4 === 0 ? 'API' : 'MANUAL',
        remarks: i % 3 === 0 ? 'Customer prefers a survey visit after 4 PM.' : null,
        createdById: ops,
        createdAt,
        stages: {
          create: [
            {
              stage: 'SURVEY',
              status: survey.status,
              amountPaise: SURVEY_PAISE,
              unlockedAt: createdAt,
              paidAt: survey.paidAt,
              paymentRequests: survey.req
                ? {
                    create: {
                      channel,
                      status: survey.req.status,
                      amountPaise: SURVEY_PAISE,
                      createdById: ops,
                      createdAt: survey.req.sentAt ?? new Date(now - HOUR),
                      lastSentAt: survey.req.sentAt,
                    },
                  }
                : undefined,
            },
            {
              stage: 'INSTALLATION_KIT',
              status: kit.status,
              amountPaise: KIT_PAISE,
              unlockedAt: kit.unlockedAt,
              paidAt: kit.paidAt,
              paymentRequests: kit.req
                ? {
                    create: {
                      channel,
                      status: kit.req.status,
                      amountPaise: KIT_PAISE,
                      createdById: ops,
                      createdAt: kit.req.sentAt,
                      lastSentAt: kit.req.sentAt,
                    },
                  }
                : undefined,
            },
          ],
        },
      },
    });
  }

  // Dealer follow-ups (re-created on every seed run; identified by the [seed] prefix).
  await prisma.followUp.deleteMany({ where: { note: { startsWith: '[seed]' } } });
  const istToday = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const daysFromToday = (d: number) => new Date(Date.parse(`${istToday}T00:00:00Z`) + d * DAY);
  const ops2 = users.OPERATIONS;
  const seedIds = new Map((await prisma.booking.findMany({ where: { oemBookingId: { startsWith: 'HND-SEED-' } }, select: { id: true, oemBookingId: true } })).map((b) => [b.oemBookingId, b.id]));
  const sid = (ref: string) => seedIds.get(ref)!;
  await prisma.followUp.createMany({
    data: [
      { dealerId: dealerIds[0]!, bookingId: sid('HND-SEED-1001'), type: 'CALL', note: '[seed] Spoke to accounts; payment promised by Friday', nextFollowUpDate: daysFromToday(0), createdById: ops2, createdAt: new Date(now - 3 * DAY) },
      { dealerId: dealerIds[1]!, bookingId: sid('HND-SEED-1002'), type: 'WHATSAPP', note: '[seed] Shared the kit payment link again on WhatsApp', nextFollowUpDate: daysFromToday(-2), createdById: ops2, createdAt: new Date(now - 6 * DAY) },
      { dealerId: dealerIds[0]!, bookingId: sid('HND-SEED-1014'), type: 'VISIT', note: '[seed] Visited showroom; GM to approve the kit payment', nextFollowUpDate: daysFromToday(3), createdById: ops2, createdAt: new Date(now - 1 * DAY) },
      { dealerId: dealerIds[2]!, bookingId: sid('HND-SEED-1004'), type: 'EMAIL', note: '[seed] Sent a reminder to the dealer accounts team', createdById: ops2, createdAt: new Date(now - 2 * DAY) },
    ],
  });

  console.log(`Seeded ${USERS.length} users, ${DEALERS.length} dealers, ${BOOKINGS.length} bookings.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
