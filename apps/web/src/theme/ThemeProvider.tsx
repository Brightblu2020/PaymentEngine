import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Icon, cx } from '../components/ui';
import { api } from '../lib/api';
import { createThemeSync } from './sync';
import { createThemeController, DEFAULT_CHOICE, SYSTEM_LIGHT_QUERY, type Theme, type ThemeChoice } from './theme';

type ThemeContextValue = { choice: ThemeChoice; theme: Theme; setChoice: (c: ThemeChoice) => void };
const Ctx = createContext<ThemeContextValue>({ choice: DEFAULT_CHOICE, theme: 'dark', setChoice: () => undefined });

/** One controller for the page: it owns <html data-theme> and the saved choice. */
const controller = createThemeController({
  storage: (() => {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  })(),
  media: typeof window.matchMedia === 'function' ? window.matchMedia(SYSTEM_LIGHT_QUERY) : null,
  root: document.documentElement,
});
export const themeController = controller;
/** Saves the choice on the signed-in user's account and applies the account's choice (see sync.ts). */
export const themeSync = createThemeSync({ controller, save: (theme) => api('/auth/me/preferences', { method: 'PATCH', body: JSON.stringify({ theme }) }) });

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState({ choice: controller.choice(), theme: controller.theme() });
  useEffect(() => controller.subscribe((choice, theme) => setState({ choice, theme })), []);
  const value = useMemo(() => ({ ...state, setChoice: controller.set }), [state]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useTheme = () => useContext(Ctx);

const OPTIONS: { value: ThemeChoice; label: string; icon: string }[] = [
  { value: 'light', label: 'Light', icon: 'light_mode' },
  { value: 'dark', label: 'Dark', icon: 'dark_mode' },
  { value: 'system', label: 'System', icon: 'computer' },
];

/** Light / Dark / System. `compact` shows icons only (auth pages); the full form adds the labels (user menu). */
export function ThemeSwitch({ compact = false, onChange }: { compact?: boolean; onChange?: (c: ThemeChoice) => void }) {
  const { choice, setChoice } = useTheme();
  return (
    <div role="radiogroup" aria-label="Theme" className="inline-flex items-center gap-0.5 rounded-lg bg-surface-container-high p-0.5">
      {OPTIONS.map((o) => {
        const on = choice === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={compact ? `${o.label} theme` : undefined}
            title={compact ? `${o.label} theme` : undefined}
            onClick={() => {
              setChoice(o.value);
              onChange?.(o.value);
            }}
            className={cx(
              'inline-flex items-center gap-1 rounded-md font-label-ui text-label-ui transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-bb-border-focus',
              compact ? 'p-1.5' : 'px-2.5 py-1',
              on ? 'bg-primary-container text-on-primary' : 'text-on-surface-variant hover:text-on-surface',
            )}
          >
            <Icon name={o.icon} className="text-base" />
            {!compact && o.label}
          </button>
        );
      })}
    </div>
  );
}
