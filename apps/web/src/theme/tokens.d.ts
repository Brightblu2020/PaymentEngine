/** Types for tokens.js (plain JS so tailwind.config.js can import it). */
export type ThemeName = 'dark' | 'light';
export declare const COLORS: Record<string, { dark: string; light: string; lightText?: string }>;
export declare const EFFECTS: Record<string, { dark: string; light: string }>;
export declare const THEMES: readonly ThemeName[];
export declare function triplet(hex: string): string;
export declare function themeVariables(theme: ThemeName): Record<string, string>;
export declare function tailwindColors(): Record<string, string>;
export declare function tailwindTextColors(): Record<string, string>;
