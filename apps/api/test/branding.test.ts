/**
 * Step 7a: the app is "BLUOps Payments Engine" and the company shows as "BRIGHTBLU". Fails when "BrightBlu"
 * (mixed case) or the old app name appears in a UI string, an email template or a PDF/report template.
 * Code comments are ignored. The partner API (Tata Power) is frozen and keeps its texts, so it is skipped.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_TEMPLATES } from '../src/services/email.js';
import { DEFAULT_ACCOUNT_TEMPLATES } from '../src/services/accounts.js';

const API = join(__dirname, '..');
const WEB = join(API, '..', 'web');
const FROZEN = ['src/services/partnerCases.ts', 'src/routes/partner.ts', 'src/partner/'];
const BANNED = [/BrightBlu/, /Brightblu(?!2020)/, /Payment Engine/];

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p, ext) : ext.test(name) ? [p] : [];
  });
}

/** Text outside comments: drops //-lines, /* … *\/ blocks and JSX {/* … *\/} comments. */
function withoutComments(src: string) {
  return src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => (/^\s*\/\//.test(l) ? '' : l.replace(/(^|[^:'"`])\/\/.*$/, '$1')))
    .join('\n');
}

function offenders(root: string, dirs: string[], ext: RegExp) {
  const out: string[] = [];
  for (const d of dirs) {
    for (const f of files(join(root, d), ext)) {
      const rel = relative(root, f);
      if (FROZEN.some((x) => rel.startsWith(x))) continue;
      withoutComments(readFileSync(f, 'utf8'))
        .split('\n')
        .forEach((line, i) => {
          if (BANNED.some((re) => re.test(line))) out.push(`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`);
        });
    }
  }
  return out;
}

describe('display names (Step 7a)', () => {
  it('no "BrightBlu" or "Payment Engine" in web UI strings', () => {
    expect(offenders(WEB, ['src'], /\.(tsx?|css)$/)).toEqual([]);
    expect(readFileSync(join(WEB, 'index.html'), 'utf8')).not.toMatch(/BrightBlu|Payment Engine/);
  });

  it('no "BrightBlu" or "Payment Engine" in API texts: emails, PDFs, reports, errors', () => {
    expect(offenders(API, ['src'], /\.ts$/)).toEqual([]);
  });

  it('default email templates (booking and account) use BRIGHTBLU and the new app name', () => {
    const text = JSON.stringify({ DEFAULT_TEMPLATES, DEFAULT_ACCOUNT_TEMPLATES });
    for (const re of BANNED) expect(text).not.toMatch(re);
    expect(DEFAULT_ACCOUNT_TEMPLATES.INVITE.subject).toBe("You're invited to {app_name}");
  });
});
