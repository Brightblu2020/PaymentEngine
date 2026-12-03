import { z } from 'zod';

const IST_OFFSET_MIN = 330;

/**
 * Date-time from the partner: ISO 8601 with an offset ("2026-12-03T14:11:00+05:30"), or the Indian form Tata Power
 * uses on screen, read as IST: "3/12/2026 2:11 PM", "03/12/2026 14:11" (day first). Returns a Date or null.
 */
export function parsePartnerDateTime(v: string): Date | null {
  const s = v.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?$/.exec(s);
  if (!m) return null;
  const [, dd, mm, yyyy, hh, mi, ss, ampm] = m;
  let h = Number(hh);
  if (ampm) {
    if (h < 1 || h > 12) return null;
    const pm = ampm.toUpperCase() === 'PM';
    h = (h % 12) + (pm ? 12 : 0);
  } else if (h > 23) return null;
  const day = Number(dd);
  const month = Number(mm);
  const utc = Date.UTC(Number(yyyy), month - 1, day, h, Number(mi), Number(ss ?? 0)) - IST_OFFSET_MIN * 60_000;
  const d = new Date(utc);
  // Reject 31/02 etc.: the IST calendar date must round-trip.
  const ist = new Date(utc + IST_OFFSET_MIN * 60_000);
  if (ist.getUTCDate() !== day || ist.getUTCMonth() !== month - 1 || Number(mi) > 59) return null;
  return d;
}

/** Date only: "2026-12-20" or "20/12/2026" (day first). Returns "YYYY-MM-DD" or null. */
export function parsePartnerDate(v: string): string | null {
  const s = v.trim();
  let y: number, mo: number, d: number;
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else {
    m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(s);
    if (!m) return null;
    [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

export const PartnerDateTime = z
  .string()
  .trim()
  .min(1, 'Required')
  .transform((v, ctx) => {
    const d = parsePartnerDateTime(v);
    if (!d) {
      ctx.addIssue({ code: 'custom', message: 'Use ISO 8601 with offset (2026-12-03T14:11:00+05:30) or DD/MM/YYYY hh:mm AM/PM (IST)' });
      return z.NEVER;
    }
    return d;
  });

export const PartnerDate = z
  .string()
  .trim()
  .min(1, 'Required')
  .transform((v, ctx) => {
    const d = parsePartnerDate(v);
    if (!d) {
      ctx.addIssue({ code: 'custom', message: 'Use YYYY-MM-DD or DD/MM/YYYY' });
      return z.NEVER;
    }
    return d;
  });

/** IST "2026-12-03T14:11:00+05:30" for responses. */
export function istIso(d: Date): string {
  const t = new Date(d.getTime() + IST_OFFSET_MIN * 60_000).toISOString().slice(0, 19);
  return `${t}+05:30`;
}
