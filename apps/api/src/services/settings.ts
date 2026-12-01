import type { GstMode, Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/db.js';

type Db = PrismaClient | Prisma.TransactionClient;

export const SETTING_KEYS = {
  surveyAmount: 'survey_amount_paise',
  kitAmount: 'kit_amount_paise',
  gstRate: 'gst_rate',
  gstMode: 'gst_mode',
} as const;

const PricingSchema = z.object({
  surveyAmountPaise: z.number().int().positive(),
  kitAmountPaise: z.number().int().positive(),
  gstRate: z.number().min(0).max(100),
  gstMode: z.enum(['INCLUSIVE', 'EXCLUSIVE']),
});
export type Pricing = { surveyAmountPaise: number; kitAmountPaise: number; gstRate: number; gstMode: GstMode };

/** Reads the pricing settings. Throws if any key is missing, so a booking is never created with a guessed amount. */
/**
 * Pricing for new bookings and requests. With an OEM, its own Survey / Kit amounts and GST mode
 * (Settings → OEMs → Pricing) override the global ones; the GST rate stays global.
 */
export async function getPricing(db: Db = prisma, oemId?: string): Promise<Pricing> {
  const base = await getGlobalPricing(db);
  if (!oemId) return base;
  const o = await db.oemPricing.findUnique({ where: { oemId } });
  if (!o) return base;
  return {
    ...base,
    surveyAmountPaise: o.surveyAmountPaise != null ? Number(o.surveyAmountPaise) : base.surveyAmountPaise,
    kitAmountPaise: o.kitAmountPaise != null ? Number(o.kitAmountPaise) : base.kitAmountPaise,
    gstMode: o.gstMode ?? base.gstMode,
  };
}

async function getGlobalPricing(db: Db): Promise<Pricing> {
  const rows = await db.setting.findMany({ where: { key: { in: Object.values(SETTING_KEYS) } } });
  const get = (k: string) => rows.find((r) => r.key === k)?.value;
  const parsed = PricingSchema.safeParse({
    surveyAmountPaise: get(SETTING_KEYS.surveyAmount),
    kitAmountPaise: get(SETTING_KEYS.kitAmount),
    gstRate: get(SETTING_KEYS.gstRate),
    gstMode: get(SETTING_KEYS.gstMode),
  });
  if (!parsed.success) throw new Error('Pricing settings are missing or invalid. Run the seed or fix the settings table.');
  return parsed.data;
}
