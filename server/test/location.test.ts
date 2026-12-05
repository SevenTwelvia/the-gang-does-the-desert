import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { locationPatches, originalStream } from '../src/media/location';
import { findTool } from '../src/media/tools';
import {
  DJI_XMP,
  KEPT,
  LAT,
  LON,
  PLACES,
  blanked,
  box,
  exifTiff,
  IIM_DATASETS,
  gifWithXmp,
  iimDatasets,
  imagemagickPng,
  itunesLocation,
  jpegWithIptc,
  jpegWithXmp,
  mp4WithPlaces,
  multiPicture,
  pngChunk,
  pngChunks,
  sampleTrack,
  sparseFile,
} from './locationKit';

// Where a photo or video was taken, blanked in downloads of originals
// (server/src/media/location.ts), on files laid out as real tools write them: DJI's XMP, a
// multi-picture JPEG, ImageMagick's PNG, a GIF's XMP, MP4s edited by exiftool or Adobe tools
// (XMP in a uuid box, iTunes-style ©xyz), subtitle tracks and Matroska tags. Each must still
// open afterwards, keep its length and everything that doesn't say where. Crafted XMP must
// finish quickly (it runs on the main thread).

const EXIF_JPEG = fs.readFileSync(path.resolve(import.meta.dirname, 'fixtures', 'media-exif.jpg'));
const HAVE_VIPS = !!findTool('vipsheader');
const HAVE_FFMPEG = !!findTool('ffmpeg') && !!findTool('ffprobe');

let work: string;
beforeAll(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-location-'));
});
afterAll(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

const save = (bytes: Buffer, ext: string) => {
  const f = path.join(work, `${crypto.randomUUID()}.${ext}`);
  fs.writeFileSync(f, bytes);
  return f;
};
const vipsFields = (bytes: Buffer, ext: string) =>
  execFileSync('vipsheader', ['-a', save(bytes, ext)]).toString();
const ffmpeg = (...args: string[]) =>
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { cwd: work });

/** Blanks a file, checking its length stays and nothing that says where is left. */
function noPlaces(file: Buffer, places = PLACES): Buffer {
  const { bytes } = blanked(file);
  expect(bytes.length).toBe(file.length);
  for (const p of places) expect(bytes.includes(p), p).toBe(false);
  return bytes;
}

/** A WebP with this XMP (the blanking only reads the container's chunks). */
function webpWithXmp(xmp: Buffer): Buffer {
  const head = Buffer.alloc(20);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(12 + xmp.length + (xmp.length % 2), 4);
  head.write('WEBPXMP ', 8, 'latin1');
  head.writeUInt32LE(xmp.length, 16);
  return Buffer.concat([head, xmp, Buffer.alloc(xmp.length % 2)]);
}

/** Blanks a file, timing it and counting the bytes read. */
const timed = (file: Buffer) => {
  let read = 0;
  const started = performance.now();
  const patches = locationPatches((a, b) => {
    read += Math.min(b + 1, file.length) - a;
    return file.subarray(a, b + 1);
  }, file.length);
  return { ms: performance.now() - started, patches, read };
};

describe('crafted XMP', () => {
  it('is blanked in linear time, and a huge block whole', () => {
    // Location elements that never close, over and over.
    const open = (n: number) => Buffer.from('<exif:GPSA>'.repeat(Math.floor(n / 11)), 'latin1');
    const huge = timed(webpWithXmp(open(16 * 1024 * 1024)));
    expect(huge.ms).toBeLessThan(1000);
    expect(huge.patches).toEqual([{ at: 20, length: open(16 * 1024 * 1024).length, fill: 0x20 }]);
    // Just under the size that's looked into, in shapes that would make a naive scan go back over
    // the text again and again.
    const MB = 1000 * 1000;
    for (const xmp of [
      open(MB),
      Buffer.from(`<exif:GPSLatitude a="${'x'.repeat(MB)}`, 'latin1'),
      Buffer.from('<'.repeat(MB), 'latin1'),
      Buffer.from(`<a${'b'.repeat(MB)}`, 'latin1'),
      Buffer.from(`<a:b ${'c'.repeat(MB)}`, 'latin1'),
      Buffer.from(`<a:b ${'c='.repeat(MB / 2)}`, 'latin1'),
      Buffer.from('<exif:GPSA>x'.repeat(MB / 12), 'latin1'),
      Buffer.from('<!--'.repeat(MB / 4), 'latin1'),
    ]) {
      expect(timed(webpWithXmp(xmp)).ms).toBeLessThan(1000);
    }
    // A JPEG with many XMP segments of 64 KB.
    let jpeg: Buffer = EXIF_JPEG;
    for (let i = 0; i < 200; i++) jpeg = jpegWithXmp(jpeg, open(65000));
    expect(timed(jpeg).ms).toBeLessThan(1000);
  });

  it('with too many pieces to blank one by one is blanked whole', () => {
    const xmp = Buffer.from(`<exif:GPSLatitude>${'1<b/>'.repeat(5000)}</exif:GPSLatitude>`);
    const { bytes, patches } = blanked(webpWithXmp(xmp));
    expect(patches).toBe(1);
    expect(bytes.subarray(20, 20 + xmp.length).equals(Buffer.alloc(xmp.length, 0x20))).toBe(true);
  });
});

