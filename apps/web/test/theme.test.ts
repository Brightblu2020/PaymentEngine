/** Step 7c: the theme resolver (Light / Dark / System + OS change), persistence, and the account sync. */
import { describe, expect, it, vi } from 'vitest';
import { createThemeSync } from '../src/theme/sync';
import { createThemeController, DEFAULT_CHOICE, parseChoice, resolveTheme, THEME_KEY } from '../src/theme/theme';

const storage = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
};
/** A fake `matchMedia('(prefers-color-scheme: light)')` whose value the test can flip. */
const media = (light: boolean) => {
  const fns = new Set<() => void>();
  const m = {
    matches: light,
    addEventListener: (_: 'change', fn: () => void) => void fns.add(fn),
    removeEventListener: (_: 'change', fn: () => void) => void fns.delete(fn),
    set(next: boolean) {
      m.matches = next;
      for (const fn of fns) fn();
    },
    listeners: fns,
  };
  return m;
};
const root = () => {
  const attrs: Record<string, string> = {};
  return { setAttribute: (k: string, v: string) => void (attrs[k] = v), attrs };
};

describe('theme choice', () => {
  it('defaults to dark and accepts LIGHT / DARK / SYSTEM in any letter case; junk falls back to dark', () => {
    expect(DEFAULT_CHOICE).toBe('dark');
    expect(parseChoice(null)).toBe('dark');
    expect(parseChoice(undefined)).toBe('dark');
    expect(parseChoice('')).toBe('dark');
    expect(parseChoice('blue')).toBe('dark');
    expect(parseChoice(42)).toBe('dark');
    expect(parseChoice('light')).toBe('light');
    expect(parseChoice('LIGHT')).toBe('light');
    expect(parseChoice('System')).toBe('system');
    expect(parseChoice('DARK')).toBe('dark');
  });

  it('resolves Light and Dark as chosen, and System from the OS', () => {
    expect(resolveTheme('light', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', true)).toBe('dark');
    expect(resolveTheme('system', true)).toBe('light');
    expect(resolveTheme('system', false)).toBe('dark');
  });
});

describe('theme controller', () => {
  it('a new visitor gets dark, whatever the OS says', () => {
    const r = root();
    const c = createThemeController({ storage: storage(), media: media(true), root: r });
    expect(c.choice()).toBe('dark');
    expect(r.attrs['data-theme']).toBe('dark');
  });

  it('applies and saves a choice under the key bluops-theme, and reads it back on the next visit', () => {
    const s = storage();
    const r = root();
    const c = createThemeController({ storage: s, media: media(false), root: r });
    c.set('light');
    expect(r.attrs['data-theme']).toBe('light');
    expect(THEME_KEY).toBe('bluops-theme');
    expect(s.data.get('bluops-theme')).toBe('light');
    // The next page load.
    const r2 = root();
    const c2 = createThemeController({ storage: s, media: media(false), root: r2 });
    expect(c2.choice()).toBe('light');
    expect(r2.attrs['data-theme']).toBe('light');
  });

  it('System follows the OS and updates live; Light and Dark ignore OS changes', () => {
    const m = media(false);
    const r = root();
    const c = createThemeController({ storage: storage({ 'bluops-theme': 'system' }), media: m, root: r });
    const seen: string[] = [];
    c.subscribe((choice, theme) => seen.push(`${choice}:${theme}`));
    expect(r.attrs['data-theme']).toBe('dark');
    m.set(true);
    expect(r.attrs['data-theme']).toBe('light');
    m.set(false);
    expect(r.attrs['data-theme']).toBe('dark');
    expect(seen).toEqual(['system:light', 'system:dark']);
    c.set('dark');
    m.set(true);
    expect(r.attrs['data-theme']).toBe('dark');
    c.set('light');
    m.set(false);
    expect(r.attrs['data-theme']).toBe('light');
    c.dispose();
    expect(m.listeners.size).toBe(0);
  });

  it('still works when storage is blocked (private window): the choice lasts for the page', () => {
    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    const r = root();
    const c = createThemeController({ storage: blocked, media: null, root: r });
    expect(r.attrs['data-theme']).toBe('dark');
    c.set('light');
    expect(r.attrs['data-theme']).toBe('light');
    expect(c.choice()).toBe('light');
  });
});

describe('account sync', () => {
  const setup = (saved?: string) => {
    const controller = createThemeController({ storage: storage(saved ? { 'bluops-theme': saved } : {}), media: media(false), root: root() });
    const save = vi.fn(async (_theme: string) => undefined);
    return { controller, save, sync: createThemeSync({ controller, save }) };
  };
  const settle = () => new Promise((ok) => setTimeout(ok, 0));

  it('applies the choice saved on the account, without saving it back', async () => {
    const { controller, save, sync } = setup();
    sync.onSession('LIGHT');
    expect(controller.choice()).toBe('light');
    await settle();
    expect(save).not.toHaveBeenCalled();
  });

  it('an account that never chose (null) keeps the device choice and saves nothing', async () => {
    const { controller, save, sync } = setup('light');
    sync.onSession(null);
    expect(controller.choice()).toBe('light');
    await settle();
    expect(save).not.toHaveBeenCalled();
  });

  it('a change while signed in is saved to the account at once', async () => {
    const { controller, save, sync } = setup();
    sync.onSession('DARK');
    controller.set('system');
    await settle();
    expect(save.mock.calls).toEqual([['SYSTEM']]);
    // The account answering with the same value later changes nothing.
    sync.onSession('SYSTEM');
    await settle();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('a choice made on the login page wins over the account and is saved after sign-in', async () => {
    const { controller, save, sync } = setup();
    controller.set('light'); // signed out: nothing to save yet
    await settle();
    expect(save).not.toHaveBeenCalled();
    sync.onSession('DARK');
    expect(controller.choice()).toBe('light');
    await settle();
    expect(save.mock.calls).toEqual([['LIGHT']]);
  });

  it('after sign-out a change is not sent to the server', async () => {
    const { controller, save, sync } = setup();
    sync.onSession('DARK');
    sync.onSignedOut();
    controller.set('light');
    await settle();
    expect(save).not.toHaveBeenCalled();
  });

  it('an OS change under System is not treated as a new choice', async () => {
    const m = media(false);
    const controller = createThemeController({ storage: storage({ 'bluops-theme': 'system' }), media: m, root: root() });
    const save = vi.fn(async (_theme: string) => undefined);
    const sync = createThemeSync({ controller, save });
    sync.onSession('SYSTEM');
    m.set(true);
    await settle();
    expect(save).not.toHaveBeenCalled();
  });
});
