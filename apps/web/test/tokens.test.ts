/** Step 7c: contrast of the theme token pairs (WCAG AA), and the shape of the token file. */
import { describe, expect, it } from 'vitest';
import { COLORS, EFFECTS, themeVariables } from '../src/theme/tokens.js';
import { pairs } from './contrast';

/**
 * Dark is the look the app shipped with and was kept pixel for pixel (product owner's rule for Step 7c), so these
 * pairs of the original Stitch palette stay below 4.5:1. Nothing may be added here: a new failure fails the test.
 * To fix one, change the dark value in tokens.js (that changes the dark look) and delete its line.
 */
const KNOWN_DARK = [
  // Bright blue text (required-field star, links on the auth pages).
  'text bb-blue-bright on surface-container-low',
  'text bb-blue-bright on surface-container',
  'text bb-blue-bright on surface-container-high',
  'text bb-blue-bright on bb-surface-card',
  // Crimson text on the dark surfaces and on its own tint (danger chips, overdue amounts).
  'text bb-status-faulted on background',
  'text bb-status-faulted on surface-container-low',
  'text bb-status-faulted on surface-container',
  'text bb-status-faulted on surface-container-high',
  'text bb-status-faulted on surface-container-lowest',
  'text bb-status-faulted on bb-surface-card',
  'text bb-status-faulted on its 15% tint over surface-container-low',
  'text bb-status-faulted on its 20% tint over surface-container-low',
  'text bb-status-faulted on its 15% tint over surface-container',
  'text bb-status-faulted on its 20% tint over surface-container',
  'text bb-status-faulted on its 15% tint over background',
  'text bb-status-faulted on its 20% tint over background',
  // White on the bright-blue middle and the cyan end of the primary button gradient, and on the crimson count badge.
  'text on-primary on fill btn-primary-via',
  'text on-primary on fill btn-primary-to',
  'text on-primary on fill danger-solid',
];

describe('contrast (WCAG AA: 4.5:1 text, 3:1 control borders and marks)', () => {
  it('light: every pair passes', () => {
    const bad = pairs('light').filter((p) => p.ratio < p.min).map((p) => `${p.ratio.toFixed(2)} < ${p.min}  ${p.name}`);
    expect(bad, bad.join('\n')).toEqual([]);
  });

  it('dark: only the known pairs of the original palette are below AA', () => {
    const bad = pairs('dark').filter((p) => p.ratio < p.min).map((p) => p.name);
    expect(bad.sort()).toEqual([...KNOWN_DARK].sort());
  });
});

describe('token file', () => {
  it('every colour has a dark and a light value as #rrggbb', () => {
    for (const [name, c] of Object.entries(COLORS)) {
      for (const v of [c.dark, c.light, c.lightText ?? c.light]) expect(v, name).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('both themes define exactly the same variables', () => {
    const dark = themeVariables('dark');
    const light = themeVariables('light');
    expect(Object.keys(light).sort()).toEqual(Object.keys(dark).sort());
    expect(Object.keys(dark).length).toBe(Object.keys(COLORS).length * 2 + Object.keys(EFFECTS).length);
    expect(dark['--c-background']).toBe('4 14 58');
    expect(light['--c-background']).toBe('245 247 251');
  });

  it('dark keeps the values the app shipped with (spot check of the original Stitch palette)', () => {
    const d = themeVariables('dark');
    expect([d['--c-surface-container-low'], d['--c-on-surface'], d['--c-primary-container'], d['--c-secondary'], d['--c-bb-status-available'], d['--c-bb-status-faulted']]).toEqual([
      '13 24 67',
      '221 225 255',
      '33 96 230',
      '75 221 255',
      '16 185 129',
      '229 32 95',
    ]);
    // In dark, text and fill are the same colour for every token.
    for (const name of Object.keys(COLORS)) expect(d[`--c-${name}-text`], name).toBe(d[`--c-${name}`]);
  });
});