/** An MP4's start: ftyp, then an mdat holding `samples`; answers it and where the samples are. */
function movieStart(samples: Buffer): { head: Buffer; samplesAt: number } {
  const ftyp = box('ftyp', Buffer.from('isom\0\0\x02\0isom', 'latin1'));
  return { head: Buffer.concat([ftyp, box('mdat', samples)]), samplesAt: ftyp.length + 8 };
}

/** An EBML element (its size always 8 bytes long; -1: unknown). */
function ebml(id: number, data: Buffer | number): Buffer {
  const idBytes = Buffer.from(id.toString(16).padStart(2, '0'), 'hex');
  const size = Buffer.alloc(8);
  const n = typeof data === 'number' ? data : data.length;
  if (n < 0) size.fill(0xff);
  else size.writeBigUInt64BE(BigInt(n));
  size[0] = 0x01;
  return Buffer.concat([idBytes, size, typeof data === 'number' ? Buffer.alloc(0) : data]);
}

describe('crafted files stay within one budget', () => {
  it('a sample table claiming millions of samples, in hundreds of tracks, costs little', () => {
    const { head, samplesAt } = movieStart(Buffer.alloc(1000, 1));
    for (const [handler, format, chunk] of [
      ['text', 'tx3g', samplesAt],
      ['text', 'tx3g', 0x7fffff00],
      ['meta', 'gpmd', samplesAt],
    ] as const) {
      const trak = sampleTrack({
        handler,
        format,
        size: 3,
        count: 2_000_000,
        perChunk: 2_000_000,
        chunks: [chunk],
      });
      const traks = (n: number) => Array<Buffer>(n).fill(trak);
      // In moov, and nested in its udta boxes.
      const file = Buffer.concat([head, box('moov', ...traks(250), box('udta', ...traks(250)))]);
      expect(timed(file).ms, `${format} at ${chunk}`).toBeLessThan(1000);
    }
  });

  it('a long subtitle track is blanked whole, and so is the location next to it', () => {
    // 150,000 subtitles of 5 characters (2-byte length, then the text): more patches than a
    // function's arguments can hold.
    const N = 150_000;
    const cue = Buffer.from('\0\x0534.12', 'latin1');
    const { head, samplesAt } = movieStart(Buffer.concat(Array<Buffer>(N).fill(cue)));
    const track = sampleTrack({ size: 7, count: N, perChunk: N, chunks: [samplesAt] });
    const file = Buffer.concat([head, box('moov', track, itunesLocation())]);
    const { bytes, patches } = blanked(file);
    expect(patches).toBeGreaterThanOrEqual(N);
    expect(bytes.includes(`+${LAT}${LON}/`)).toBe(false);
    expect(bytes.includes('34.12')).toBe(false);
    // The lengths stay.
    expect(bytes.subarray(samplesAt, samplesAt + 14).toString('latin1')).toBe(
      '\0\x05     \0\x05     ',
    );
  });

  it('makes a bounded number of patches, however many tracks point at the same samples', () => {
    const { head, samplesAt } = movieStart(Buffer.alloc(300_000, 1));
    const track = sampleTrack({ size: 3, count: 100_000, perChunk: 100_000, chunks: [samplesAt] });
    const udta = box('udta', track);
    const file = Buffer.concat([head, ...Array<Buffer>(50).fill(udta)]);
    const { ms, patches } = timed(file);
    expect(ms).toBeLessThan(1000);
    expect(patches.length).toBeLessThanOrEqual(500_000);
    // The same samples blanked again and again are one patch each.
    expect(new Set(patches.map((p) => p.at)).size).toBe(patches.length);
  });

  it("makes patches that don't overlap, so a download writes each byte once", () => {
    // Telemetry chunks of 100 KB starting every 2 bytes (zeroed), with a 3-byte subtitle between
    // each two (its length, then a space): a later patch wins where they overlap.
    const { head, samplesAt } = movieStart(Buffer.alloc(300_000, 1));
    const starts = (from: number) => Array.from({ length: 2000 }, (_, k) => from + 2 * k);
    const zeroed = sampleTrack({
      handler: 'meta',
      format: 'gpmd',
      size: 100_000,
      count: 2000,
      perChunk: 1,
      chunks: starts(samplesAt),
    });
    const text = sampleTrack({ size: 3, count: 2000, perChunk: 1, chunks: starts(samplesAt + 1) });
    const file = Buffer.concat([head, box('moov', zeroed, text)]);
    const { bytes } = blanked(file);
    const { patches } = timed(file);
    for (let i = 1; i < patches.length; i++) {
      expect(patches[i]!.at).toBeGreaterThanOrEqual(patches[i - 1]!.at + patches[i - 1]!.length);
    }
    expect(patches.length).toBeLessThan(5000);
    // Each subtitle's space is overwritten by the next one's length (0, then 1), and that 1 by
    // the next telemetry chunk's zeros: only the last subtitle's 1 and space are left.
    const expected = Buffer.alloc(2 * 1999 + 100_000);
    expected[2 * 1999 + 2] = 1;
    expected[2 * 1999 + 3] = 0x20;
    expect(bytes.subarray(samplesAt, samplesAt + expected.length).equals(expected)).toBe(true);
    expect(bytes[samplesAt + expected.length]).toBe(1);
  });

  it('looks at each picture of a multi-picture JPEG once', () => {
    const open = Buffer.from('<a b="c">'.repeat(7000), 'latin1');
    // A picture with 100 XMP segments of 63 KB.
    const segment = jpegWithXmp(Buffer.from([0xff, 0xd8]), open).subarray(2);
    const second = Buffer.concat([
      EXIF_JPEG.subarray(0, 2),
      ...Array<Buffer>(100).fill(segment),
      EXIF_JPEG.subarray(2),
    ]);
    // Sixteen entries of the index, all at the second picture.
    const file = multiPicture(EXIF_JPEG, second, 16);
    const { ms, read } = timed(file);
    expect(read).toBeLessThan(1.5 * file.length);
    expect(ms).toBeLessThan(1000);
    // Its GPS is still blanked.
    const bytes = noPlaces(file, []);
    if (HAVE_VIPS) {
      expect(vipsFields(bytes.subarray(file.length - second.length), 'jpg')).not.toMatch(/GPS/);
    }
  });

  it('reads little of a long fragmented MP4 or Matroska recording', () => {
    const MB = 1024 * 1024;
    // A 2 GB fragmented MP4: its moov (with a location), then a fragment every megabyte.
    const moov = box('moov', itunesLocation());
    const ftyp = box('ftyp', Buffer.from('isom\0\0\x02\0isom', 'latin1'));
    const fragments: Array<[number, Buffer]> = [];
    const size = 2048 * MB;
    for (let at = ftyp.length + moov.length; at + MB <= size; at += MB) {
      const mdat = Buffer.alloc(8);
      mdat.writeUInt32BE(MB - 100);
      mdat.write('mdat', 4, 'latin1');
      fragments.push([at, box('moof', Buffer.alloc(92))], [at + 100, mdat]);
    }
    const mp4 = sparseFile(size, [[0, ftyp], [ftyp.length, moov], ...fragments]);
    const found = locationPatches(mp4.read, mp4.size);
    expect(found.length).toBeGreaterThan(0);
    expect(mp4.counted.bytes).toBeLessThan(MB);

    // A 4 GB Matroska recording: clusters of a megabyte, then its tags (a location), found
    // through the index (SeekHead) at its start, or without one by walking the clusters.
    const tags = ebml(
      0x1254c367,
      ebml(
        0x7373,
        ebml(
          0x67c8,
          Buffer.concat([ebml(0x45a3, Buffer.from('LOCATION')), ebml(0x4487, Buffer.from(LAT))]),
        ),
      ),
    );
    const mkv = (indexed: boolean) => {
      const total = 4096 * MB;
      const header = ebml(0x1a45dfa3, ebml(0x4282, Buffer.from('matroska')));
      const segmentAt = header.length + 12;
      const clustersFrom = segmentAt + 100;
      const clusters = Math.floor((total - clustersFrom - tags.length) / MB);
      const tagsAt = clustersFrom + clusters * MB;
      const position = Buffer.alloc(8);
      position.writeBigUInt64BE(BigInt(tagsAt - segmentAt));
      const seek = ebml(
        0x4dbb,
        Buffer.concat([ebml(0x53ab, Buffer.from('1254c367', 'hex')), ebml(0x53ac, position)]),
      );
      const index = ebml(0x114d9b74, seek);
      // What's left before the clusters: a Void element.
      const used = indexed ? index.length : 0;
      const pieces: Array<[number, Buffer]> = [
        [0, header],
        [header.length, ebml(0x18538067, tagsAt + tags.length - segmentAt)],
        [segmentAt, indexed ? index : Buffer.alloc(0)],
        [segmentAt + used, ebml(0xec, clustersFrom - segmentAt - used - 9)],
        [tagsAt, tags],
      ];
      for (let k = 0; k < clusters; k++)
        pieces.push([clustersFrom + k * MB, ebml(0x1f43b675, MB - 12)]);
      return sparseFile(tagsAt + tags.length, pieces);
    };
    const withIndex = mkv(true);
    expect(locationPatches(withIndex.read, withIndex.size).length).toBe(1);
    expect(withIndex.counted.bytes).toBeLessThan(MB);
    const without = mkv(false);
    locationPatches(without.read, without.size);
    expect(without.counted.bytes).toBeLessThanOrEqual(128 * MB);
  });
});

