import crypto from 'node:crypto';
import { CODE_ALPHABET } from '@dg/shared';

const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Random ID for rows (128 bits, URL-safe). */
export function newId(): string {
  return crypto.randomBytes(16).toString('base64url');
}

/** Random secret for cookies (256 bits). */
export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** Random string from an alphabet, without modulo bias. */
export function randomFrom(alphabet: string, length: number): string {
  const max = 256 - (256 % alphabet.length);
  let out = '';
  while (out.length < length) {
    for (const b of crypto.randomBytes(length * 2)) {
      if (b < max) out += alphabet[b % alphabet.length];
      if (out.length === length) break;
    }
  }
  return out;
}

/** Invite link token: 16 letters and digits (~95 bits). */
export function inviteToken(): string {
  return randomFrom(BASE62, 16);
}

/** Readable code in Crockford base32 (recovery codes, setup code). */
export function readableCode(length: number): string {
  return randomFrom(CODE_ALPHABET, length);
}

export function sha256(s: string): string {
  return crypto.createHash('sha256').update(s).digest('base64url');
}

export function hmac(key: Buffer, s: string): string {
  return crypto.createHmac('sha256', key).update(s).digest('base64url');
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}
