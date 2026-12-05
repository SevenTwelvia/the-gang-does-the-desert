import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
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
export const CHUNK = 64 * 1024;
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
    const parts: Buffer[] = [header(prefix)];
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

  // ---- Resumable uploads: the same format, written a piece at a time ----

  /**
   * Starts a file that arrives in pieces (chat videos, voice notes). The header goes on disk now;
   * the key (wrapped) and nonce prefix are for the caller to keep (the `uploads` row) until the
   * last piece is in. The partial file survives restarts.
   */
  beginPieces(): PiecesFile {
    const id = newId();
    const key = crypto.randomBytes(32);
    const noncePrefix = crypto.randomBytes(8);
    const file = this.pathFor(id);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, header(noncePrefix), { mode: 0o600 });
    return { fileId: id, wrappedKey: this.wrap(id, key), noncePrefix };
  }

  /**
   * Writes one piece at `offset` (a multiple of 64 KiB). Each 64 KiB chunk goes to its own place
   * in the file, so writing the same piece again after a dropped connection is harmless. The
   * declared size tells which chunk is the last.
   */
  writePiece(f: PiecesFile & { size: number }, offset: number, bytes: Buffer): void {
    if (offset % CHUNK !== 0) throw new Error('Pieces must start on a chunk boundary.');
    if (offset + bytes.length > f.size) throw new Error('The piece runs past the file’s size.');
    const key = this.unwrap(f.fileId, f.wrappedKey);
    const lastIndex = chunkCount(f.size) - 1;
    const fd = fs.openSync(this.pathFor(f.fileId), 'r+');
    try {
      for (let at = 0; at < bytes.length; at += CHUNK) {
        const index = (offset + at) / CHUNK;
        const plain = bytes.subarray(at, at + CHUNK);
        // Only the file's last chunk may be short.
        if (plain.length < CHUNK && index !== lastIndex) throw new Error('Short piece.');
        const c = crypto.createCipheriv('aes-256-gcm', key, nonce(f.noncePrefix, index));
        c.setAAD(chunkAad(f.fileId, index, index === lastIndex));
        const sealed = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
        fs.writeSync(fd, sealed, 0, sealed.length, HEADER + index * (CHUNK + TAG));
      }
    } finally {
      fs.closeSync(fd);
    }
  }

  /** Records a finished file, so it can be read like any other. */
  finishPieces(
    f: PiecesFile,
    args: { kind: string; mime: string; size: number; createdBy: string | null },
    now: number,
  ): void {
    this.db
      .prepare(
        `INSERT INTO files (id, kind, mime, size, wrapped_key, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(f.fileId, args.kind, args.mime, args.size, f.wrappedKey, args.createdBy, now);
  }

  /** Throws away a file that never finished (it has no record yet). */
  discardPieces(fileId: string): void {
    fs.rmSync(this.pathFor(fileId), { force: true });
  }

  /**
   * Bytes start..end (inclusive) of a stored file, decrypting only the chunks they touch.
   * Null when the file is gone.
   */
  readRange(id: string, start: number, end: number): Buffer | null {
    const row = this.row(id);
    if (!row) return null;
    const last = Math.min(end, row.size - 1);
    if (start > last) return Buffer.alloc(0);
    let fd: number;
    try {
      fd = fs.openSync(this.pathFor(id), 'r');
    } catch {
      return null;
    }
    try {
      return this.decryptRange(fd, row, start, last);
    } finally {
      fs.closeSync(fd);
    }
  }

  /** A stream of bytes start..end (inclusive), for serving videos and voice notes. */
  stream(id: string, start: number, end: number): Readable | null {
    const row = this.row(id);
    if (!row) return null;
    let fd: number;
    try {
      fd = fs.openSync(this.pathFor(id), 'r');
    } catch {
      return null;
    }
    const last = Math.min(end, row.size - 1);
    const step = 16 * CHUNK;
    const decrypt = (from: number, to: number) => this.decryptRange(fd, row, from, to);
    // Closed exactly once, however the stream ends: read to the end, failed, or destroyed
    // before the first read (a player that gave up on a range: a generator that never started
    // never runs its finally).
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      try {
        fs.closeSync(fd);
      } catch {
        /* already gone */
      }
    };
    function* pieces(): Generator<Buffer> {
      try {
        for (let at = start; at <= last; at += step) {
          yield decrypt(at, Math.min(last, at + step - 1));
        }
      } finally {
        close();
      }
    }
    const out = Readable.from(pieces(), { objectMode: false });
    out.once('close', close);
    return out;
  }

  /** Decrypts a whole file to a path (a private temporary copy for ffmpeg or Whisper). */
  decryptToFile(id: string, target: string): boolean {
    const row = this.row(id);
    if (!row) return false;
    let fd: number;
    try {
      fd = fs.openSync(this.pathFor(id), 'r');
    } catch {
      return false;
    }
    const out = fs.openSync(target, 'w', 0o600);
    try {
      const step = 16 * CHUNK;
      for (let at = 0; at < row.size; at += step) {
        const part = this.decryptRange(fd, row, at, Math.min(row.size - 1, at + step - 1));
        fs.writeSync(out, part);
      }
    } finally {
      fs.closeSync(fd);
      fs.closeSync(out);
    }
    return true;
  }

  private decryptRange(fd: number, row: FileRow, start: number, last: number): Buffer {
    const head = Buffer.alloc(HEADER);
    fs.readSync(fd, head, 0, HEADER, 0);
    if (!head.subarray(0, 4).equals(MAGIC)) throw new Error(`File ${row.id} is not readable.`);
    const chunk = head.readUInt32BE(4);
    const prefix = head.subarray(8, 16);
    const key = this.unwrap(row.id, row.wrapped_key);
    const lastIndex = Math.max(1, Math.ceil(row.size / chunk)) - 1;
    const out: Buffer[] = [];
    for (let i = Math.floor(start / chunk); i <= Math.floor(last / chunk); i++) {
      const plainLen = i === lastIndex ? row.size - i * chunk : chunk;
      const sealed = Buffer.alloc(plainLen + TAG);
      const got = fs.readSync(fd, sealed, 0, sealed.length, HEADER + i * (chunk + TAG));
      if (got !== sealed.length) throw new Error(`File ${row.id} is cut short.`);
      const d = crypto.createDecipheriv('aes-256-gcm', key, nonce(prefix, i));
      d.setAAD(chunkAad(row.id, i, i === lastIndex));
      d.setAuthTag(sealed.subarray(plainLen));
      const plain = Buffer.concat([d.update(sealed.subarray(0, plainLen)), d.final()]);
      const from = i === Math.floor(start / chunk) ? start - i * chunk : 0;
      const to = i === Math.floor(last / chunk) ? last - i * chunk + 1 : plain.length;
      out.push(plain.subarray(from, to));
    }
    return Buffer.concat(out);
  }
}

/** A file being written in pieces: what the uploads row keeps until it's finished. */
export interface PiecesFile {
  fileId: string;
  wrappedKey: Buffer;
  noncePrefix: Buffer;
}

const HEADER = 16;

function header(prefix: Buffer): Buffer {
  const h = Buffer.alloc(HEADER);
  MAGIC.copy(h, 0);
  h.writeUInt32BE(CHUNK, 4);
  prefix.copy(h, 8);
  return h;
}

function chunkCount(size: number): number {
  return Math.max(1, Math.ceil(size / CHUNK));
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

/** ISO-BMFF (MP4, MOV, 3GP, M4A) boxes a file can start with (old QuickTime starts oddly). */
const BMFF_FIRST = new Set(['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot']);

/**
 * Checks the first bytes are a video or sound container ffmpeg should open: MP4/MOV, WebM or
 * Matroska, Ogg, RIFF (AVI, WAV), MP3, AAC, FLAC or MPEG-TS. Anything else (a playlist, a DASH
 * manifest, a text file) is refused before ffmpeg ever sees it.
 */
export function sniffMedia(bytes: Buffer): boolean {
  if (bytes.length < 4) return false;
  const at = (from: number, to: number) => bytes.subarray(from, to).toString('latin1');
  if (bytes.length >= 8 && BMFF_FIRST.has(at(4, 8))) return true;
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return true;
  const four = at(0, 4);
  if (four === 'OggS' || four === 'RIFF' || four === 'fLaC') return true;
  if (at(0, 3) === 'ID3') return true;
  // MPEG audio and ADTS AAC frames start with an 11-bit sync.
  if (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0) return true;
  // MPEG-TS packets start with 0x47.
  if (bytes[0] === 0x47) return true;
  return false;
}

/** Custom emoji, stickers and house GIFs may also be GIFs, and house GIFs MP4 videos. */
export function sniffAsset(
  bytes: Buffer,
): 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' | 'video/mp4' | null {
  const image = sniffImage(bytes);
  if (image) return image;
  const start = bytes.subarray(0, 6).toString('latin1');
  if (start === 'GIF87a' || start === 'GIF89a') return 'image/gif';
  if (bytes.length > 12 && bytes.subarray(4, 8).toString('latin1') === 'ftyp') return 'video/mp4';
  return null;
}
