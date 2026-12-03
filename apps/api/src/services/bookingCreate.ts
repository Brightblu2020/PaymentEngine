import { Prisma, type ActorType, type Role } from '@prisma/client';
import { HttpError } from '../lib/errors.js';
import { resolveChargerSku } from './chargerSkus.js';
import { assertOemTakesBookings } from './oems.js';
import { getPricing } from './settings.js';

type Tx = Prisma.TransactionClient;

export type BookingFields = {
  customerName?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  pincode?: string | null;
  carModel?: string | null;
  remarks?: string | null;
  caseId?: string | null;
  /** YYYY-MM-DD */
  expectedDeliveryDate?: string | null;
};

/** "2026-12-20" → a Date for a @db.Date column (UTC midnight). */
export const dateOnly = (d: string | null | undefined) => (d ? new Date(`${d}T00:00:00Z`) : d === null ? null : undefined);

/** The dealer must be active and belong to the booking's OEM (dealers are OEM-owned). */
export async function assertActiveDealer(db: Tx, dealerId: string, oemId: string) {
  const dealer = await db.dealer.findFirst({ where: { id: dealerId, oemId }, select: { active: true } });
  if (!dealer || !dealer.active) {
    throw new HttpError(422, 'INVALID_DEALER', 'Selected dealer does not exist, is inactive, or does not work with this OEM');
  }
}

/** The charger SKU must be enabled for the booking's OEM (Settings → OEMs → Charger SKUs). */
export async function assertSkuForOem(db: Tx, chargerSkuId: string, oemId: string) {
  const link = await db.oemChargerSku.findUnique({ where: { oemId_chargerSkuId: { oemId, chargerSkuId } }, select: { active: true } });
  if (!link?.active) throw new HttpError(422, 'SKU_NOT_FOR_OEM', "This charger SKU is not enabled for the booking's OEM");
}

export function duplicateBooking(oemBookingId: string, publicId?: string): never {
  throw new HttpError(409, 'DUPLICATE_BOOKING', 'This OEM already has a booking with this ID', { existingBookingId: oemBookingId, existingPublicId: publicId ?? null });
}

export function duplicateCase(caseId: string, publicId?: string): never {
  throw new HttpError(409, 'DUPLICATE_CASE_ID', 'This OEM already has a booking with this case ID', { caseId, existingPublicId: publicId ?? null });
}

/**
 * Creates a booking with its two stages (Survey PAUSE, Kit LOCKED) at the OEM's current prices, audited.
 * Used by the staff screen (source MANUAL) and the partner API (source API). Runs inside the caller's transaction.
 */
export async function createBookingTx(
  tx: Tx,
  input: { oemId: string; oemBookingId: string; dealerId: string; chargerSku: string; fields: BookingFields },
  ctx: { actorId: string; actorRole: Role; actorType?: ActorType; ip?: string | null; source: 'MANUAL' | 'API'; apiClientId?: string | null },
) {
  const { oemId, oemBookingId, dealerId, fields } = input;
  const existing = await tx.booking.findUnique({ where: { oemId_oemBookingId: { oemId, oemBookingId } }, select: { oemBookingId: true, publicId: true } });
  if (existing) duplicateBooking(existing.oemBookingId, existing.publicId);
  if (fields.caseId) {
    const sameCase = await tx.booking.findUnique({ where: { oemId_caseId: { oemId, caseId: fields.caseId } }, select: { publicId: true } });
    if (sameCase) duplicateCase(fields.caseId, sameCase.publicId);
  }
  await assertOemTakesBookings(oemId, tx);
  await assertActiveDealer(tx, dealerId, oemId);
  const sku = await resolveChargerSku(tx, input.chargerSku);
  await assertSkuForOem(tx, sku.id, oemId);
  const pricing = await getPricing(tx, oemId);
  const now = new Date();
  const { expectedDeliveryDate, ...rest } = fields;

  const created = await tx.booking.create({
    data: {
      ...rest,
      expectedDeliveryDate: dateOnly(expectedDeliveryDate),
      oemId,
      oemBookingId,
      dealerId,
      chargerSkuId: sku.id,
      source: ctx.source,
      apiClientId: ctx.apiClientId ?? null,
      createdById: ctx.actorId,
      stages: {
        create: [
          { stage: 'SURVEY', status: 'PAUSE', amountPaise: BigInt(pricing.surveyAmountPaise), gstRate: pricing.gstRate, gstMode: pricing.gstMode, unlockedAt: now },
          { stage: 'INSTALLATION_KIT', status: 'LOCKED', amountPaise: BigInt(pricing.kitAmountPaise), gstRate: pricing.gstRate, gstMode: pricing.gstMode },
        ],
      },
    },
    include: { stages: true },
  });

  const base = { actorId: ctx.actorId, actorRole: ctx.actorRole, actorType: ctx.actorType ?? null, ip: ctx.ip ?? null };
  await tx.auditLog.create({
    data: {
      ...base,
      action: 'BOOKING_CREATED',
      entityType: 'booking',
      entityId: created.id,
      after: { ...fields, dealerId, oemId, oemBookingId, publicId: created.publicId, chargerSkuId: sku.id, chargerSkuCode: sku.skuCode, source: ctx.source, apiClientId: ctx.apiClientId ?? null },
    },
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
  return { ...created, sku };
}
