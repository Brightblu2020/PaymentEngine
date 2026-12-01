import type { GstMode, Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';

type Db = PrismaClient | Prisma.TransactionClient;

export const SETTING_KEYS = {
  gstRate: 'gst_rate',
} as const;

export type Pricing = { surveyAmountPaise: number; kitAmountPaise: number; gstRate: number; gstMode: GstMode };

/** Global GST rate (Settings → Company & GST). */
export async function getGstRate(db: Db = prisma): Promise<number> {
  const row = await db.setting.findUnique({ where: { key: SETTING_KEYS.gstRate } });
  const rate = z.number().min(0).max(100).safeParse(row?.value);
  if (!rate.success) throw new Error('The GST rate setting is missing or invalid. Run the seed or fix Settings → Company & GST.');
  return rate.data;
}

/**
 * Pricing for new bookings and requests: the OEM's Survey/Kit amounts and GST mode (OEM settings → Pricing)
 * with the global GST rate. There are no global amounts; an OEM without pricing cannot take bookings.
 */
export async function getPricing(db: Db = prisma, oemId: string): Promise<Pricing> {
  const [o, gstRate] = await Promise.all([db.oemPricing.findUnique({ where: { oemId } }), getGstRate(db)]);
  if (!o) throw new HttpError(422, 'OEM_PRICING_MISSING', 'This OEM has no pricing yet (OEM settings → Pricing)');
  return { surveyAmountPaise: Number(o.surveyAmountPaise), kitAmountPaise: Number(o.kitAmountPaise), gstRate, gstMode: o.gstMode };
}
