import type { GstMode } from '@prisma/client';

export type GstBreakdown = {
  mode: GstMode;
  ratePercent: number;
  /** What the customer pays. */
  totalPaise: number;
  /** Value before GST. */
  taxablePaise: number;
  gstPaise: number;
};

/**
 * INCLUSIVE: `amountPaise` already contains GST. taxable = amount / (1 + rate).
 * EXCLUSIVE: `amountPaise` is the base; GST is added on top.
 * Rounded to the nearest paisa; total always equals taxable + gst.
 */
export function gstBreakdown(amountPaise: number, ratePercent: number, mode: GstMode): GstBreakdown {
  if (!Number.isInteger(amountPaise) || amountPaise < 0) throw new Error('amountPaise must be a non-negative integer');
  if (ratePercent < 0) throw new Error('ratePercent must be >= 0');
  if (mode === 'INCLUSIVE') {
    const taxablePaise = Math.round((amountPaise * 100) / (100 + ratePercent));
    return { mode, ratePercent, totalPaise: amountPaise, taxablePaise, gstPaise: amountPaise - taxablePaise };
  }
  const gstPaise = Math.round((amountPaise * ratePercent) / 100);
  return { mode, ratePercent, totalPaise: amountPaise + gstPaise, taxablePaise: amountPaise, gstPaise };
}
