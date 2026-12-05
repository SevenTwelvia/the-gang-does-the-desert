import crypto from 'node:crypto';
import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CHUNK } from '../src/files/store';
import { parseRange } from '../src/chat/files';
import { makeApp, type TestApp } from './helpers';

// The encrypted file store: whole files, pieces, ranges and tampering.

let t: TestApp;
beforeEach(async () => {
  t = await makeApp();
});
afterEach(async () => {
  await t.close();
});

describe('file store', () => {
  it('reads any range of a file, across chunks, and streams it', async () => {
    const bytes = crypto.randomBytes(3 * CHUNK + 123);
    const id = t.s.files.put(
      { kind: 'test', mime: 'application/octet-stream', bytes, createdBy: null },
      1,
    );
    for (const [a, b] of [
      [0, 0],
      [0, CHUNK - 1],
      [CHUNK - 5, CHUNK + 5],
      [10, 3 * CHUNK + 122],
      [3 * CHUNK, 3 * CHUNK + 500],
    ] as const) {
      expect(t.s.files.readRange(id, a, b)!.equals(bytes.subarray(a, b + 1))).toBe(true);
    }
    const parts: Buffer[] = [];
    for await (const p of t.s.files.stream(id, 100, 2 * CHUNK)!) parts.push(p as Buffer);
    expect(Buffer.concat(parts).equals(bytes.subarray(100, 2 * CHUNK + 1))).toBe(true);
    expect(t.s.files.readRange('missing', 0, 1)).toBeNull();
  });

  it.skipIf(!fs.existsSync('/proc/self/fd'))(
    'closes a stream’s file however it ends, even destroyed before the first read',
    async () => {
      const bytes = crypto.randomBytes(2 * CHUNK);
      const id = t.s.files.put(
        { kind: 'test', mime: 'application/octet-stream', bytes, createdBy: null },
        1,
      );
      const open = () => fs.readdirSync('/proc/self/fd').length;
      const settle = () => new Promise((r) => setTimeout(r, 10));
      await settle();
      const before = open();
      for (let i = 0; i < 20; i++) t.s.files.stream(id, 0, CHUNK)!.destroy();
      await settle();
      expect(open()).toBe(before);
      // Read to the end, and destroyed half-way.
      for await (const _ of t.s.files.stream(id, 0, 2 * CHUNK - 1)!) void _;
      const half = t.s.files.stream(id, 0, 2 * CHUNK - 1)!;
      half.once('data', () => half.destroy());
      await new Promise((r) => half.once('close', r));
      await settle();
      expect(open()).toBe(before);
    },
  );

  it('writes pieces that read back like any file, and refuses tampering', () => {
    const bytes = crypto.randomBytes(2 * CHUNK + 10);
    const f = t.s.files.beginPieces();
    const sized = { ...f, size: bytes.length };
    t.s.files.writePiece(sized, 0, bytes.subarray(0, 2 * CHUNK));
    // Writing a piece again is harmless.
    t.s.files.writePiece(sized, 0, bytes.subarray(0, 2 * CHUNK));
    t.s.files.writePiece(sized, 2 * CHUNK, bytes.subarray(2 * CHUNK));
    expect(() => t.s.files.writePiece(sized, 10, bytes.subarray(0, 5))).toThrow();
    t.s.files.finishPieces(
      f,
      { kind: 'test', mime: 'video/mp4', size: bytes.length, createdBy: null },
      1,
    );
    expect(t.s.files.read(f.fileId)!.bytes.equals(bytes)).toBe(true);

    const file = fs
      .readdirSync(`${t.config.dataDir}/files`, { recursive: true, withFileTypes: true })
      .find((e) => e.isFile() && e.name === f.fileId)!;
    const where = `${file.parentPath}/${file.name}`;
    const raw = fs.readFileSync(where);
    raw[20] = raw[20]! ^ 1;
    fs.writeFileSync(where, raw);
    expect(() => t.s.files.readRange(f.fileId, 0, 10)).toThrow();
    // The last chunk still reads: each chunk stands alone.
    expect(
      t.s.files.readRange(f.fileId, 2 * CHUNK, 2 * CHUNK + 9)!.equals(bytes.subarray(2 * CHUNK)),
    ).toBe(true);
  });

  it('reads Range headers', () => {
    expect(parseRange('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 });
    expect(parseRange('bytes=900-', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=0-5000', 1000)).toEqual({ start: 0, end: 999 });
    expect(parseRange('bytes=1000-', 1000)).toBeNull();
    expect(parseRange('bytes=5-1', 1000)).toBeNull();
    expect(parseRange('bytes=0-1,5-6', 1000)).toBeNull();
    expect(parseRange('items=0-1', 1000)).toBeNull();
  });
});
