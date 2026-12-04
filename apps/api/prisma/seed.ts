/**
 * Dev seed for a FRESH database (run through `npm run db:reset -w apps/api`).
 * Two OEMs, each with its own dealers, selected charger SKUs, pricing, invoice pattern, email templates
 * and users, plus 15 bookings per OEM in mixed states. Charger SKUs come from prisma/seed-data
 * (Firestore charger_master_data format). Paid stages get real payment rows and a CREATE_INVOICE job,
 * so the running dev worker builds their invoices and PDFs (no receipt emails are queued).
 */
import { readFile } from 'node:fs/promises';
import { PrismaClient, type GstMode, type Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { importChargerSkus, parseExport } from '../src/services/chargerSkuImport.js';
import { DEFAULT_TEMPLATES } from '../src/services/email.js';
import { ensurePermissionCatalog } from '../src/services/permissions.js';
import { syncDealerToZoho } from '../src/services/dealerZoho.js';
import { zoho } from '../src/services/zoho/index.js';
import { addDays, istDay, warrantyEndDate } from '../src/services/warranty.js';

const prisma = new PrismaClient();
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
export const HONDA_ID = '00000000-0000-4000-8000-000000000001';

const BRIGHTBLU_USERS: { email: string; name: string; role: Role }[] = [
  { email: 'admin@brightblu.com', name: 'Test Admin', role: 'ADMIN' },
  { email: 'manager@brightblu.com', name: 'Test Manager', role: 'MANAGER' },
  { email: 'operations@brightblu.com', name: 'Test Operations', role: 'OPERATIONS' },
  { email: 'accountant@brightblu.com', name: 'Test Accountant', role: 'ACCOUNTANT' },
];

type DealerSeed = {
  dealerCode: string;
  name: string;
  emails: string[];
  gstin: string;
  billingAddress: string;
  city: string;
  state: string;
  pincode: string;
  /** A dealer-portal login for this dealer (Step 5i). */
  user?: { email: string; name: string };
  /** Extra bookings with a sent, unpaid Survey request (for the bulk-payment demo). */
  pendingSurveys?: number;
};
type OemSeed = {
  code: string;
  name: string;
  client: string;
  prefix: string;
  survey: bigint;
  kit: bigint;
  gstMode: GstMode;
  sender: string;
  support: string;
  cars: string[];
  dealers: DealerSeed[];
};

const OEMS: OemSeed[] = [
  {
    code: 'HONDA',
    name: 'Honda',
    client: 'HD',
    prefix: 'HND',
    survey: 177_000n, // ₹1,770 incl. 18% GST
    kit: 5_723_000n, // ₹57,230 incl. 18% GST
    gstMode: 'INCLUSIVE',
    sender: 'Honda Home Charging – BRIGHTBLU',
    support: 'honda.support@brightblu.com',
    cars: ['Honda Elevate EV', 'Honda e:Ny1'],
    dealers: [
      {
        dealerCode: 'HND-PUN-01',
        name: 'Aarya Honda',
        emails: ['accounts@aaryahonda.example'],
        gstin: '27AAACA1111K1Z7',
        billingAddress: 'Baner Road',
        city: 'Pune',
        state: 'Maharashtra',
        pincode: '411045',
        user: { email: 'dealer.aaryahonda@brightblu.com', name: 'Aarya Honda Accounts' },
        pendingSurveys: 19,
      },
      { dealerCode: 'HND-BLR-01', name: 'Dakshin Honda Bangalore', emails: ['accounts@dakshinhonda.example'], gstin: '29AABCD1234E1Z4', billingAddress: 'Whitefield Main Road', city: 'Bengaluru', state: 'Karnataka', pincode: '560066', user: { email: 'dealer.dakshinhonda@brightblu.com', name: 'Dakshin Honda Accounts' } },
      { dealerCode: 'HND-DEL-01', name: 'Ring Road Honda Delhi', emails: ['finance@ringroadhonda.example'], gstin: '07AABCR5678F1Z6', billingAddress: 'Ring Road, Lajpat Nagar', city: 'New Delhi', state: 'Delhi', pincode: '110024' },
      { dealerCode: 'HND-MUM-01', name: 'Arya Motors Mumbai', emails: ['accounts@aryamotors.example'], gstin: '27AABCA9012G1ZZ', billingAddress: 'Prabhadevi', city: 'Mumbai', state: 'Maharashtra', pincode: '400025' },
    ],
  },
  {
    code: 'HYUNDAI',
    name: 'Hyundai',
    client: 'HY',
    prefix: 'HYN',
    survey: 236_000n, // ₹2,360
    kit: 6_490_000n, // ₹64,900
    gstMode: 'INCLUSIVE',
    sender: 'Hyundai Home Charging – BRIGHTBLU',
    support: 'hyundai.support@brightblu.com',
    cars: ['Hyundai Creta Electric', 'Hyundai Ioniq 5'],
    dealers: [
      { dealerCode: 'HYN-PUN-01', name: 'Pune Hyundai Motors', emails: ['accounts@punehyundai.example'], gstin: '27AABCP4321H1ZO', billingAddress: 'FC Road', city: 'Pune', state: 'Maharashtra', pincode: '411004', user: { email: 'dealer.punehyundai@brightblu.com', name: 'Pune Hyundai Accounts' } },
      { dealerCode: 'HYN-CHN-01', name: 'Chennai Hyundai Plaza', emails: ['finance@chennaihyundai.example'], gstin: '33AABCC2468J1ZR', billingAddress: 'Anna Salai', city: 'Chennai', state: 'Tamil Nadu', pincode: '600002', user: { email: 'dealer.chennaihyundai@brightblu.com', name: 'Chennai Hyundai Accounts' } },
      // Same company and GSTIN as a Honda dealer: a separate row under Hyundai (dealers are OEM-owned).
      { dealerCode: 'HYN-MUM-01', name: 'Arya Motors Mumbai', emails: ['hyundai@aryamotors.example'], gstin: '27AABCA9012G1ZZ', billingAddress: 'Prabhadevi', city: 'Mumbai', state: 'Maharashtra', pincode: '400025' },
    ],
  },
];

/** Mixed states for 15 bookings: unsent, sent (various ages), kit pending, fully paid. */
type Scenario = { kind: 'created' } | { kind: 'survey_sent'; days: number } | { kind: 'kit_sent'; paidDays: number; sentDays: number } | { kind: 'kit_paid'; surveyDays: number; kitHours: number };
const SCENARIOS: Scenario[] = [
  { kind: 'survey_sent', days: 16 },
  { kind: 'kit_sent', paidDays: 14, sentDays: 12 },
  { kind: 'survey_sent', days: 9 },
  { kind: 'kit_sent', paidDays: 10, sentDays: 8 },
  { kind: 'kit_paid', surveyDays: 6, kitHours: 1 },
  { kind: 'kit_sent', paidDays: 0, sentDays: 0 },
  { kind: 'kit_paid', surveyDays: 12, kitHours: 30 },
  { kind: 'survey_sent', days: 2 },
  { kind: 'kit_sent', paidDays: 3, sentDays: 3 },
  { kind: 'created' },
  { kind: 'survey_sent', days: 1 },
  { kind: 'kit_paid', surveyDays: 20, kitHours: 4 },
  { kind: 'survey_sent', days: 11 },
  { kind: 'kit_sent', paidDays: 40, sentDays: 35 },
  { kind: 'created' },
];
const NAMES = ['Rameshwar Rao', 'Vikramjit Kohli', 'Meenakshi Sundaram', 'Kavita Deshmukh', 'Arjun Narayanan', 'Shilpa Hegde', 'Rajiv Oberoi', 'Tariq Mansoor', 'Tanvi Kulkarni', 'Priya Malhotra', 'Suresh Iyer', 'Neha Joshi', 'Amandeep Gill', 'Lakshmi Prasad', 'Farhan Qureshi'];

async function main() {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  if (process.env.NODE_ENV === 'production') throw new Error(`Refusing to seed ${db} in production`);
  if ((await prisma.booking.count()) > 0) throw new Error('The seed expects a fresh database: run npm run db:reset -w apps/api');
  const password = process.env.TEST_USER_PASSWORD;
  if (!password || password.length < 8) throw new Error('TEST_USER_PASSWORD must be set in .env (min 8 characters).');
  const passwordHash = await bcrypt.hash(password, 12);

  // Permission catalog and the first role defaults (Step 5i).
  await ensurePermissionCatalog(prisma);

  // Global settings: only the GST rate is global for prices.
  await prisma.setting.upsert({ where: { key: 'gst_rate' }, update: {}, create: { key: 'gst_rate', value: 18 } });
  // Mock Zoho only: its GST taxes and items, so dev requests can create quotes. A real Zoho org is mapped in Settings.
  const mockZoho = zoho().mode === 'mock';
  const zohoItems = mockZoho ? { surveyZohoItemId: 'mock-item-survey', kitZohoItemId: 'mock-item-kit' } : {};
  if (mockZoho) {
    await prisma.setting.upsert({ where: { key: 'accounting_rules' }, update: {}, create: { key: 'accounting_rules', value: { zohoTaxIntraId: 'mock-tax-gst18', zohoTaxInterId: 'mock-tax-igst18', zohoDepositAccountId: 'mock-account-clearing' } } });
  }

  const admin = await upsertUser({ ...BRIGHTBLU_USERS[0]!, passwordHash, orgType: 'BRIGHTBLU' });
  const users: Record<string, string> = { ADMIN: admin };
  for (const u of BRIGHTBLU_USERS.slice(1)) users[u.role] = await upsertUser({ ...u, passwordHash, orgType: 'BRIGHTBLU' });

  // Charger SKU master: re-imported from the Firestore-format export (JOLT-LITE placeholder is removed).
  const docs = parseExport(JSON.parse(await readFile(new URL('./seed-data/charger_master_data.json', import.meta.url), 'utf8')));
  const imported = await importChargerSkus(docs, { apply: true });
  const skus = await prisma.chargerSku.findMany({ where: { active: true } });
  if (skus.length === 0) throw new Error('No charger SKUs after import: check prisma/seed-data/charger_master_data.json');

  let bookings = 0;
  for (const o of OEMS) {
    const oem =
      o.code === 'HONDA'
        ? await prisma.oem.update({ where: { id: HONDA_ID }, data: { status: 'ACTIVE', emailSenderName: o.sender, supportContact: o.support } })
        : await prisma.oem.create({ data: { name: o.name, code: o.code, invoiceClientCode: o.client, status: 'ACTIVE', emailSenderName: o.sender, supportContact: o.support, createdById: admin } });
    await prisma.oemPricing.upsert({
      where: { oemId: oem.id },
      update: {},
      create: { oemId: oem.id, surveyAmountPaise: o.survey, kitAmountPaise: o.kit, gstMode: o.gstMode, updatedById: admin, ...zohoItems },
    });
    for (const [templateKey, t] of Object.entries(DEFAULT_TEMPLATES)) {
      await prisma.oemEmailTemplate.create({ data: { oemId: oem.id, templateKey, subject: t.subject, body: t.body, keepInThread: t.keepInThread, updatedById: admin } });
    }
    for (const s of skus) await prisma.oemChargerSku.create({ data: { oemId: oem.id, chargerSkuId: s.id } });
    const dealerIds: string[] = [];
    for (const { user, pendingSurveys: _p, ...d } of o.dealers) {
      const dealer = await prisma.dealer.create({ data: { ...d, oemId: oem.id } });
      // Link the dealer to its Zoho contact (mock Zoho in dev), so payment requests are allowed.
      await syncDealerToZoho(dealer.id);
      dealerIds.push(dealer.id);
      if (user) await upsertUser({ ...user, role: 'DEALER_USER', orgType: 'DEALER', oemId: oem.id, dealerId: dealer.id, passwordHash });
    }
    await upsertUser({ email: `oemuser.${o.code.toLowerCase()}@brightblu.com`, name: `${o.name} OEM User`, role: 'OEM_USER', orgType: 'OEM', oemId: oem.id, passwordHash });

    const now = Date.now();
    for (const [i, s] of SCENARIOS.entries()) {
      await seedBooking({ oemId: oem.id, oemBookingId: `${o.prefix}-SEED-${1001 + i}`, i, s, now, dealerId: dealerIds[i % dealerIds.length]!, skuId: skus[i % skus.length]!.id, car: o.cars[i % o.cars.length]!, o, createdById: users.OPERATIONS! });
      bookings++;
    }
    // Bulk-payment demo: a dealer with many sent, unpaid Survey requests.
    for (const [di, d] of o.dealers.entries()) {
      for (let k = 0; k < (d.pendingSurveys ?? 0); k++) {
        const code = d.name.split(' ')[0]!.toUpperCase();
        await seedBooking({ oemId: oem.id, oemBookingId: `${o.prefix}-${code}-${2001 + k}`, i: k % NAMES.length, s: { kind: 'survey_sent', days: (k * 2) % 40 }, now, dealerId: dealerIds[di]!, skuId: skus[k % skus.length]!.id, car: o.cars[k % o.cars.length]!, o, createdById: users.OPERATIONS! });
        bookings++;
      }
    }
    // A couple of dealer follow-ups per OEM.
    const first = await prisma.booking.findFirstOrThrow({ where: { oemId: oem.id, oemBookingId: `${o.prefix}-SEED-1001` } });
    const istToday = new Date(now + 5.5 * HOUR).toISOString().slice(0, 10);
    await prisma.followUp.createMany({
      data: [
        { dealerId: first.dealerId, bookingId: first.id, type: 'CALL', note: '[seed] Spoke to accounts; payment promised by Friday', nextFollowUpDate: new Date(`${istToday}T00:00:00Z`), createdById: users.OPERATIONS!, createdAt: new Date(now - 3 * DAY) },
        { dealerId: dealerIds[1]!, type: 'EMAIL', note: '[seed] Sent a reminder to the dealer accounts team', createdById: users.OPERATIONS!, createdAt: new Date(now - 2 * DAY) },
      ],
    });
    // Step 7b: commissioned bookings for the Warranty Tracker: active, expiring soon and expired
    // (the SEED bookings without a commissioning show as not started).
    bookings += await seedWarranties(oem.id, o, dealerIds, skus.map((x) => x.id), users.OPERATIONS!, now);
  }

  console.log(`Seeded ${BRIGHTBLU_USERS.length} BRIGHTBLU users, ${OEMS.length} OEMs (each with dealers, dealer users, SKUs, pricing, invoice pattern, templates and an OEM user), ${bookings} bookings. SKUs: +${imported.add.length} imported.`);
}

/** Kit-paid bookings with a COMPLETED commissioning and the warranty the sync would create (Step 7b). */
async function seedWarranties(oemId: string, o: OemSeed, dealerIds: string[], skuIds: string[], createdById: string, now: number) {
  const today = istDay(new Date(now));
  const states = [
    { code: 'ACTIVE', startAgo: (_days: number) => 40 },
    { code: 'EXPIRING', startAgo: (days: number) => days - 15 },
    { code: 'EXPIRED', startAgo: (days: number) => days + 12 },
  ];
  for (const [k, st] of states.entries()) {
    const skuId = skuIds[k % skuIds.length]!;
    const sku = await prisma.chargerSku.findUniqueOrThrow({ where: { id: skuId }, select: { warrantyPeriodDays: true } });
    const start = addDays(today, -st.startAgo(sku.warrantyPeriodDays));
    const oemBookingId = `${o.prefix}-WTY-${3001 + k}`;
    await seedBooking({ oemId, oemBookingId, i: (k + 3) % NAMES.length, s: { kind: 'kit_paid', surveyDays: 20 + k, kitHours: 30 }, now, dealerId: dealerIds[k % dealerIds.length]!, skuId, car: o.cars[k % o.cars.length]!, o, createdById });
    const b = await prisma.booking.findFirstOrThrow({ where: { oemId, oemBookingId } });
    // Booked a little before the charger was commissioned.
    await prisma.booking.update({ where: { id: b.id }, data: { createdAt: new Date(start.getTime() - 30 * DAY) } });
    const serial = `${o.prefix}SN${3001 + k}`;
    const c = await prisma.commissioning.create({
      data: {
        clientId: `seed-wty-${oemBookingId}`, bookingId: b.id, status: 'COMPLETED', engineerName: 'Seed Engineer', engineerMobile: '9000000000', deviceId: '00000000-0000-4000-8000-00000000d001', appVersion: '1.1.08',
        chargerSerial: serial, serialSource: 'BARCODE', warrantyStartDate: start, startedAt: start, submittedAt: start, completedAt: new Date(start.getTime() + 2 * HOUR),
      },
    });
    await prisma.warranty.create({
      data: { bookingId: b.id, oemId, dealerId: b.dealerId, chargerSkuId: skuId, source: 'COMMISSIONING', commissioningId: c.id, serialNumber: serial, commissionedOn: start, startDate: start, warrantyPeriodDays: sku.warrantyPeriodDays, endDate: warrantyEndDate(start, sku.warrantyPeriodDays) },
    });
  }
  return states.length;
}

async function upsertUser(u: { email: string; name: string; role: Role; orgType: 'BRIGHTBLU' | 'OEM' | 'DEALER'; oemId?: string; dealerId?: string; passwordHash: string }) {
  const data = { name: u.name, role: u.role, orgType: u.orgType, oemId: u.oemId ?? null, dealerId: u.dealerId ?? null, passwordHash: u.passwordHash, active: true };
  return (await prisma.user.upsert({ where: { email: u.email }, update: data, create: { email: u.email, ...data } })).id;
}

async function seedBooking(a: { oemId: string; oemBookingId: string; i: number; s: Scenario; now: number; dealerId: string; skuId: string; car: string; o: OemSeed; createdById: string }) {
  const { s, now, o, i } = a;
  const createdAt = new Date(now - 45 * DAY + i * HOUR);
  type Req = { status: 'CREATED' | 'SENT' | 'PAID'; sentAt?: Date; paidAt?: Date };
  let survey: { status: 'PAUSE' | 'INITIATE_SURVEY'; paidAt?: Date; req?: Req };
  let kit: { status: 'LOCKED' | 'KIT_PAYMENT_PENDING' | 'INITIATE_INSTALLATION'; unlockedAt?: Date; paidAt?: Date; req?: Req };
  switch (s.kind) {
    case 'created':
      survey = { status: 'PAUSE', req: { status: 'CREATED' } };
      kit = { status: 'LOCKED' };
      break;
    case 'survey_sent':
      survey = { status: 'PAUSE', req: { status: 'SENT', sentAt: new Date(now - s.days * DAY - 2 * HOUR) } };
      kit = { status: 'LOCKED' };
      break;
    case 'kit_sent': {
      const paidAt = new Date(now - s.paidDays * DAY - 3 * HOUR);
      survey = { status: 'INITIATE_SURVEY', paidAt, req: { status: 'PAID', sentAt: new Date(paidAt.getTime() - 2 * DAY), paidAt } };
      kit = { status: 'KIT_PAYMENT_PENDING', unlockedAt: paidAt, req: { status: 'SENT', sentAt: new Date(now - s.sentDays * DAY - HOUR) } };
      break;
    }
    case 'kit_paid': {
      const sp = new Date(now - s.surveyDays * DAY);
      const kp = new Date(now - s.kitHours * HOUR);
      survey = { status: 'INITIATE_SURVEY', paidAt: sp, req: { status: 'PAID', sentAt: new Date(sp.getTime() - DAY), paidAt: sp } };
      kit = { status: 'INITIATE_INSTALLATION', unlockedAt: sp, paidAt: kp, req: { status: 'PAID', sentAt: new Date(kp.getTime() - 2 * HOUR), paidAt: kp } };
      break;
    }
  }
  const name = NAMES[i]!;
  const b = await prisma.booking.create({
    data: {
      oemId: a.oemId,
      oemBookingId: a.oemBookingId,
      dealerId: a.dealerId,
      chargerSkuId: a.skuId,
      customerName: name,
      phone: `98${String(20000000 + i * 1111).padStart(8, '0')}`,
      email: `${name.split(' ')[0]!.toLowerCase()}@example.com`,
      address: `${10 + i}, Main Road`,
      city: 'Pune',
      state: 'Maharashtra',
      pincode: '411001',
      carModel: a.car,
      source: i % 4 === 0 ? 'API' : 'MANUAL',
      createdById: a.createdById,
      createdAt,
    },
  });
  for (const [stage, st, amount] of [['SURVEY', survey, o.survey], ['INSTALLATION_KIT', kit, o.kit]] as const) {
    const created = await prisma.bookingStage.create({
      data: { bookingId: b.id, stage, status: st.status, amountPaise: amount, gstRate: 18, gstMode: o.gstMode, unlockedAt: 'unlockedAt' in st ? (st.unlockedAt ?? null) : createdAt, paidAt: st.paidAt ?? null },
    });
    if (!st.req) continue;
    const req = await prisma.paymentRequest.create({
      data: {
        bookingStageId: created.id,
        channel: 'RAZORPAY_LINK',
        status: st.req.status,
        amountPaise: amount,
        gstRate: 18,
        gstMode: o.gstMode,
        referenceId: `${b.publicId}-${stage === 'SURVEY' ? 'SURVEY' : 'KIT'}-1`,
        sendCount: st.req.sentAt ? 1 : 0,
        createdById: a.createdById,
        createdAt: st.req.sentAt ?? new Date(now - HOUR),
        lastSentAt: st.req.sentAt ?? null,
      },
    });
    if (st.req.status === 'PAID' && st.req.paidAt) {
      const pay = await prisma.payment.create({
        data: { paymentRequestId: req.id, bookingStageId: created.id, channel: 'RAZORPAY_LINK', status: 'CAPTURED', amountPaise: amount, razorpayPaymentId: `pay_seed_${o.prefix.toLowerCase()}_${i}_${stage === 'SURVEY' ? 's' : 'k'}`, method: 'upi', capturedAt: st.req.paidAt },
      });
      // One allocation per paid request (Step 5i); invoice jobs work per allocation.
      const alloc = await prisma.paymentAllocation.create({ data: { paymentId: pay.id, paymentRequestId: req.id, bookingStageId: created.id, amountPaise: amount, createdAt: st.req.paidAt } });
      await prisma.job.create({ data: { type: 'CREATE_INVOICE', refId: alloc.id } });
    }
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
