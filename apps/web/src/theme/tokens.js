/**
 * Theme tokens (Step 7c): the ONLY place colours are written in the web app.
 *
 * - `dark`  = the Stitch "BrightBlu Design System" values the app shipped with. They must not change.
 * - `light` = built from DESIGN.md (project root): white / gray-50 surfaces, navy ink, Electric Blue for anything
 *   interactive. `lightText` is the colour of the same token when it is used as TEXT (`text-*` classes): text needs
 *   4.5:1, also on its own 15-20% tint (status chips), so it is a darker shade of the fill.
 *
 * tailwind.config.js turns every colour into `rgb(var(--c-<name>) / <alpha>)` and writes the variables for
 * `:root[data-theme="dark"]` and `:root[data-theme="light"]`, so every existing class keeps working.
 * test/theme.test.ts checks the contrast of these pairs; test/noHardcodedColours.test.ts fails on a colour written
 * anywhere else. New screens use these tokens only and must be checked in both themes.
 *
 * Not in DESIGN.md, agreed with the product owner (04 Dec 2026): success #1e7b4f and warning #b45309, the two
 * status colours of the Jolt Install Partner report layout.
 */

/* DESIGN.md palette (section 3 and 9). */
const NAVY = '#1b2a6c';
const BLUE = '#2160e6';
const BLUE_BRIGHT = '#3f7bff';
const CYAN = '#12c4e6';
const CRIMSON = '#e5205f';
const WHITE = '#ffffff';
const GRAY_50 = '#f5f7fb';
const GRAY_100 = '#e8ecf5';
const GRAY_300 = '#c3cade';
const GRAY_500 = '#7d87a8';
const GRAY_700 = '#3d4666';
const SUCCESS = '#1e7b4f';
const WARNING = '#b45309';

/*
 * Adjusted for contrast (WCAG AA, 4.5:1 for text). Each is the palette colour above made darker until it reads on
 * white, gray-50, gray-100 and on its own 20% tint:
 *   Electric Blue #2160e6 -> #1b4fbd   success #1e7b4f -> #186440   warning #b45309 -> #8d4107
 *   crimson #e5205f -> #a41744         gray-500 #7d87a8 -> #5c6585 (muted text; gray-500 itself is 3.6:1 on white)
 */
const BLUE_TEXT = '#1b4fbd';
const SUCCESS_TEXT = '#186440';
const WARNING_TEXT = '#8d4107';
const DANGER_TEXT = '#a41744';
const MUTED_TEXT = '#5c6585';

