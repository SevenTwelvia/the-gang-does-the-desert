import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CODE_ALPHABET, normalizeCode } from '@dg/shared';

/**
 * The master key protects everything at rest: the database is encrypted with a key derived
 * from it, and every stored file's own key is wrapped with another derived key.
 *
 * It lives in KEYS_DIR, which is kept off the data dataset so the app can unlock itself
 * after a reboot while stolen drives or leaked snapshots of the data stay unreadable. The
 * owner and one trusted friend keep a printed copy (the recovery sheet).
 */

const KEY_FILE = 'master.key';
const PREFIX = 'dgk1';
const KEY_BYTES = 32;

export interface DerivedKeys {
  /** SQLCipher raw key for the database. */
  db: Buffer;
  /** Wraps each file's own AES-256-GCM key. */
  files: Buffer;
  /** HMAC key for invite tokens, recovery codes and other secrets we only store fingerprints of. */
  tokens: Buffer;
}

export class KeyError extends Error {}

export function masterKeyPath(keysDir: string): string {
  return path.join(keysDir, KEY_FILE);
}

export function generateMasterKey(): Buffer {
  return crypto.randomBytes(KEY_BYTES);
}

function fingerprint(key: Buffer): string {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 8);
}

export function readMasterKey(keysDir: string): Buffer | null {
  const file = masterKeyPath(keysDir);
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new KeyError(`Can't read the master key at ${file}: ${(err as Error).message}`);
  }
  const line = text.split(/\r?\n/).find((l) => l.startsWith(`${PREFIX}.`));
  const [, b64, check] = line?.split('.') ?? [];
  const key = b64 ? Buffer.from(b64, 'base64url') : Buffer.alloc(0);
  if (key.length !== KEY_BYTES || check !== fingerprint(key)) {
    throw new KeyError(
      `The master key file at ${file} is damaged. Restore it from the recovery sheet.`,
    );
  }
  return key;
}

export function writeMasterKey(keysDir: string, key: Buffer, { overwrite = false } = {}): void {
  if (key.length !== KEY_BYTES) throw new KeyError('A master key is 32 bytes.');
  fs.mkdirSync(keysDir, { recursive: true, mode: 0o700 });
  const file = masterKeyPath(keysDir);
  if (!overwrite && fs.existsSync(file))
    throw new KeyError(`A master key already exists at ${file}.`);
  const body =
    '# Desert Gang master key. Keep it secret; it unlocks all of the app data.\n' +
    '# Back it up with the printed recovery sheet, never next to the data.\n' +
    `${PREFIX}.${key.toString('base64url')}.${fingerprint(key)}\n`;
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, body, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function deriveKeys(master: Buffer): DerivedKeys {
  const derive = (info: string) =>
    Buffer.from(crypto.hkdfSync('sha256', master, 'desert-gang', info, 32));
  return {
    db: derive('dg/db/v1'),
    files: derive('dg/files/v1'),
    tokens: derive('dg/tokens/v1'),
  };
}

// ---- Recovery sheet: the key as 14 groups of 4 easy-to-type characters ----

function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += CODE_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += CODE_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(s: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of s) {
    const v = CODE_ALPHABET.indexOf(ch);
    if (v < 0) throw new KeyError(`"${ch}" isn't used in recovery sheets.`);
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function sheetChecksum(key: Buffer): string {
  return base32Encode(crypto.createHash('sha256').update(key).digest()).slice(0, 4);
}

export function toRecoverySheet(key: Buffer): { groups: string[]; checksum: string } {
  const checksum = sheetChecksum(key);
  const text = base32Encode(key) + checksum;
  return { groups: text.match(/.{1,4}/g) ?? [], checksum };
}

export function fromRecoverySheet(typed: string): Buffer {
  const text = normalizeCode(typed);
  if (text.length !== 56) {
    throw new KeyError(
      `A recovery sheet has 56 characters; got ${text.length}. Check for missed groups.`,
    );
  }
  const key = base32Decode(text.slice(0, 52)).subarray(0, KEY_BYTES);
  if (sheetChecksum(key) !== text.slice(52)) {
    throw new KeyError("That doesn't match a recovery sheet. Check each group for typos.");
  }
  return key;
}
