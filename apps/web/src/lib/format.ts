const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 0 });

/** 11800000 paise -> "₹1,18,000". Paise shown only when non-zero. */
export function formatINR(paise: number): string {
  return `₹${inr.format(paise / 100)}`;
}

export const formatCount = (n: number) => new Intl.NumberFormat('en-IN').format(n);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Returns the date parts in IST, regardless of the browser time zone. */
function istParts(iso: string | Date) {
  const d = new Date(new Date(iso).getTime() + 5.5 * 60 * 60 * 1000);
  return { d: d.getUTCDate(), m: d.getUTCMonth(), y: d.getUTCFullYear(), h: d.getUTCHours(), min: d.getUTCMinutes() };
}

/** "07 May 2026" */
export function formatDate(iso: string | Date | null | undefined): string {
  if (!iso) return '—';
  const p = istParts(iso);
  return `${String(p.d).padStart(2, '0')} ${MONTHS[p.m]} ${p.y}`;
}

/** "07 May 2026, 11:38 AM" */
export function formatDateTime(iso: string | Date | null | undefined): string {
  if (!iso) return '—';
  const p = istParts(iso);
  const h12 = p.h % 12 || 12;
  return `${formatDate(iso)}, ${String(h12).padStart(2, '0')}:${String(p.min).padStart(2, '0')} ${p.h < 12 ? 'AM' : 'PM'}`;
}

export function daysSince(iso: string | null, now = Date.now()): number {
  if (!iso) return 0;
  return Math.floor((now - new Date(iso).getTime()) / (24 * 60 * 60 * 1000));
}

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0]!.toUpperCase())
    .join('');
