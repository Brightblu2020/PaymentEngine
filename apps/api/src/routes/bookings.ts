import { paymentSettlement } from '../services/settlements.js';
import { INVOICE_OF_ALLOCATION, invoiceLabel } from '../services/invoices.js';
import { Prisma, type StageStatus } from '@prisma/client';
import { Router } from 'express';
import {can, requirePermission } from '../auth/middleware.js';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { toPaise } from '../lib/money.js';
import { none, validate } from '../lib/validate.js';
import { gstBreakdown } from '../services/gst.js';
import { bookingSkuView } from '../services/charger-sku.mapper.js';
import { defaultOemId, resolveBookingFor } from '../services/bookingRef.js';
import { assertOemTakesBookings } from '../services/oems.js';
import { assertOemAllowed, getOemScope, scopeWhere } from '../services/oemScope.js';
import { resolveChargerSku } from '../services/chargerSkus.js';
import { canRequestPayment } from '../services/interlock.js';
import { canDecideRefund } from '../services/refunds.js';
import { canSeePii, maskPii, PII_FIELDS } from '../services/pii.js';
import { getPricing } from '../services/settings.js';

const PAGE_SIZE = 20;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const STAGE_STATUSES = ['PAUSE', 'INITIATE_SURVEY', 'LOCKED', 'KIT_PAYMENT_PENDING', 'INITIATE_INSTALLATION'] as const;

/* ---------- validation ---------- */

/** Accepts "+91 98450 12345", "098450 12345", "9845012345". Stores the 10 digits. */
const IndianMobile = z
  .string()
  .trim()
  .transform((v) => {
    const d = v.replace(/\D/g, '');
    if (d.length === 12 && d.startsWith('91')) return d.slice(2);
    if (d.length === 11 && d.startsWith('0')) return d.slice(1);
    return d;
  })
  .refine((d) => /^[6-9]\d{9}$/.test(d), 'Enter a valid 10-digit Indian mobile number');

const text = (max: number) => z.string().trim().min(1, 'Required').max(max);

/** Optional field: blank becomes null; a value that is present must still be valid. */
const opt = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((v) => (v == null || (typeof v === 'string' && v.trim() === '') ? null : v), schema.nullable().optional());

/** Only Booking ID and Dealer are required. Customer and site details can be added later. */
const CustomerFields = {
  customerName: opt(text(120)),
  phone: opt(IndianMobile),
  email: opt(z.string().trim().toLowerCase().email('Enter a valid email').max(254)),
  address: opt(text(500)),
  city: opt(text(80)),
  state: opt(text(80)),
  pincode: opt(z.string().trim().regex(/^[1-9]\d{5}$/, 'Pincode must be 6 digits')),
  carModel: opt(text(120)),
  dealerId: z.string().uuid('Select a dealer'),
  remarks: opt(z.string().trim().max(1000)),
};

/** Charger model (SKU): its modelCode (sku_code) or its id. Required on create. */
const ChargerSkuField = z.string({ required_error: 'Select a charger model (SKU)' }).trim().min(1, 'Select a charger model (SKU)').max(60);

/** Tata Power will send `charger_sku` (modelCode); the web app sends `chargerSku`. Both are accepted. */
const skuAlias = (v: unknown) => {
  if (v && typeof v === 'object' && !Array.isArray(v) && 'charger_sku' in v) {
    const { charger_sku, ...rest } = v as Record<string, unknown>;
    return 'chargerSku' in rest ? v : { ...rest, chargerSku: charger_sku };
  }
  return v;
};

/** Fields that make a booking's customer/site details "complete" (email and remarks stay optional). */
export const DETAIL_FIELDS = ['customerName', 'phone', 'address', 'city', 'state', 'pincode', 'carModel'] as const;
export const detailsComplete = (b: Record<(typeof DETAIL_FIELDS)[number], string | null>) => DETAIL_FIELDS.every((k) => !!b[k]);

export const CreateBookingBody = z.preprocess(
  skuAlias,
  z
    .object({
      bookingId: z
        .string()
        .trim()
        .min(1, 'Required')
        .max(40)
        .regex(/^[A-Za-z0-9][A-Za-z0-9/_-]*$/, 'Use letters, numbers, - / _ only')
        .transform((v) => v.toUpperCase()),
      ...CustomerFields,
      chargerSku: ChargerSkuField,
      /** OEM of the booking; optional while only one OEM is ACTIVE. */
      oemId: z.string().uuid().optional(),
    })
    .strict(),
);

