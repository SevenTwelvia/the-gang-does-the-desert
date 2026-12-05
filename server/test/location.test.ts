import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { locationPatches } from '../src/media/location';
import { findTool } from '../src/media/tools';
import {
  DJI_XMP,
  KEPT,
  LAT,
  LON,
  PLACES,
  blanked,
  exifTiff,
  gifWithXmp,
  imagemagickPng,
  jpegWithXmp,
  mp4WithPlaces,
  multiPicture,
  pngChunks,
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

describe('crafted XMP', () => {
  const timed = (file: Buffer) => {
    const started = performance.now();
    const patches = locationPatches((a, b) => file.subarray(a, b + 1), file.length);
    return { ms: performance.now() - started, patches };
  };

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

describe('photos', () => {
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