/** The bytes at..at+n of a file made by `sparseFile` once these (sorted) patches are written. */
function patchedRange(
  file: { read: (a: number, b: number) => Buffer },
  patches: ReturnType<typeof locationPatches>,
  at: number,
  n: number,
): Buffer {
  const out = Buffer.from(file.read(at, at + n - 1));
  for (const p of patches) {
    if (p.at + p.length <= at || p.at >= at + n) continue;
    for (let q = Math.max(p.at, at); q < Math.min(p.at + p.length, at + n); q++) {
      out[q - at] = 'bytes' in p ? p.bytes[q - p.at]! : p.fill;
    }
  }
  return out;
}

describe('long recordings keep within the budget and lose their location', () => {
  it('blanks a cue on every frame of a long video without reading the cues', () => {
    // Drone-style subtitles (a GPS position on every frame), each in its own chunk between
    // 80 KB video frames: 4,000 cues, or 2 minutes 40 seconds at 25 frames a second.
    const N = 4000;
    const GAP = 80 * 1024;
    const text = Buffer.from(`GPS (${LON}, ${LAT}, 19)`, 'latin1');
    const cue = Buffer.concat([Buffer.from([0, text.length]), text]);
    const ftyp = box('ftyp', Buffer.from('isom\0\0\x02\0isom', 'latin1'));
    const first = ftyp.length + 8;
    const cues = Array.from({ length: N }, (_, k) => first + k * GAP);
    const mdatSize = 8 + N * GAP;
    const mdat = Buffer.alloc(8);
    mdat.writeUInt32BE(mdatSize);
    mdat.write('mdat', 4, 'latin1');
    const track = sampleTrack({ size: cue.length, count: N, perChunk: 1, chunks: cues });
    const moov = box('moov', track);
    const file = sparseFile(ftyp.length + mdatSize + moov.length, [
      [0, ftyp],
      [ftyp.length, mdat],
      ...cues.map((at): [number, Buffer] => [at, cue]),
      [ftyp.length + mdatSize, moov],
    ]);
    const patches = locationPatches(file.read, file.size);
    // A blank cue: its length is the whole sample's, and every character a space.
    const blank = Buffer.concat([
      Buffer.from([0, cue.length - 2]),
      Buffer.alloc(cue.length - 2, 0x20),
    ]);
    const left = cues.filter((at) => !patchedRange(file, patches, at, cue.length).equals(blank));
    expect(left.length).toBe(0);
    // Only the headers and the movie's metadata were read.
    expect(file.counted.bytes).toBeLessThan(1024 * 1024);
  });

  it('blanks Matroska tags found before the budget runs out on the clusters after them', () => {
    // A 4 GB recording without an index: its tags, then clusters of a megabyte.
    const MB = 1024 * 1024;
    const tags = ebml(
      0x1254c367,
      ebml(
        0x7373,
        ebml(
          0x67c8,
          Buffer.concat([ebml(0x45a3, Buffer.from('LOCATION')), ebml(0x4487, Buffer.from(LAT))]),
        ),
      ),
    );
    const header = ebml(0x1a45dfa3, ebml(0x4282, Buffer.from('matroska')));
    const segmentAt = header.length + 12;
    const clusters = 4096;
    const clustersFrom = segmentAt + tags.length;
    const size = clustersFrom + clusters * MB;
    const pieces: Array<[number, Buffer]> = [
      [0, header],
      [header.length, ebml(0x18538067, size - segmentAt)],
      [segmentAt, tags],
    ];
    for (let k = 0; k < clusters; k++)
      pieces.push([clustersFrom + k * MB, ebml(0x1f43b675, MB - 12)]);
    const mkv = sparseFile(size, pieces);
    const patches = locationPatches(mkv.read, mkv.size);
    const value = segmentAt + tags.indexOf(Buffer.from(LAT));
    expect(patchedRange(mkv, patches, value, LAT.length).toString('latin1')).toBe(
      ' '.repeat(LAT.length),
    );
    // The budget did run out on the clusters.
    expect(mkv.counted.bytes).toBeGreaterThan(100 * MB);
  });

  it('blanks an MP4’s location found before the budget runs out on the boxes after it', () => {
    // A faststart MP4 (moov first, with a location), then 2,100 top-level boxes of 100 KB.
    const ftyp = box('ftyp', Buffer.from('isom\0\0\x02\0isom', 'latin1'));
    const moov = box('moov', itunesLocation());
    const pieces: Array<[number, Buffer]> = [
      [0, ftyp],
      [ftyp.length, moov],
    ];
    let at = ftyp.length + moov.length;
    for (let k = 0; k < 2100; k++, at += 100 * 1024) {
      const free = Buffer.alloc(8);
      free.writeUInt32BE(100 * 1024);
      free.write('free', 4, 'latin1');
      pieces.push([at, free]);
    }
    const mp4 = sparseFile(at, pieces);
    const patches = locationPatches(mp4.read, mp4.size);
    const value = Buffer.from(`+${LAT}${LON}/`, 'latin1');
    const valueAt = ftyp.length + moov.indexOf(value);
    expect(patchedRange(mp4, patches, valueAt, value.length).includes(LAT)).toBe(false);
    expect(mp4.counted.bytes).toBeGreaterThan(100 * 1024 * 1024);
  });

  it('hashes a PNG’s hidden chunk without reading or hashing its zeros, and skips a cut one', () => {
    const sig = Buffer.from('89504e470d0a1a0a', 'hex');
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(1, 0);
    ihdr.writeUInt32BE(1, 4);
    ihdr.set([8, 0, 0, 0, 0], 8);
    const start = Buffer.concat([sig, pngChunk('IHDR', ihdr)]);
    // A text chunk claiming 4 GB in a 73-byte file: nothing to change, and no time spent.
    const cut = Buffer.alloc(8);
    cut.writeUInt32BE(0xffffffff);
    cut.write('tEXt', 4, 'latin1');
    const tiny = Buffer.concat([
      start,
      cut,
      Buffer.from('Comment\0hi', 'latin1'),
      pngChunk('IEND', Buffer.alloc(0)),
    ]);
    const t = timed(tiny);
    expect(t.patches).toEqual([]);
    expect(t.ms).toBeLessThan(200);
    // Real chunks over 16 MB (a 64 MB one, then one of 2 GB): made private, zeroed, CRC right.
    for (const len of [64 * 1024 * 1024, 0x7ffffff0]) {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(len);
      head.write('tEXt', 4, 'latin1');
      const kw = Buffer.from(`GPSLatitude\0${LAT}`, 'latin1');
      const at = start.length;
      const png = sparseFile(at + 12 + len + 12, [
        [0, start],
        [at, head],
        [at + 8, kw],
        [at + 8 + len, Buffer.from([1, 2, 3, 4])],
        [at + 12 + len, pngChunk('IEND', Buffer.alloc(0))],
      ]);
      const started = performance.now();
      const patches = locationPatches(png.read, png.size);
      expect(performance.now() - started).toBeLessThan(200);
      expect(png.counted.bytes).toBeLessThan(2 * 1024 * 1024);
      expect(patchedRange(png, patches, at + 4, 4).toString('latin1')).toBe('blNk');
      expect(patchedRange(png, patches, at + 8, kw.length).equals(Buffer.alloc(kw.length))).toBe(
        true,
      );
      if (len < 0x10000000) {
        const expected = zlib.crc32(Buffer.concat([Buffer.from('blNk'), Buffer.alloc(len)]));
        expect(patchedRange(png, patches, at + 8 + len, 4).readUInt32BE()).toBe(expected);
      }
    }
  });
});

