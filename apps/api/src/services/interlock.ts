import type { Prisma, PrismaClient, StageType } from '@prisma/client';
import { prisma } from '../lib/db.js';

type Db = PrismaClient | Prisma.TransactionClient;

export type InterlockReason = 'BOOKING_NOT_FOUND' | 'STAGE_NOT_FOUND' | 'ALREADY_PAID' | 'SURVEY_NOT_PAID' | 'BOOKING_CANCELLED';
export type InterlockResult = { allowed: true; reason: null; message: null } | { allowed: false; reason: InterlockReason; message: string };

const deny = (reason: InterlockReason, message: string): InterlockResult => ({ allowed: false, reason, message });

/**
 * The single place that decides whether a payment request may be created for a stage.
 * The kit is allowed only after the survey is paid.
 * Step 3 must call this inside the same transaction that creates the request, after taking
 * a row lock on the booking's stages (SELECT ... FOR UPDATE), so the answer cannot go stale.
 */
/** `bookingId` is the booking uuid. */
export async function canRequestPayment(bookingId: string, stage: StageType, db: Db = prisma): Promise<InterlockResult> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(bookingId)) return deny('BOOKING_NOT_FOUND', 'Booking not found');
  const stages = await db.bookingStage.findMany({ where: { bookingId }, select: { stage: true, status: true, paidAt: true } });
  if (stages.length === 0) return deny('BOOKING_NOT_FOUND', 'Booking not found');
  const booking = await db.booking.findUnique({ where: { id: bookingId }, select: { status: true } });
  if (booking?.status === 'CANCELLED') return deny('BOOKING_CANCELLED', 'This booking is cancelled: no new payment requests');

  const survey = stages.find((s) => s.stage === 'SURVEY');
  const kit = stages.find((s) => s.stage === 'INSTALLATION_KIT');
  const target = stage === 'SURVEY' ? survey : kit;
  if (!target) return deny('STAGE_NOT_FOUND', 'Stage not found');

  const surveyPaid = survey?.status === 'INITIATE_SURVEY' && survey.paidAt != null;

  if (stage === 'SURVEY') {
    return surveyPaid ? deny('ALREADY_PAID', 'Survey is already paid') : { allowed: true, reason: null, message: null };
  }
  if (!surveyPaid) return deny('SURVEY_NOT_PAID', 'Unlocks when Survey is paid');
  if (kit!.status === 'INITIATE_INSTALLATION' || kit!.paidAt) return deny('ALREADY_PAID', 'Installation kit is already paid');
  return { allowed: true, reason: null, message: null };
}
