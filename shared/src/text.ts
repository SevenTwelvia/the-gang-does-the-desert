// Text helpers without dependencies, so the web app can use them without zod.

// Control characters and bidirectional overrides (used to spoof names) are never allowed.
// eslint-disable-next-line no-control-regex
export const FORBIDDEN_CHARS = /[\u0000-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩]/;

/** Trims, NFC-normalizes and collapses whitespace in one-line text. */
export function cleanLine(s: string): string {
  return s.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** Counts characters the way people do (emoji count once). */
export function charCount(s: string): number {
  return [...s].length;
}

export const USERNAME_PATTERN = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;

// Crockford base32: no I, L, O or U, so codes are easy to read aloud and type.
export const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Normalizes a typed code: drops spaces and dashes, uppercases, fixes look-alikes. */
export function normalizeCode(s: string): string {
  return s
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

/** Formats a normalized code in groups of four: 7HQ2-K9MD. */
export function formatCode(s: string): string {
  return (s.match(/.{1,4}/g) ?? []).join('-');
}

export const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9]{16}$/;