/** IPTC-IIM datasets that name a place (record 2). */
const PLACE_DATASETS = new Set([26, 27, 90, 92, 95, 100, 101]);

describe('a read that fails while the scan runs', () => {
  // A store whose reads fail `failing` times (by returning null, as when the file can't be
  // opened, or by throwing, as a decryption error does), then work.
  const store = (file: Buffer, how: 'null' | 'throw') => {
    const st = {
      failing: 1,
      row: () => ({ size: file.length }),
      readRange: (_id: string, a: number, b: number) => {
        if (st.failing > 0) {
          st.failing--;
          if (how === 'null') return null;
          throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' });
        }
        return file.subarray(a, b + 1);
      },
      stream: (_id: string, a: number, b: number) => Readable.from([file.subarray(a, b + 1)]),
    };
    return st;
  };
  const download = async (files: ReturnType<typeof store>, id: string, size: number) => {
    const parts: Buffer[] = [];
    const s = { files } as unknown as Parameters<typeof originalStream>[0];
    for await (const c of originalStream(s, id, 0, size - 1)!) parts.push(c as Buffer);
    return Buffer.concat(parts);
  };

  for (const how of ['null', 'throw'] as const) {
    it(`fails that download and isn't remembered (the read ${how === 'null' ? 'gives nothing' : 'throws'})`, async () => {
      const file = jpegWithXmp(EXIF_JPEG, DJI_XMP);
      const files = store(file, how);
      const id = `read-fails-${how}`;
      await expect(download(files, id, file.length)).rejects.toThrow('could not be read');
      // The next download scans again, and goes out blanked.
      const second = await download(files, id, file.length);
      expect(second.length).toBe(file.length);
      for (const p of PLACES) expect(second.includes(p), p).toBe(false);
      expect(second.equals(blanked(file).bytes)).toBe(true);
    });
  }
});