/** @type {Record<string, { dark: string, light: string, lightText?: string }>} */
export const COLORS = {
  /* Surfaces. Dark: lowest < page < low (cards) < container < high < highest. Light: white cards on a gray-50 page. */
  background: { dark: '#040e3a', light: GRAY_50 },
  surface: { dark: '#040e3a', light: GRAY_50, lightText: WHITE },
  'surface-dim': { dark: '#040e3a', light: GRAY_100 },
  'surface-bright': { dark: '#2d3662', light: GRAY_300 },
  'surface-variant': { dark: '#28325d', light: GRAY_100 },
  'surface-container-lowest': { dark: '#000836', light: GRAY_100 },
  'surface-container-low': { dark: '#0d1843', light: WHITE },
  'surface-container': { dark: '#121c47', light: GRAY_50 },
  'surface-container-high': { dark: '#1d2752', light: GRAY_100 },
  'surface-container-highest': { dark: '#28325d', light: GRAY_300 },
  'bb-surface-card': { dark: '#131b38', light: WHITE },
  'bb-surface-card-hover': { dark: '#17234a', light: GRAY_50 },

  /* Text. */
  'on-surface': { dark: '#dde1ff', light: NAVY },
  /** Strongest text (was `text-white`): input values, auth headings. */
  'on-surface-strong': { dark: '#ffffff', light: NAVY },
  'on-surface-variant': { dark: '#c3c6d7', light: GRAY_700 },
  /** Muted text and captions. */
  outline: { dark: '#8d90a0', light: GRAY_500, lightText: MUTED_TEXT },
  /** Decorative dividers (not control boundaries). */
  'outline-variant': { dark: '#434654', light: GRAY_300 },
  'bb-border-subtle': { dark: '#1e2b58', light: GRAY_100 },

  /* Primary (Electric Blue) and the cyan accent. In light, links and accents are blue: cyan never carries text. */
  primary: { dark: '#b4c5ff', light: BLUE, lightText: BLUE_TEXT },
  'primary-container': { dark: '#2160e6', light: BLUE },
  'on-primary-container': { dark: '#e7eaff', light: WHITE },
  /** Text on a solid primary or status fill (was `text-white`): white in both themes. */
  'on-primary': { dark: '#ffffff', light: WHITE },
  'primary-fixed': { dark: '#dbe1ff', light: NAVY },
  'primary-fixed-dim': { dark: '#b4c5ff', light: BLUE, lightText: BLUE_TEXT },
  secondary: { dark: '#4bddff', light: BLUE, lightText: BLUE_TEXT },
  'secondary-container': { dark: '#01c1e3', light: CYAN, lightText: BLUE_TEXT },
  'secondary-fixed': { dark: '#aeecff', light: NAVY },
  'bb-blue-bright': { dark: '#3f7bff', light: BLUE_BRIGHT, lightText: BLUE_TEXT },
  'bb-border-focus': { dark: '#3f7bff', light: BLUE },
  /** Primary button: the blue to cyan sweep in dark; flat Electric Blue in light (DESIGN.md section 7). */
  'btn-primary-from': { dark: '#2160e6', light: BLUE },
  'btn-primary-via': { dark: '#3f7bff', light: BLUE },
  'btn-primary-to': { dark: '#01c1e3', light: BLUE },

  /* Danger / crimson. */
  tertiary: { dark: '#ffb2bd', light: CRIMSON, lightText: DANGER_TEXT },
  'tertiary-container': { dark: '#d20553', light: CRIMSON },
  /** Solid danger fill that carries white text (count badges): crimson in dark, the darker text shade in light. */
  'danger-solid': { dark: '#e5205f', light: DANGER_TEXT },
  error: { dark: '#ffb4ab', light: CRIMSON, lightText: DANGER_TEXT },
  /** Start of the duplicate-booking alert band. Light: crimson at 15% on white (the same tint the chips use). */
  'error-container': { dark: '#93000a', light: '#fbdee7' },

  /* Brand constants. */
  'bb-navy': { dark: '#1b2a6c', light: NAVY },
  'bb-navy-deep': { dark: '#101a45', light: '#101a45' },
  'bb-ink': { dark: '#0e1220', light: '#0e1220' },
  /** Text of a text selection (on the `secondary` highlight): ink on cyan in dark, white on blue in light. */
  'on-selection': { dark: '#0e1220', light: WHITE },
  /** Always white: the plate behind an OEM logo and the email preview (emails are not themed). */
  paper: { dark: '#ffffff', light: WHITE },
  /** Small print inside the email preview. */
  'paper-muted': { dark: '#6b7280', light: '#6b7280' },
  /** Mint is accent-only in DESIGN.md (never text on white): as text in light it is the body text colour. */
  'bb-mint': { dark: '#9fd8c7', light: '#9fd8c7', lightText: GRAY_700 },

  /* Status. */
  'bb-status-available': { dark: '#10b981', light: SUCCESS, lightText: SUCCESS_TEXT },
  'bb-status-charging': { dark: '#2160e6', light: BLUE, lightText: BLUE_TEXT },
  'bb-status-preparing': { dark: '#f59e0b', light: WARNING, lightText: WARNING_TEXT },
  'bb-status-finishing': { dark: '#f97316', light: WARNING, lightText: WARNING_TEXT },
  'bb-status-faulted': { dark: '#e5205f', light: CRIMSON, lightText: DANGER_TEXT },
  'bb-status-offline': { dark: '#4b5563', light: GRAY_500, lightText: MUTED_TEXT },
};

/**
 * Whole-value tokens (shadows, borders with alpha, the browser colour scheme). Used as `var(--fx-<name>)`.
 * @type {Record<string, { dark: string, light: string }>}
 */
