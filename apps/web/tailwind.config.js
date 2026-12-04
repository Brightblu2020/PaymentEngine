/** Design tokens: spacing and type from the Stitch "BrightBlu Design System" (see /design/stitch); colours from src/theme/tokens.js. */
import plugin from 'tailwindcss/plugin';
import { tailwindColors, tailwindTextColors, themeVariables } from './src/theme/tokens.js';

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ['selector', '[data-theme="dark"]'],
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      // Every colour is a CSS variable with a dark and a light value: see src/theme/tokens.js (Step 7c).
      colors: tailwindColors(),
      // Text uses the token's text shade (the same colour in dark; a darker, AA-safe shade in light).
      textColor: tailwindTextColors(),
      borderRadius: { DEFAULT: '0.25rem', lg: '0.5rem', xl: '0.75rem', full: '9999px' },
      spacing: {
        'space-xs': '0.25rem',
        'space-sm': '0.5rem',
        'space-md': '1rem',
        'space-lg': '1.5rem',
        'space-xl': '2rem',
        'space-2xl': '3rem',
        gutter: '1rem',
        'gutter-desktop': '1.5rem',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        'body-sm': ['Inter', 'sans-serif'],
        'body-md': ['Inter', 'sans-serif'],
        'body-lg': ['Inter', 'sans-serif'],
        'data-mono': ['Inter', 'sans-serif'],
        'label-ui': ['Poppins', 'sans-serif'],
        'label-caps': ['Poppins', 'sans-serif'],
        'headline-sm': ['Poppins', 'sans-serif'],
        'headline-md': ['Poppins', 'sans-serif'],
        'headline-lg': ['Poppins', 'sans-serif'],
      },
      fontSize: {
        'data-mono': ['12px', { lineHeight: '16px', fontWeight: '500' }],
        'label-caps': ['11px', { lineHeight: '16px', letterSpacing: '0.06em', fontWeight: '700' }],
        'label-ui': ['13px', { lineHeight: '18px', fontWeight: '600' }],
        'body-sm': ['13px', { lineHeight: '18px', fontWeight: '400' }],
        'body-md': ['14px', { lineHeight: '20px', fontWeight: '400' }],
        'body-lg': ['16px', { lineHeight: '24px', fontWeight: '400' }],
        'headline-sm': ['18px', { lineHeight: '24px', fontWeight: '600' }],
        'headline-md': ['22px', { lineHeight: '28px', fontWeight: '600' }],
        'headline-lg': ['32px', { lineHeight: '40px', letterSpacing: '-0.01em', fontWeight: '600' }],
      },
      keyframes: {
        rise: { '0%': { opacity: '0', transform: 'translateY(6px)' }, '100%': { opacity: '1', transform: 'translateY(0)' } },
      },
      animation: {
        rise: 'rise 450ms ease-out both',
      },
      boxShadow: {
        'glow-primary': 'var(--fx-shadow-glow-primary)',
        'glow-cyan': 'var(--fx-shadow-glow-cyan)',
        'glow-crimson': 'var(--fx-shadow-glow-crimson)',
        'bar-crimson': 'var(--fx-shadow-bar-crimson)',
        'bar-cyan': 'var(--fx-shadow-bar-cyan)',
        'bar-tertiary': 'var(--fx-shadow-bar-tertiary)',
        'bar-login': 'var(--fx-shadow-bar-login)',
        'btn-primary': 'var(--fx-shadow-btn-primary)',
        selected: 'var(--fx-shadow-selected)',
        topbar: 'var(--fx-shadow-topbar)',
        footer: 'var(--fx-shadow-footer)',
        // A wrapper that holds a transparent input is the control: the same inset line as inputs get (index.css).
        control: 'inset 0 0 0 1px var(--fx-control-border)',
        'focus-ring': 'var(--fx-shadow-focus-ring)',
        card: 'var(--fx-shadow-card)',
        overlay: 'var(--fx-shadow-overlay)',
      },
    },
  },
  plugins: [
    // The variables of both themes. Dark is also the fallback when no data-theme is set.
    plugin(({ addBase }) => {
      addBase({
        ':root, :root[data-theme="dark"]': themeVariables('dark'),
        ':root[data-theme="light"]': themeVariables('light'),
      });
    }),
  ],
};