const UpdateBookingBody = z.preprocess(
  skuAlias,
  z
    .object({ ...CustomerFields, chargerSku: ChargerSkuField })
    .partial()
    .strict()
    .refine((o) => Object.keys(o).length > 0, 'Nothing to update'),
);

const DateParam = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

const ListQuery = z
  .object({
    q: z.string().trim().max(100).optional(),
    surveyStatus: z.enum(STAGE_STATUSES).optional(),
    kitStatus: z.enum(STAGE_STATUSES).optional(),
    dealerId: z.string().uuid().optional(),
    skuId: z.string().uuid().optional(),
    details: z.enum(['complete', 'incomplete']).optional(),
    from: DateParam.optional(),
    to: DateParam.optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
  })
  .strict();

const IdParams = z.object({ id: z.string().trim().min(1).max(40) });

/** "2026-11-01" -> start of that day in IST, as a UTC Date. */
const istDayStart = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - IST_OFFSET_MS);

/* ---------- helpers ---------- */

const BOOKING_FIELDS = ['customerName', 'phone', 'email', 'address', 'city', 'state', 'pincode', 'carModel', 'dealerId', 'remarks'] as const;

/** The dealer must be active and belong to the booking's OEM (dealers are OEM-owned). */
async function assertActiveDealer(db: Prisma.TransactionClient | typeof prisma, dealerId: string, oemId: string) {
  const dealer = await db.dealer.findFirst({ where: { id: dealerId, oemId }, select: { active: true } });
  if (!dealer || !dealer.active) {
    throw new HttpError(422, 'INVALID_DEALER', 'Selected dealer does not exist, is inactive, or does not work with this OEM');
  }
}

/** The charger SKU must be enabled for the booking's OEM (Settings → OEMs → Charger SKUs). */
async function assertSkuForOem(db: Prisma.TransactionClient | typeof prisma, chargerSkuId: string, oemId: string) {
  const link = await db.oemChargerSku.findUnique({ where: { oemId_chargerSkuId: { oemId, chargerSkuId } }, select: { active: true } });
  if (!link?.active) throw new HttpError(422, 'SKU_NOT_FOR_OEM', 'This charger SKU is not enabled for the booking\'s OEM');
}

function duplicate(oemBookingId: string, publicId?: string): never {
  throw new HttpError(409, 'DUPLICATE_BOOKING', 'This OEM already has a booking with this ID', { existingBookingId: oemBookingId, existingPublicId: publicId ?? null });
}

function stageView(s: { id: string; stage: string; status: StageStatus; amountPaise: bigint; gstRate: Prisma.Decimal; gstMode: 'INCLUSIVE' | 'EXCLUSIVE'; unlockedAt: Date | null; paidAt: Date | null }) {
  return {
    id: s.id,
    stage: s.stage,
    status: s.status,
    amountPaise: toPaise(s.amountPaise),
    gst: gstBreakdown(toPaise(s.amountPaise), Number(s.gstRate), s.gstMode),
    unlockedAt: s.unlockedAt,
    paidAt: s.paidAt,
  };
}

/* ---------- routes ---------- */

export const bookingRouter = Router();

/** Pricing preview for the New Booking form. */
const PricingQuery = z.object({ oemId: z.string().uuid() }).strict();
bookingRouter.get('/pricing', requirePermission('bookings.create', 'bookings.edit'), validate({ query: PricingQuery }), async (req, res) => {
  const { oemId } = PricingQuery.parse(req.query);
  assertOemAllowed(await getOemScope(req), oemId);
  const p = await getPricing(undefined, oemId);
  res.json({
    survey: gstBreakdown(p.surveyAmountPaise, p.gstRate, p.gstMode),
    kit: gstBreakdown(p.kitAmountPaise, p.gstRate, p.gstMode),
  });
});

/** Car models already used for an OEM: suggestions for the booking form (free text, no fixed list). */
const CarModelQuery = z.object({ oemId: z.string().uuid() }).strict();
bookingRouter.get('/meta/car-models', requirePermission('bookings.view'), validate({ query: CarModelQuery }), async (req, res) => {
  const { oemId } = CarModelQuery.parse(req.query);
  assertOemAllowed(await getOemScope(req), oemId);
  const rows = await prisma.booking.findMany({ where: { oemId, carModel: { not: null } }, distinct: ['carModel'], select: { carModel: true }, orderBy: { carModel: 'asc' }, take: 100 });
  res.json({ items: rows.map((r) => r.carModel!) });
});