export const EFFECTS = {
  /** Form controls draw this as an inset 1px line: nothing in dark (fill only), a 3:1 border in light. */
  'control-border': { dark: 'transparent', light: GRAY_500 },
  /** Input placeholder text. */
  placeholder: { dark: 'rgb(141 144 160 / 0.6)', light: MUTED_TEXT },
  /** Card elevation. Dark = Tailwind's shadow-lg; light = DESIGN.md card shadow plus its 1px gray-100 border. */
  'shadow-card': { dark: '0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)', light: `0 0 0 1px ${GRAY_100}, 0 4px 20px rgb(16 26 69 / 0.08)` },
  /** Dialogs and the side panel. Dark = Tailwind's shadow-2xl. */
  'shadow-overlay': { dark: '0 25px 50px -12px rgb(0 0 0 / 0.25)', light: `0 0 0 1px ${GRAY_100}, 0 16px 40px rgb(16 26 69 / 0.16)` },
  'shadow-focus-ring': { dark: '0 0 0 2px rgba(63,123,255,0.4)', light: `0 0 0 2px ${BLUE}` },
  /* Glows belong to the dark theme; light keeps a soft blue lift or nothing. */
  'shadow-glow-primary': { dark: '0 0 12px rgba(33,96,230,0.35)', light: '0 2px 8px rgb(33 96 230 / 0.25)' },
  'shadow-glow-cyan': { dark: '0 0 16px rgba(1,193,227,0.35)', light: '0 0 0 0 transparent' },
  'shadow-glow-crimson': { dark: '0 0 12px rgba(229,32,95,0.6)', light: '0 0 0 0 transparent' },
  'shadow-bar-crimson': { dark: '0 0 8px rgba(229,32,95,0.7)', light: '0 0 0 0 transparent' },
  'shadow-bar-cyan': { dark: '0 0 8px rgba(1,193,227,0.6)', light: '0 0 0 0 transparent' },
  'shadow-bar-tertiary': { dark: '0 0 12px rgba(210,5,83,0.5)', light: '0 0 0 0 transparent' },
  'shadow-bar-login': { dark: '0 0 8px rgba(229,32,95,0.8)', light: '0 0 0 0 transparent' },
  /** Primary button. Dark = Tailwind's shadow-lg in the button's blue at 25%. */
  'shadow-btn-primary': { dark: '0 10px 15px -3px rgb(33 96 230 / 0.25), 0 4px 6px -4px rgb(33 96 230 / 0.25)', light: '0 2px 8px rgb(33 96 230 / 0.25)' },
  /** A selected option card. */
  'shadow-selected': { dark: '0 0 16px rgba(63,123,255,0.2)', light: '0 2px 8px rgb(33 96 230 / 0.15)' },
  'shadow-topbar': { dark: '0 1px 8px rgba(0,0,0,0.25)', light: `0 1px 0 ${GRAY_100}, 0 2px 8px rgb(16 26 69 / 0.06)` },
  /** The side panel's footer, lifted above the scrolling content. */
  'shadow-footer': { dark: '0 -4px 24px rgba(0,0,0,0.4)', light: `0 -1px 0 ${GRAY_100}, 0 -4px 16px rgb(16 26 69 / 0.06)` },
  /** Native controls (date picker, scrollbars inside inputs). */
  'color-scheme': { dark: 'dark', light: 'light' },
};

export const THEMES = /** @type {const} */ (['dark', 'light']);

/** "#040e3a" -> "4 14 58" (the form Tailwind's `rgb(var(--x) / <alpha-value>)` needs). */
export const triplet = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(' ');

/** Every CSS variable of one theme: `--c-<colour>`, `--c-<colour>-text` and `--fx-<effect>`. */
export function themeVariables(theme) {
  /** @type {Record<string, string>} */
  const vars = {};
  for (const [name, c] of Object.entries(COLORS)) {
    vars[`--c-${name}`] = triplet(c[theme]);
    vars[`--c-${name}-text`] = triplet(theme === 'light' ? (c.lightText ?? c.light) : c.dark);
  }
  for (const [name, e] of Object.entries(EFFECTS)) vars[`--fx-${name}`] = e[theme];
  return vars;
}

/** Tailwind `colors`: fills, borders, rings, gradients. */
export const tailwindColors = () => Object.fromEntries(Object.keys(COLORS).map((n) => [n, `rgb(var(--c-${n}) / <alpha-value>)`]));
/** Tailwind `textColor`: the text shade of each token. */
export const tailwindTextColors = () => ({
  ...Object.fromEntries(Object.keys(COLORS).map((n) => [n, `rgb(var(--c-${n}-text) / <alpha-value>)`])),
  // Placeholder text carries its own alpha in dark, so it is a whole value.
  placeholder: 'var(--fx-placeholder)',
});
