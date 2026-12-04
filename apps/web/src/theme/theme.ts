/**
 * Theme choice (Step 7c): Light / Dark / System. The choice is kept in localStorage (`bluops-theme`) and, for a
 * signed-in user, on their account. `<html data-theme="light|dark">` selects the variables of src/theme/tokens.js.
 * index.html runs the same resolution inline before the first paint, so there is no flash of the wrong theme.
 */
export type ThemeChoice = 'light' | 'dark' | 'system';
export type Theme = 'light' | 'dark';

export const THEME_KEY = 'bluops-theme';
/** Until a user picks one: dark, the look the app shipped with. */
export const DEFAULT_CHOICE: ThemeChoice = 'dark';
export const THEME_CHOICES: ThemeChoice[] = ['light', 'dark', 'system'];
export const SYSTEM_LIGHT_QUERY = '(prefers-color-scheme: light)';

/** Any stored or server value ("LIGHT", "system", junk, null) -> a valid choice. */
export function parseChoice(v: unknown): ThemeChoice {
  const s = typeof v === 'string' ? v.toLowerCase() : '';
  return (THEME_CHOICES as string[]).includes(s) ? (s as ThemeChoice) : DEFAULT_CHOICE;
}

/** The theme to show for a choice; "system" follows the OS. */
export const resolveTheme = (choice: ThemeChoice, systemPrefersLight: boolean): Theme => (choice === 'system' ? (systemPrefersLight ? 'light' : 'dark') : choice);

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;
type MediaLike = { matches: boolean; addEventListener?: (type: 'change', fn: () => void) => void; removeEventListener?: (type: 'change', fn: () => void) => void };
type RootLike = { setAttribute: (name: string, value: string) => void };

export type ThemeController = {
  choice: () => ThemeChoice;
  theme: () => Theme;
  /** Saves the choice and applies it. */
  set: (choice: ThemeChoice) => void;
  /** Called with (choice, theme) after every change, including an OS change while on "system". */
  subscribe: (fn: (choice: ThemeChoice, theme: Theme) => void) => () => void;
  dispose: () => void;
};

/**
 * Reads the saved choice, applies it to `root`, and keeps "system" in step with the OS. Storage may be missing
 * or blocked (private windows): the choice then lasts for the page only.
 */
export function createThemeController(env: { storage?: StorageLike | null; media?: MediaLike | null; root?: RootLike | null }): ThemeController {
  const { storage, media, root } = env;
  const read = () => {
    try {
      return parseChoice(storage?.getItem(THEME_KEY));
    } catch {
      return DEFAULT_CHOICE;
    }
  };
  let choice = read();
  const listeners = new Set<(c: ThemeChoice, t: Theme) => void>();
  const theme = () => resolveTheme(choice, !!media?.matches);
  const apply = () => {
    root?.setAttribute('data-theme', theme());
    for (const fn of listeners) fn(choice, theme());
  };
  const onSystemChange = () => {
    if (choice === 'system') apply();
  };
  media?.addEventListener?.('change', onSystemChange);
  apply();
  return {
    choice: () => choice,
    theme,
    set: (next) => {
      choice = parseChoice(next);
      try {
        storage?.setItem(THEME_KEY, choice);
      } catch {
        // Storage blocked: keep the choice for this page.
      }
      apply();
    },
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispose: () => {
      media?.removeEventListener?.('change', onSystemChange);
      listeners.clear();
    },
  };
}
