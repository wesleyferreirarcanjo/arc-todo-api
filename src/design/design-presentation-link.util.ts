import assert from 'node:assert/strict';
import { createHash, randomInt } from 'node:crypto';

/** Uniform answer for unknown, expired and revoked links, so nobody can probe which exist (#arc-1069). */
export const NOT_AVAILABLE = 'This presentation is not available.';
export const WRONG_PASSWORD = 'That password is not right.';
export const LOCKED = 'Too many attempts. Try again in 15 minutes.';

export const LOCK_ATTEMPTS = 5;
export const LOCK_MS = 15 * 60 * 1000;
export const DEFAULT_EXPIRY_DAYS = 7;
export const MAX_EXPIRY_DAYS = 30;
export const ACCESS_TTL = '2h';

/** No look-alikes (0/O, 1/I/L). */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export type LinkState = 'active' | 'expired' | 'revoked' | 'locked';

/** Four groups of four, e.g. K7QM-2RWX-9HTB-4NPD. */
export function generatePassword(): string {
  const groups = Array.from({ length: 4 }, () =>
    Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(''),
  );
  return groups.join('-');
}

/** Case, hyphens and spaces do not matter when typing the password. */
export function normalizePassword(input: string): string {
  return input.replace(/[\s-]/g, '').toUpperCase();
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** 32 random bytes as base64url are always 43 characters. */
export function looksLikeToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(token);
}

export function linkState(
  link: { revokedAt: Date | null; expiresAt: Date; lockedUntil: Date | null },
  now: Date,
): LinkState {
  if (link.revokedAt) return 'revoked';
  if (link.expiresAt.getTime() <= now.getTime()) return 'expired';
  if (link.lockedUntil && link.lockedUntil.getTime() > now.getTime()) return 'locked';
  return 'active';
}

if (require.main === module) {
  const pw = generatePassword();
  assert.match(pw, /^[A-HJKMNP-Z2-9]{4}(-[A-HJKMNP-Z2-9]{4}){3}$/);
  assert.equal(normalizePassword(' k7qm-2rwx 9htb-4npd '), 'K7QM2RWX9HTB4NPD');
  assert.equal(hashToken('x').length, 64);
  assert.ok(looksLikeToken('A'.repeat(43)) && !looksLikeToken('A'.repeat(42)) && !looksLikeToken(`${'A'.repeat(42)}/`));

  const now = new Date('2026-12-18T12:00:00Z');
  const later = new Date(now.getTime() + 1000);
  const base = { revokedAt: null, expiresAt: later, lockedUntil: null };
  assert.equal(linkState(base, now), 'active');
  assert.equal(linkState({ ...base, expiresAt: now }, now), 'expired');
  assert.equal(linkState({ ...base, lockedUntil: later }, now), 'locked');
  assert.equal(linkState({ ...base, lockedUntil: now }, now), 'active');
  assert.equal(linkState({ ...base, expiresAt: now, revokedAt: now }, now), 'revoked');
  console.log('design-presentation-link.util checks passed');
}
