import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DB } from '../db';
import { newId } from '../util/crypto';

/**
 * Encrypted file storage (requirements §13). Each file gets its own random key; the file is
 * encrypted with AES-256-GCM in 64 KiB chunks (so big videos can later stream and seek), and
 * the file's key is stored in the database wrapped by the files key from the master key.
 *
 * On disk: "DGF1", the chunk size (4 bytes), an 8-byte random prefix for nonces, then each
 * chunk's ciphertext and tag. A chunk's nonce is the prefix plus its index, and its additional
 * data names the file, the index and whether it's the last chunk, so chunks can't be swapped,
 * reordered or cut off without the read failing.
 */
const MAGIC = Buffer.from('DGF1');
const CHUNK = 64 * 1024;
const TAG = 16;

export interface FileRow {
  id: string;
  kind: string;
  mime: string;
  size: number;
  wrapped_key: Buffer;
  created_by: string | null;
  created_at: number;
}

export class FileStore {
  private readonly dir: string;

  constructor(
    private readonly db: DB,
    dataDir: string,
    private readonly filesKey: Buffer,
  ) {
    this.dir = path.join(dataDir, 'files');
  }

  private pathFor(id: string): string {
    // IDs are base64url; the first two characters spread files over folders.
    return path.join(this.dir, id.slice(0, 2).replace(/[^A-Za-z0-9_-]/g, '_'), id);
  }

  private wrap(id: string, key: Buffer): Buffer {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.filesKey, iv);
    c.setAAD(Buffer.from(`file-key:${id}`));
    return Buffer.concat([iv, c.update(key), c.final(), c.getAuthTag()]);
  }

  private unwrap(id: string, wrapped: Buffer): Buffer {
    const d = crypto.createDecipheriv('aes-256-gcm', this.filesKey, wrapped.subarray(0, 12));
    d.setAAD(Buffer.from(`file-key:${id}`));
    d.setAuthTag(wrapped.subarray(wrapped.length - TAG));
    return Buffer.concat([d.update(wrapped.subarray(12, wrapped.length - TAG)), d.final()]);
  }

  /** Encrypts and saves the bytes, and records the file. */
  put(args: { kind: string; mime: string; bytes: Buffer; createdBy: string | null }, now: number) {
    const id = newId();
    const key = crypto.randomBytes(32);
    const prefix = crypto.randomBytes(8);
    const header = Buffer.alloc(16);
    MAGIC.copy(header, 0);
    header.writeUInt32BE(CHUNK, 4);
    prefix.copy(header, 8);
    const parts: Buffer[] = [header];
    const count = Math.max(1, Math.ceil(args.bytes.length / CHUNK));
    for (let i = 0; i < count; i++) {
      const plain = args.bytes.subarray(i * CHUNK, (i + 1) * CHUNK);
      const c = crypto.createCipheriv('aes-256-gcm', key, nonce(prefix, i));
      c.setAAD(chunkAad(id, i, i === count - 1));
      parts.push(c.update(plain), c.final(), c.getAuthTag());
    }
    const file = this.pathFor(id);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, Buffer.concat(parts), { mode: 0o600 });
    fs.renameSync(tmp, file);
    this.db
      .prepare(
        `INSERT INTO files (id, kind, mime, size, wrapped_key, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, args.kind, args.mime, args.bytes.length, this.wrap(id, key), args.createdBy, now);
    return id;
  }

  row(id: string): FileRow | undefined {
    return this.db.prepare('SELECT * FROM files WHERE id = ?').get(id) as FileRow | undefined;
  }

  /** Reads and decrypts a whole file. Throws if it was tampered with. */
  read(id: string): { row: FileRow; bytes: Buffer } | null {
    const row = this.row(id);
    if (!row) return null;
    let data: Buffer;
    try {
      data = fs.readFileSync(this.pathFor(id));
    } catch {
      return null;
    }
    if (!data.subarray(0, 4).equals(MAGIC)) throw new Error(`File ${id} is not readable.`);
    const chunk = data.readUInt32BE(4);
    const prefix = data.subarray(8, 16);
    const key = this.unwrap(id, row.wrapped_key);
    const out: Buffer[] = [];
    const body = data.subarray(16);
    const stride = chunk + TAG;
    const count = Math.max(1, Math.ceil(body.length / stride));
    for (let i = 0; i < count; i++) {
      const part = body.subarray(i * stride, (i + 1) * stride);
      const d = crypto.createDecipheriv('aes-256-gcm', key, nonce(prefix, i));
      d.setAAD(chunkAad(id, i, i === count - 1));
      d.setAuthTag(part.subarray(part.length - TAG));
      out.push(d.update(part.subarray(0, part.length - TAG)), d.final());
    }
    return { row, bytes: Buffer.concat(out) };
  }

  /** Removes the file and its record. */
  remove(id: string): void {
    this.db.prepare('DELETE FROM files WHERE id = ?').run(id);
    fs.rmSync(this.pathFor(id), { force: true });
  }
}

function nonce(prefix: Buffer, index: number): Buffer {
  const n = Buffer.alloc(12);
  prefix.copy(n, 0);
  n.writeUInt32BE(index, 8);
  return n;
}

function chunkAad(id: string, index: number, last: boolean): Buffer {
  return Buffer.from(`${id}:${index}:${last ? 1 : 0}`);
}

/** Checks the first bytes really are a JPEG, PNG or WebP image. */
export function sniffImage(bytes: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return 'image/jpeg';
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    return 'image/png';
  if (
    bytes.length > 12 &&
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  )
    return 'image/webp';
  return null;
}