describe('photos', () => {
  it('blanks the place names in a JPEG’s IPTC (Photoshop’s APP13), in every picture', () => {
    const picture = jpegWithIptc(EXIF_JPEG);
    const file = multiPicture(picture, picture);
    for (const p of PLACES) expect(file.includes(p), p).toBe(true);
    const bytes = noPlaces(file, [...PLACES, 'California', 'United States', 'USA']);
    const second = file.length - picture.length;
    for (const pic of [bytes.subarray(0, second), bytes.subarray(second)]) {
      // Each place keeps its length, as spaces; the caption, title and the rest stay.
      expect(iimDatasets(pic)).toEqual(
        IIM_DATASETS.map(([r, d, v]) => [
          r,
          d,
          r === 2 && PLACE_DATASETS.has(d) ? ' '.repeat(v.length) : v,
        ]),
      );
      // So does what doesn't say where in the XMP kept in Photoshop's resources.
      for (const k of KEPT) expect(pic.includes(k), k).toBe(true);
      if (HAVE_VIPS) expect(vipsFields(pic, 'jpg')).toMatch(/width: 400\nheight: 300/);
    }
  });

  it('blanks location in XMP under any prefix (DJI, IPTC) and the EXIF GPS, nothing else', () => {
    const file = jpegWithXmp(EXIF_JPEG, DJI_XMP);
    for (const p of PLACES) expect(file.includes(p), p).toBe(true);
    const bytes = noPlaces(file);
    for (const k of KEPT) expect(bytes.includes(k), k).toBe(true);
    // The comment isn't a property; its text stays.
    expect(bytes.includes('<!-- <exif:GPSLatitude> in a comment -->')).toBe(true);
    if (HAVE_VIPS) {
      expect(vipsFields(file, 'jpg')).toMatch(/GPSLatitude/);
      const fields = vipsFields(bytes, 'jpg');
      expect(fields).not.toMatch(/GPS(Latitude|Longitude)/);
      expect(fields).toMatch(/TestCam/);
      expect(fields).toMatch(/width: 400\nheight: 300/);
    }
  });

  it('keeps the RDF structure of a location struct (its parseType and languages)', () => {
    // IPTC Extension's place structs, as exiftool writes them.
    const xmp = Buffer.from(
      '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF ' +
        "xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>" +
        "<rdf:Description rdf:about='' xmlns:Iptc4xmpExt='http://iptc.org/std/Iptc4xmpExt/2008-02-29/'>" +
        "<Iptc4xmpExt:LocationCreated><rdf:Bag><rdf:li rdf:parseType='Resource'>" +
        `<Iptc4xmpExt:City>JoshuaTree</Iptc4xmpExt:City><Iptc4xmpExt:GPSLatitude>${LAT}</Iptc4xmpExt:GPSLatitude>` +
        '</rdf:li></rdf:Bag></Iptc4xmpExt:LocationCreated>' +
        "<Iptc4xmpExt:LocationShown><rdf:Bag><rdf:li rdf:parseType='Resource' Iptc4xmpExt:Sublocation='Hidden'>" +
        "<Iptc4xmpExt:LocationName><rdf:Alt><rdf:li xml:lang='x-default'>Secret Spot</rdf:li></rdf:Alt></Iptc4xmpExt:LocationName>" +
        '</rdf:li></rdf:Bag></Iptc4xmpExt:LocationShown>' +
        '</rdf:Description></rdf:RDF></x:xmpmeta>',
      'latin1',
    );
    const bytes = noPlaces(jpegWithXmp(EXIF_JPEG, xmp), [
      LAT,
      'JoshuaTree',
      'Hidden',
      'Secret Spot',
    ]);
    const kept = bytes.toString('latin1');
    expect(kept.split("rdf:parseType='Resource'").length - 1).toBe(2);
    expect(kept).toContain("xml:lang='x-default'");
    expect(kept).toContain("rdf:about=''");
  });

  it.skipIf(!HAVE_VIPS)('blanks the GPS of every picture in a multi-picture JPEG', () => {
    const file = multiPicture(EXIF_JPEG);
    const second = file.length - EXIF_JPEG.length;
    expect(vipsFields(file.subarray(second), 'jpg')).toMatch(/GPSLatitude/);
    const bytes = noPlaces(file, []);
    expect(vipsFields(bytes.subarray(0, second), 'jpg')).not.toMatch(/GPSLatitude/);
    expect(vipsFields(bytes.subarray(second), 'jpg')).not.toMatch(/GPSLatitude/);
    expect(vipsFields(bytes.subarray(second), 'jpg')).toMatch(/TestCam/);
  });

  it('blanks a PNG’s location after the picture and in text chunks, keeping every CRC', () => {
    const file = imagemagickPng(exifTiff(EXIF_JPEG));
    const bytes = noPlaces(file, [LAT, LON, 'Secret Spot', '34/1,7/1,2222/50', '116,34.06872W']);
    const before = pngChunks(file);
    const after = pngChunks(bytes);
    expect(after.every((c) => c.crcOk)).toBe(true);
    // Compressed profiles and XMP can't be blanked in place: they become a chunk no reader knows.
    const compressedXmp = (c: { type: string; data: Buffer }) =>
      c.type === 'iTXt' && c.data[c.data.indexOf(0) + 1] === 1;
    expect(after.map((c) => c.type)).toEqual(
      before.map((c) => (c.type === 'zTXt' || compressedXmp(c) ? 'blNk' : c.type)),
    );
    for (const c of after.filter((c) => c.type === 'blNk')) {
      expect(c.data.equals(Buffer.alloc(c.data.length))).toBe(true);
    }
    const texts = after.filter((c) => c.type === 'tEXt').map((c) => c.data.toString('latin1'));
    expect(texts).toEqual([
      `exif:GPSLatitude\0${' '.repeat(16)}`,
      'exif:GPSLongitudeRef\0 ',
      `xmp:GPSLongitude\0${' '.repeat(13)}`,
      'exif:Make\0TestCam',
    ]);
    // The uncompressed XMP keeps what doesn't say where.
    const xmp = after.find((c) => c.type === 'iTXt')!.data;
    for (const k of KEPT) expect(xmp.includes(k), k).toBe(true);
    if (HAVE_VIPS) {
      expect(vipsFields(bytes, 'png')).toMatch(/width: 2\nheight: 2/);
      // vips doesn't read EXIF after the picture: put the eXIf chunk back in the JPEG to check it.
      const tiff = exifTiff(EXIF_JPEG);
      const exif = after.find((c) => c.type === 'eXIf')!.data;
      expect(exif.length).toBe(tiff.length);
      const jpeg = Buffer.from(EXIF_JPEG);
      exif.copy(jpeg, EXIF_JPEG.indexOf(tiff));
      const fields = vipsFields(jpeg, 'jpg');
      expect(fields).not.toMatch(/GPS(Latitude|Longitude)/);
      expect(fields).toMatch(/TestCam/);
    }
  });

  it('blanks a GIF’s XMP and keeps it readable', () => {
    // A 1×1 GIF89a with a two-colour table.
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
    const file = gifWithXmp(gif, DJI_XMP);
    const bytes = noPlaces(file);
    for (const k of KEPT) expect(bytes.includes(k), k).toBe(true);
    // The magic trailer and everything after the XMP are untouched.
    const end = file.indexOf(Buffer.from([0x01, 0xff, 0xfe]));
    expect(bytes.subarray(end).equals(file.subarray(end))).toBe(true);
    if (HAVE_VIPS) expect(vipsFields(bytes, 'gif')).toMatch(/width: 1\nheight: 1/);
  });
});