bookingRouter.get('/', requirePermission('bookings.view'), validate({ query: ListQuery }), async (req, res) => {
  const f = ListQuery.parse(req.query);
  const scope = await getOemScope(req);
  const and: Prisma.BookingWhereInput[] = [scopeWhere.booking(scope.ids)];

  if (f.q) {
    const contains = { contains: f.q, mode: 'insensitive' as const };
    const digits = f.q.replace(/\D/g, '');
    and.push({
      OR: [
        { oemBookingId: contains },
        { publicId: contains },
        { customerName: contains },
        { dealer: { name: contains } },
        ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : []),
      ],
    });
  }
  if (f.surveyStatus) and.push({ stages: { some: { stage: 'SURVEY', status: f.surveyStatus } } });
  if (f.kitStatus) and.push({ stages: { some: { stage: 'INSTALLATION_KIT', status: f.kitStatus } } });
  if (f.dealerId) and.push({ dealerId: f.dealerId });
  if (f.skuId) and.push({ chargerSkuId: f.skuId });
  if (f.details === 'complete') and.push(...DETAIL_FIELDS.map((k) => ({ [k]: { not: null } })));
  if (f.details === 'incomplete') and.push({ OR: DETAIL_FIELDS.map((k) => ({ [k]: null })) });
  if (f.from) and.push({ createdAt: { gte: istDayStart(f.from) } });
  if (f.to) and.push({ createdAt: { lt: new Date(istDayStart(f.to).getTime() + 24 * 60 * 60 * 1000) } });

  const where: Prisma.BookingWhereInput = { AND: and };
  const [total, rows, stageCounts, allBookings] = await Promise.all([
    prisma.booking.count({ where }),
    prisma.booking.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }, { oemBookingId: 'asc' }],
      skip: (f.page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: {
        dealer: { select: { id: true, name: true, dealerCode: true } },
        oem: { select: { id: true, name: true, code: true } },
        chargerSku: { select: { id: true, skuCode: true, modelName: true } },
        stages: { select: { stage: true, status: true, amountPaise: true, paidAt: true } },
      },
    }),
    prisma.bookingStage.groupBy({ by: ['stage', 'status'], where: scopeWhere.stage(scope.ids), _count: true }),
    prisma.booking.count({ where: scopeWhere.booking(scope.ids) }),
  ]);

  const countOf = (stage: string, status: string) => stageCounts.find((c) => c.stage === stage && c.status === status)?._count ?? 0;

  res.json({
    page: f.page,
    pageSize: PAGE_SIZE,
    total,
    totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    summary: {
      totalBookings: allBookings,
      surveyPending: countOf('SURVEY', 'PAUSE'),
      kitLocked: countOf('INSTALLATION_KIT', 'LOCKED'),
      kitPaymentPending: countOf('INSTALLATION_KIT', 'KIT_PAYMENT_PENDING'),
      readyForInstallation: countOf('INSTALLATION_KIT', 'INITIATE_INSTALLATION'),
    },
    items: rows.map((b) => {
      const survey = b.stages.find((s) => s.stage === 'SURVEY');
      const kit = b.stages.find((s) => s.stage === 'INSTALLATION_KIT');
      return maskPii(req, {
        id: b.id,
        publicId: b.publicId,
        oemBookingId: b.oemBookingId,
        customerName: b.customerName,
        phone: b.phone,
        carModel: b.carModel,
        chargerSku: { id: b.chargerSku.id, modelCode: b.chargerSku.skuCode, modelName: b.chargerSku.modelName },
        city: b.city,
        dealer: b.dealer,
        oem: b.oem,
        surveyStatus: survey?.status ?? null,
        surveyAmountPaise: toPaise(survey?.amountPaise),
        surveyPaidAt: survey?.paidAt ?? null,
        kitStatus: kit?.status ?? null,
        kitAmountPaise: toPaise(kit?.amountPaise),
        kitPaidAt: kit?.paidAt ?? null,
        detailsComplete: detailsComplete(b),
        createdAt: b.createdAt,
        updatedAt: b.updatedAt,
      });
    }),
  });
});

