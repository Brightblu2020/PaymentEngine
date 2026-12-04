/**
 * Step 7c: colours live in src/theme/tokens.js only. This fails on a colour written anywhere else in the web app:
 * hex, rgb()/hsl(), Tailwind's fixed palette (bg-gray-900, text-white, border-slate-700 ...), arbitrary colour
 * classes (text-[#fff], shadow-[..rgba..]) and a fixed color-scheme. Use a token class (bg-surface-container,
 * text-on-surface, shadow-card ...) or add a token with a dark AND a light value.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const WEB = fileURLToPath(new URL('..', import.meta.url));
/** The token source is the only file that may contain colour values. */
const ALLOW = new Set(['src/theme/tokens.js']);

const PALETTE = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
const UTIL = 'text|bg|border|ring|ring-offset|from|via|to|fill|stroke|divide|outline|decoration|accent|caret|placeholder|shadow';
const RULES: [string, RegExp][] = [
  ['hex colour', /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/],
  ['rgb()/hsl() colour', /(?<![a-zA-Z])(?:rgba?|hsla?)\(/],
  ['Tailwind fixed palette class', new RegExp(`(?<![\\w-])(?:${UTIL})-(?:${PALETTE})-\\d{2,3}\\b`)],
  ['white/black class', new RegExp(`(?<![\\w-])(?:${UTIL})-(?:white|black)\\b`)],
  // `prefers-color-scheme` (the OS query) is fine; setting a fixed scheme is not.
  ['fixed color-scheme', /(?<!prefers-)color-scheme:\s*(?:dark|light)\b|\[color-scheme:/],
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'node_modules' ? [] : files(p);
    return /\.(tsx?|jsx?|css|html)$/.test(name) ? [p] : [];
  });
}

/** Lines that are only a comment do not count (they may name a colour to explain a token). */
const isComment = (line: string) => /^\s*(\/\/|\/\*|\*|<!--)/.test(line);

describe('no hardcoded colours in the web app', () => {
  it('colours are written only in src/theme/tokens.js', () => {
    const found: string[] = [];
    const sources = [...files(join(WEB, 'src')), join(WEB, 'index.html'), join(WEB, 'tailwind.config.js')];
    for (const file of sources) {
      const rel = relative(WEB, file);
      if (ALLOW.has(rel)) continue;
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (isComment(line)) return;
          for (const [what, re] of RULES) if (re.test(line)) found.push(`${rel}:${i + 1}  ${what}: ${line.trim().slice(0, 110)}`);
        });
    }
    expect(found, `Use a theme token instead (src/theme/tokens.js):\n${found.join('\n')}`).toEqual([]);
  });

  it('the check itself catches each kind of hardcoded colour', () => {
    const hit = (line: string) => RULES.some(([, re]) => re.test(line));
    for (const bad of ['className="bg-gray-900"', 'text-white', 'border-slate-700', "color: '#1b2a6c'", 'text-[#0e1220]', 'shadow-[0_0_8px_rgba(0,0,0,0.4)]', 'hover:bg-black/40', '[color-scheme:dark]', 'color-scheme: dark;', 'fill="rgb(0 0 0)"']) expect(hit(bad), bad).toBe(true);
    for (const ok of ['bg-surface-container text-on-surface', 'shadow-card', 'text-on-primary', 'bg-bb-status-faulted/15', 'href="#section"', 'grid-cols-2 gap-space-md', 'border-bb-status-available', "matchMedia('(prefers-color-scheme: light)')", 'color-scheme: var(--fx-color-scheme);']) expect(hit(ok), ok).toBe(false);
  });
});
