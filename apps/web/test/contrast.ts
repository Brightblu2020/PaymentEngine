/** WCAG contrast helpers and the token pairs the app really draws (Step 7c). */
import { COLORS, EFFECTS, type ThemeName } from '../src/theme/tokens.js';

type RGB = [number, number, number];
export const rgb = (hex: string): RGB => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as RGB;
const lum = (c: RGB) => {
  const [r, g, b] = c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as RGB;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: RGB, b: RGB) => {
  const x = lum(a), y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
/** `fg` at `alpha` over `bg` (how a `bg-x/20` tint ends up on a surface). */
export const over = (fg: RGB, bg: RGB, alpha: number): RGB => fg.map((v, i) => v * alpha + bg[i]! * (1 - alpha)) as RGB;

const token = (name: string) => {
  const c = COLORS[name];
  if (!c) throw new Error(`Unknown colour token: ${name}`);
  return c;
};
export const fill = (theme: ThemeName, name: string) => rgb(token(name)[theme]);
export const text = (theme: ThemeName, name: string) => rgb(theme === 'light' ? (token(name).lightText ?? token(name).light) : token(name).dark);

/** Surfaces text sits on: the page, cards, and the blocks inside cards. */
export const SURFACES = ['background', 'surface-container-low', 'surface-container', 'surface-container-high', 'surface-container-lowest', 'bb-surface-card'];
/** Body-size text colours (4.5:1 on every surface). */
export const TEXT = ['on-surface', 'on-surface-strong', 'on-surface-variant', 'outline', 'primary', 'secondary', 'secondary-container', 'bb-blue-bright', 'error', 'tertiary', 'bb-mint', 'bb-status-available', 'bb-status-preparing', 'bb-status-faulted'];
/** Status chips and banners: the token as text on its own tint (15% and 20%) over a card or an inner block. */
export const TINTED = ['bb-status-available', 'bb-status-preparing', 'bb-status-faulted', 'primary'];
export const TINT_OF: Record<string, string> = { primary: 'primary-container' };
/** Text on a solid fill. */
export const ON_FILL: [string, string][] = [
  ['on-primary', 'primary-container'],
  ['on-primary', 'btn-primary-from'],
  ['on-primary', 'btn-primary-via'],
  ['on-primary', 'btn-primary-to'],
  ['on-primary', 'danger-solid'],
  ['on-primary-container', 'primary-container'],
  ['surface', 'bb-status-available'],
  ['on-selection', 'secondary'],
  ['on-surface', 'surface-container-highest'],
  ['on-surface-variant', 'surface-container-highest'],
  ['secondary-fixed', 'surface-container-highest'],
  ['on-surface', 'surface-bright'],
];

export type Pair = { name: string; ratio: number; min: number };
/** Every checked pair of one theme with its ratio and the ratio it must reach. */
export function pairs(theme: ThemeName): Pair[] {
  const out: Pair[] = [];
  for (const t of TEXT) for (const s of SURFACES) out.push({ name: `text ${t} on ${s}`, ratio: contrast(text(theme, t), fill(theme, s)), min: 4.5 });
  for (const t of TINTED) {
    for (const s of ['surface-container-low', 'surface-container', 'background']) {
      for (const a of [0.15, 0.2]) out.push({ name: `text ${t} on its ${a * 100}% tint over ${s}`, ratio: contrast(text(theme, t), over(fill(theme, TINT_OF[t] ?? t), fill(theme, s), a)), min: 4.5 });
    }
  }
  for (const [t, f] of ON_FILL) out.push({ name: `text ${t} on fill ${f}`, ratio: contrast(text(theme, t), fill(theme, f)), min: 4.5 });
  // Control boundaries (inputs, selects): 3:1 against the surface they sit on. Dark draws controls as fills.
  const border = EFFECTS['control-border']![theme];
  if (border !== 'transparent') for (const s of ['background', 'surface-container-low', 'surface-container']) out.push({ name: `control border on ${s}`, ratio: contrast(rgb(border), fill(theme, s)), min: 3 });
  // Focus ring and status bars are non-text marks: 3:1.
  for (const f of ['bb-border-focus', 'bb-status-available', 'bb-status-preparing', 'bb-status-faulted', 'primary-container']) out.push({ name: `mark ${f} on surface-container-low`, ratio: contrast(fill(theme, f), fill(theme, 'surface-container-low')), min: 3 });
  return out;
}