bookingRouter.post('/', requirePermission('bookings.create'), validate({ body: CreateBookingBody, query: none }), async (req, res) => {
  const body = req.body as z.infer<typeof CreateBookingBody>;
  const actor = req.user!;

  try {
    const booking = await prisma.$transaction(async (tx) => {
      const scope = await getOemScope(req);
      const oemId = body.oemId ?? (await defaultOemId(tx, scope.allowed));
      assertOemAllowed(scope, oemId);
      const existing = await tx.booking.findUnique({ where: { oemId_oemBookingId: { oemId, oemBookingId: body.bookingId } }, select: { oemBookingId: true, publicId: true } });
      if (existing) duplicate(existing.oemBookingId, existing.publicId);
      await assertOemTakesBookings(oemId, tx);
      await assertActiveDealer(tx, body.dealerId, oemId);
      const { chargerSku: skuInput, bookingId: oemBookingId, oemId: _oem, ...fields } = body;
      const sku = await resolveChargerSku(tx, skuInput);
      await assertSkuForOem(tx, sku.id, oemId);
      const pricing = await getPricing(tx, oemId);
      const now = new Date();

      const created = await tx.booking.create({
        data: {
          ...fields,
          oemId,
          oemBookingId,
          chargerSkuId: sku.id,
          source: 'MANUAL',
          createdById: actor.id,
          stages: {
            create: [
              { stage: 'SURVEY', status: 'PAUSE', amountPaise: BigInt(pricing.surveyAmountPaise), gstRate: pricing.gstRate, gstMode: pricing.gstMode, unlockedAt: now },
              { stage: 'INSTALLATION_KIT', status: 'LOCKED', amountPaise: BigInt(pricing.kitAmountPaise), gstRate: pricing.gstRate, gstMode: pricing.gstMode },
            ],
          },
        },
        include: { stages: true },
      });

      const base = { actorId: actor.id, actorRole: actor.role, ip: req.ip };
      await tx.auditLog.create({
        data: { ...base, action: 'BOOKING_CREATED', entityType: 'booking', entityId: created.id, after: { ...fields, oemId, oemBookingId, publicId: created.publicId, chargerSkuId: sku.id, chargerSkuCode: sku.skuCode, source: 'MANUAL' } },
      });
      for (const s of created.stages) {
        await tx.auditLog.create({
          data: {
            ...base,
            action: 'STAGE_CREATED',
            entityType: 'booking_stage',
            entityId: s.id,
            after: { bookingId: created.id, publicId: created.publicId, stage: s.stage, status: s.status, amountPaise: Number(s.amountPaise), gstRate: Number(s.gstRate), gstMode: s.gstMode },
          },
        });
      }
      return created;
    });

    res.status(201).json({ id: booking.id, publicId: booking.publicId, oemBookingId: booking.oemBookingId });
  } catch (e) {
    // Two users creating the same ID at the same moment: the unique key catches it.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') duplicate(body.bookingId);
    throw e;
  }
});

