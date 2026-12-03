import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Partner API keys: `bbp_<prefix>_<secret>`. The prefix (8 chars) finds the row; only the SHA-256 of the whole key
 * is stored. Keys are long random strings, so a plain SHA-256 is enough (no slow hash needed).
 */
const KEY_RE = /^bbp_([a-z0-9]{8})_([A-Za-z0-9_-]{40,})$/;

export function hashKey(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

export function newApiKey(): { key: string; prefix: string; hash: string } {
  const prefix = randomBytes(6).toString('hex').slice(0, 8);
  const key = `bbp_${prefix}_${randomBytes(32).toString('base64url')}`;
  return { key, prefix, hash: hashKey(key) };
}

export function parseKey(key: string): { prefix: string } | null {
  const m = KEY_RE.exec(key.trim());
  return m ? { prefix: m[1] } : null;
}

export function hashMatches(key: string, storedHash: string): boolean {
  const a = Buffer.from(hashKey(key.trim()), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