describe.skipIf(!HAVE_FFMPEG)('videos', () => {
  const probe = (file: string) =>
    JSON.parse(
      execFileSync('ffprobe', [
        '-v',
        'error',
        '-of',
        'json',
        '-show_format',
        '-show_streams',
        file,
      ]).toString(),
    ) as { format: { tags?: Record<string, string> }; streams: Array<{ codec_type: string }> };
  const decodes = (file: string) => ffmpeg('-i', file, '-f', 'null', '-');

  it('blanks XMP in a uuid box, iTunes-style ©xyz and subtitle text in an MP4', () => {
    fs.writeFileSync(
      path.join(work, 'gps.srt'),
      `1\n00:00:00,000 --> 00:00:01,000\n[latitude: ${LAT}] [longitude: ${LON}]\n\n` +
        `2\n00:00:01,000 --> 00:00:02,000\n[latitude: ${LAT}] [longitude: ${LON}]\n`,
    );
    ffmpeg(
      ...['-f', 'lavfi', '-i', 'testsrc=duration=2:size=160x120:rate=10', '-i', 'gps.srt'],
      ...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:s', 'mov_text'],
      'sub.mp4',
    );
    const file = mp4WithPlaces(fs.readFileSync(path.join(work, 'sub.mp4')));
    const before = save(file, 'mp4');
    expect(probe(before).format.tags?.location).toBe(`+${LAT}${LON}/`);
    const after = save(noPlaces(file), 'mp4');
    expect(probe(after).streams.map((s) => s.codec_type)).toEqual(['video', 'subtitle']);
    expect(probe(after).format.tags?.location ?? '').toMatch(/^ *$/);
    decodes(after);
    // The subtitles are still there, as blank lines.
    const srt = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-i',
      after,
      '-map',
      '0:s',
      '-f',
      'srt',
      '-',
    ]);
    expect(srt.toString()).toMatch(/^1\n00:00:00,000 --> 00:00:01,000\n\s*\n/);
    expect(srt.toString()).not.toMatch(/\d\d\.\d/);
  });

  it('keeps chapter titles (a text track the video names as its chapters)', () => {
    fs.writeFileSync(
      path.join(work, 'chapters.txt'),
      ';FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=Intro at the trailhead\n' +
        '[CHAPTER]\nTIMEBASE=1/1000\nSTART=1000\nEND=2000\ntitle=Summit\n',
    );
    fs.writeFileSync(
      path.join(work, 'where.srt'),
      `1\n00:00:00,000 --> 00:00:02,000\n[latitude: ${LAT}]\n`,
    );
    for (const name of ['chapters.mp4', 'chapters.mov']) {
      ffmpeg(
        ...['-f', 'lavfi', '-i', 'testsrc=duration=2:size=160x120:rate=10', '-i', 'where.srt'],
        ...['-i', 'chapters.txt', '-map', '0', '-map', '1', '-map_chapters', '2'],
        ...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:s', 'mov_text'],
        name,
      );
      const titles = (file: string) =>
        (
          JSON.parse(
            execFileSync('ffprobe', [
              '-v',
              'error',
              '-of',
              'json',
              '-show_chapters',
              file,
            ]).toString(),
          ) as { chapters: Array<{ tags?: { title?: string } }> }
        ).chapters.map((c) => c.tags?.title);
      const file = fs.readFileSync(path.join(work, name));
      expect(titles(path.join(work, name))).toEqual(['Intro at the trailhead', 'Summit']);
      const after = save(noPlaces(file, [LAT]), name.slice(-3));
      expect(titles(after), name).toEqual(['Intro at the trailhead', 'Summit']);
    }
  });

  it('blanks location tags in Matroska and WebM', () => {
    for (const [name, codec] of [
      ['a.mkv', 'libx264'],
      ['a.webm', 'libvpx'],
    ] as const) {
      ffmpeg(
        ...['-f', 'lavfi', '-i', 'testsrc=duration=1:size=160x120:rate=10', '-c:v', codec],
        ...['-metadata', `location=+${LAT}${LON}/`, '-metadata', 'title=Golden hour', name],
      );
      const file = fs.readFileSync(path.join(work, name));
      expect(file.includes(LAT)).toBe(true);
      const after = save(noPlaces(file), name.slice(2));
      const tags = probe(after).format.tags ?? {};
      expect(tags.title ?? tags.TITLE).toBe('Golden hour');
      expect(Object.entries(tags).filter(([k, v]) => /location/i.test(k) && v.trim())).toEqual([]);
      decodes(after);
    }
  });
});