bookingRouter.get('/:id', requirePermission('bookings.view'), validate({ params: IdParams, query: none }), async (req, res) => {
  const { id } = await resolveBookingFor(req, String(req.params.id));
  const b = await prisma.booking.findUnique({
    where: { id },
    include: {
      oem: { select: { id: true, publicId: true, name: true, code: true, status: true } },
      dealer: true,
      chargerSku: true,
      createdBy: { select: { name: true, role: true } },
      stages: {
        include: {
          paymentRequests: {
            orderBy: { createdAt: 'desc' },
            include: {
              createdBy: { select: { name: true } },
              // Document chain of the request (Step 6b): quote now; tax invoice and credit notes in 6c/6d.
              zohoDocuments: { orderBy: { createdAt: 'asc' }, select: { id: true, type: true, zohoNumber: true, status: true, zohoStatus: true, documentDate: true, amountPaise: true, pdfPath: true, rawResponse: true } },
            },
          },
          // Failed attempts of the stage's links (captured money is shown per allocation below).
          payments: { where: { status: 'FAILED' }, orderBy: { createdAt: 'desc' } },
          // Money applied to this stage: a link payment, or this stage's part of a dealer bulk payment.
          allocations: {
            orderBy: { createdAt: 'desc' },
            include: {
              payment: { include: { batch: { select: { id: true, publicId: true } }, settlement: { select: { settledAt: true, utr: true } } } },
              zohoDocuments: { ...INVOICE_OF_ALLOCATION, select: { id: true, zohoNumber: true, rawResponse: true, status: true, pdfPath: true } },
              refunds: { orderBy: { createdAt: 'desc' }, include: { requestedBy: { select: { id: true, name: true } }, approvedBy: { select: { name: true } } } },
            },
          },
          zohoDocuments: { select: { id: true } },
        },
      },
    },
  });
  if (!b) throw new HttpError(404, 'NOT_FOUND', 'Booking not found');

  const stageIds = b.stages.map((s) => s.id);
  const requestIds = b.stages.flatMap((s) => s.paymentRequests.map((r) => r.id));
  const invoiceIds = b.stages.flatMap((s) => s.zohoDocuments.map((i) => i.id));
  const refundIds = b.stages.flatMap((s) => s.allocations.flatMap((a) => a.refunds.map((r) => r.id)));
  const logs = await prisma.auditLog.findMany({
    where: {
      OR: [
        // Rows written before Step 5g used the OEM booking ID as entity_id (the audit log is never rewritten).
        { entityType: 'booking', entityId: { in: [b.id, b.oemBookingId] } },
        { entityType: 'booking_stage', entityId: { in: stageIds } },
        { entityType: 'payment_request', entityId: { in: requestIds } },
        // Invoices before Step 6a were logged as 'invoice'; zoho_documents keep the same ids.
        { entityType: { in: ['invoice', 'zoho_document'] }, entityId: { in: invoiceIds } },
        { entityType: 'refund', entityId: { in: refundIds } },
      ],
    },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  const actorIds = [...new Set(logs.map((l) => l.actorId).filter((x): x is string => !!x))];
  const actors = new Map((await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));

  type Event = { id: string; at: Date; kind: 'audit' | 'payment'; type: string; title: string; detail?: unknown; actor?: string | null };
  const events: Event[] = logs.map((l) => ({
    id: `audit:${l.id}`,
    at: l.createdAt,
    kind: 'audit',
    type: l.action,
    title: l.action,
    detail: { before: l.before, after: l.after },
    actor: l.actorId ? (actors.get(l.actorId) ?? null) : null,
  }));

  // Bookings created before audit logging (e.g. seed data) still get an origin event.
  if (!logs.some((l) => l.action === 'BOOKING_CREATED')) {
    events.push({ id: `booking:${b.id}`, at: b.createdAt, kind: 'audit', type: 'BOOKING_CREATED', title: 'BOOKING_CREATED', actor: b.createdBy?.name ?? null });
  }

  const auditedRequests = new Set(logs.filter((l) => l.entityType === 'payment_request').map((l) => l.entityId));
  for (const s of b.stages) {
    for (const r of s.paymentRequests.filter((x) => !auditedRequests.has(x.id))) {
      const detail = { stage: s.stage, channel: r.channel, amountPaise: toPaise(r.amountPaise) };
      events.push({ id: `pr:${r.id}:created`, at: r.createdAt, kind: 'payment', type: 'REQUEST_CREATED', title: 'REQUEST_CREATED', detail, actor: r.createdBy?.name ?? null });
      if (r.lastSentAt) events.push({ id: `pr:${r.id}:sent`, at: r.lastSentAt, kind: 'payment', type: 'REQUEST_SENT', title: 'REQUEST_SENT', detail, actor: r.createdBy?.name ?? null });
      if (r.status === 'PAID' && s.paidAt) events.push({ id: `pr:${r.id}:paid`, at: s.paidAt, kind: 'payment', type: 'PAYMENT_RECEIVED', title: 'PAYMENT_RECEIVED', detail });
      if (r.status === 'CANCELLED') events.push({ id: `pr:${r.id}:cancelled`, at: r.lastSentAt ?? r.createdAt, kind: 'payment', type: 'REQUEST_CANCELLED', title: 'REQUEST_CANCELLED', detail });
    }
  }
  // Dealer emails of this booking's thread.
  const emails = await prisma.emailLog.findMany({ where: { bookingId: b.id }, orderBy: { createdAt: 'desc' }, take: 100 });
  for (const e of emails) {
    events.push({
      id: `email:${e.id}`,
      at: e.sentAt ?? e.createdAt,
      kind: 'audit',
      type: e.status === 'SENT' ? 'EMAIL_SENT' : 'EMAIL_FAILED',
      title: e.template,
      detail: { template: e.template, subject: e.subject, to: e.to, warning: e.warning, error: e.error },
    });
  }
  events.sort((a, b2) => b2.at.getTime() - a.at.getTime());

  const order = { SURVEY: 0, INSTALLATION_KIT: 1 } as const;
  const stages = await Promise.all(
    [...b.stages]
      .sort((x, y) => order[x.stage] - order[y.stage])
      .map(async (s) => ({
        ...stageView(s),
        canRequest: await canRequestPayment(b.id, s.stage),
        paymentRequests: s.paymentRequests.map((r) => ({
          id: r.id,
          channel: r.channel,
          status: r.status,
          amountPaise: toPaise(r.amountPaise),
          taxablePaise: toPaise(r.taxablePaise),
          gstPaise: toPaise(r.gstPaise),
          gstMode: r.gstMode,
          referenceId: r.referenceId,
          shortUrl: r.shortUrl,
          sendCount: r.sendCount,
          cancelReason: r.cancelReason,
          lastError: r.lastError,
          createdAt: r.createdAt,
          lastSentAt: r.lastSentAt,
          createdBy: r.createdBy?.name ?? null,
          documents: r.zohoDocuments.map((d) => ({
            id: d.id,
            type: d.type,
            number: d.type === 'INVOICE' ? invoiceLabel(d) : d.zohoNumber,
            status: d.status,
            zohoStatus: d.zohoStatus,
            date: d.documentDate,
            amountPaise: toPaise(d.amountPaise),
            hasPdf: !!d.pdfPath,
          })),
        })),
        payments: [
          ...s.allocations.map((a) => {
            const p = a.payment;
            const pending = a.refunds.filter((r) => ['REQUESTED', 'APPROVED', 'PROCESSING', 'PROCESSED'].includes(r.status)).reduce((n, r) => n + toPaise(r.amountPaise), 0);
            const live = p.status === 'CAPTURED' || p.status === 'PARTIALLY_REFUNDED';
            return {
              id: p.id,
              allocationId: a.id,
              status: p.status,
              channel: p.channel,
              // This stage's part (the whole payment for a link payment).
              amountPaise: toPaise(a.amountPaise),
              paymentTotalPaise: toPaise(p.amountPaise),
              amountRefundedPaise: toPaise(a.amountRefundedPaise),
              refundablePaise: live ? Math.max(0, toPaise(a.amountPaise) - pending) : 0,
              razorpayPaymentId: p.razorpayPaymentId,
              method: p.method,
              vpa: p.vpa,
              errorReason: p.errorReason,
              capturedAt: p.capturedAt,
              createdAt: p.createdAt,
              // "Paid via bulk payment BTCH-…"
              batch: p.batch,
              // Razorpay settlement (Step 6e): SETTLED, LATE or PENDING against the T+2 expected date.
              settlement: paymentSettlement(p),
              invoice: a.zohoDocuments[0] ? { id: a.zohoDocuments[0].id, invoiceNumber: invoiceLabel(a.zohoDocuments[0]), zohoNumber: a.zohoDocuments[0].zohoNumber, status: a.zohoDocuments[0].status, hasPdf: !!a.zohoDocuments[0].pdfPath } : null,
              refunds: a.refunds.map((r) => ({
                id: r.id,
                status: r.status,
                amountPaise: toPaise(r.amountPaise),
                reason: r.reason,
                kitAlreadyPaid: r.kitAlreadyPaid,
                selfApproved: r.selfApproved,
                failureReason: r.failureReason,
                decisionNote: r.decisionNote,
                createdAt: r.createdAt,
                requestedBy: r.requestedBy.name,
                approvedBy: r.approvedBy?.name ?? null,
                requestedById: r.requestedBy.id,
                // Manager (not their own) or the Admin who raised it; the API enforces this too.
                canDecide: r.status === 'REQUESTED' && can(req, 'refunds.approve') && canDecideRefund(req.user!, r.requestedBy.id),
              })),
            };
          }),
          ...s.payments.map((p) => ({
            id: p.id,
            allocationId: null,
            status: p.status,
            channel: p.channel,
            amountPaise: toPaise(p.amountPaise),
            paymentTotalPaise: toPaise(p.amountPaise),
            amountRefundedPaise: 0,
            refundablePaise: 0,
            razorpayPaymentId: p.razorpayPaymentId,
            method: p.method,
            vpa: p.vpa,
            errorReason: p.errorReason,
            capturedAt: p.capturedAt,
            createdAt: p.createdAt,
            batch: null,
            invoice: null,
            refunds: [],
          })),
        ].sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime()),
        // "Last attempt failed": the newest payment on an unpaid stage is a failure.
        lastFailure: !s.paidAt && s.payments[0] && (!s.allocations[0] || s.payments[0].createdAt > s.allocations[0].payment.createdAt) ? { at: s.payments[0].createdAt, reason: s.payments[0].errorReason } : null,
      })),
  );

  res.json({
    booking: maskPii(req, {
      id: b.id,
      publicId: b.publicId,
      oemBookingId: b.oemBookingId,
      customerName: b.customerName,
      phone: b.phone,
      email: b.email,
      address: b.address,
      city: b.city,
      state: b.state,
      pincode: b.pincode,
      carModel: b.carModel,
      chargerSku: bookingSkuView(b.chargerSku),
      remarks: b.remarks,
      detailsComplete: detailsComplete(b),
      source: b.source,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
      createdBy: b.createdBy?.name ?? null,
    }),
    oem: b.oem,
    dealer: { id: b.dealer.id, name: b.dealer.name, dealerCode: b.dealer.dealerCode, state: b.dealer.state, gstin: b.dealer.gstin, active: b.dealer.active },
    stages,
    timeline: events,
  });
});

/** A user without customer_pii.view only ever saw masked values: drop PII fields before validation. */
const stripHiddenPii: import('express').RequestHandler = (req, _res, next) => {
  if (!canSeePii(req) && req.body && typeof req.body === 'object') for (const k of PII_FIELDS) delete (req.body as Record<string, unknown>)[k];
  next();
};

bookingRouter.patch('/:id', requirePermission('bookings.edit'), stripHiddenPii, validate({ params: IdParams, body: UpdateBookingBody, query: none }), async (req, res) => {
  const { id, publicId } = await resolveBookingFor(req, String(req.params.id));
  const patch = req.body as z.infer<typeof UpdateBookingBody>;
  const actor = req.user!;

  await prisma.$transaction(async (tx) => {
    // Lock the row so two edits cannot interleave and write a wrong "before".
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM bookings WHERE id = ${id}::uuid FOR UPDATE`;
    if (locked.length === 0) throw new HttpError(404, 'NOT_FOUND', 'Booking not found');
    const current = await tx.booking.findUniqueOrThrow({ where: { id } });
    if (patch.dealerId && patch.dealerId !== current.dealerId) await assertActiveDealer(tx, patch.dealerId, current.oemId);

    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    const data: Prisma.BookingUncheckedUpdateInput = {};
    if (patch.chargerSku !== undefined) {
      const sku = await resolveChargerSku(tx, patch.chargerSku, current.chargerSkuId);
      if (sku.id !== current.chargerSkuId) {
        await assertSkuForOem(tx, sku.id, current.oemId);
        const old = await tx.chargerSku.findUniqueOrThrow({ where: { id: current.chargerSkuId }, select: { skuCode: true } });
        before.chargerSku = old.skuCode;
        after.chargerSku = sku.skuCode;
        data.chargerSkuId = sku.id;
      }
    }
    for (const k of BOOKING_FIELDS) {
      if (!(k in patch)) continue;
      // Without customer_pii.view the form only had masked values: never write them back.
      if (!canSeePii(req) && (PII_FIELDS as readonly string[]).includes(k)) continue;
      const next = patch[k] ?? null;
      if (next !== current[k]) {
        before[k] = current[k];
        after[k] = next;
        (data as Record<string, unknown>)[k] = next;
      }
    }
    if (Object.keys(after).length === 0) return;

    await tx.booking.update({ where: { id }, data });
    await tx.auditLog.create({
      data: {
        actorId: actor.id,
        actorRole: actor.role,
        action: 'BOOKING_UPDATED',
        entityType: 'booking',
        entityId: id,
        before: before as Prisma.InputJsonObject,
        after: after as Prisma.InputJsonObject,
        ip: req.ip,
      },
    });
  });

  res.json({ id, publicId });
});
