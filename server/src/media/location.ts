import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import type { Services } from '../services';

// Where a photo or video was taken, left out of downloads (requirements §7: "GPS location is
// removed on upload"). Originals are kept as uploaded (§12), so duplicates still match and
// nothing is re-encoded; when one is downloaded (alone or in a zip), the bytes that say where it
// was taken are blanked on the way out, keeping the file's length and layout (so Range and the
// zip's length worked out up front still hold):
//
// - JPEG, PNG, WebP, HEIC/AVIF: the EXIF GPS block is emptied (its entries and values zeroed),
//   and GPS fields in XMP are blanked.
// - MP4/MOV: QuickTime's location atoms (©xyz, loci) become `free` space, and Apple's
//   com.apple.quicktime.location.* values are blanked.
//
// Nothing here runs any tool: it reads box and segment headers (bounded) through the store.

/** Bytes to write over the file's own, at a position. */
export interface Patch {
  at: number;
  bytes: Buffer;
}

/** Reads a stored file in blocks (the same block is rarely decrypted twice). */
class Reader {
  private block = -1;
  private data: Buffer = Buffer.alloc(0);
  static readonly BLOCK = 256 * 1024;

  constructor(
    private readonly read: (start: number, end: number) => Buffer | null,
    readonly size: number,
  ) {}

  /** Up to `n` bytes from `at` (fewer at the end of the file). */
  bytes(at: number, n: number): Buffer {
    if (at < 0 || n <= 0 || at >= this.size) return Buffer.alloc(0);
    const end = Math.min(this.size, at + n);
    if (end - at > Reader.BLOCK) return this.read(at, end - 1) ?? Buffer.alloc(0);
    const parts: Buffer[] = [];
    for (let pos = at; pos < end;) {
      const b = Math.floor(pos / Reader.BLOCK);
      if (b !== this.block) {
        this.data = this.read(b * Reader.BLOCK, (b + 1) * Reader.BLOCK - 1) ?? Buffer.alloc(0);
        this.block = b;
      }
      const from = pos - b * Reader.BLOCK;
      const take = Math.min(end - pos, this.data.length - from);
      if (take <= 0) break;
      parts.push(this.data.subarray(from, from + take));
      pos += take;
    }
    return Buffer.concat(parts);
  }
}

// ---- EXIF (TIFF) ----

const TIFF_SIZES: Record<number, number> = {
  1: 1,
  2: 1,
  3: 2,
  4: 4,
  5: 8,
  6: 1,
  7: 1,
  8: 2,
  9: 4,
  10: 8,
  11: 4,
  12: 8,
  13: 4,
};

/**
 * Empties the GPS block of a TIFF structure (EXIF) held in `tiff`, which starts at `base` in the
 * file: the GPS IFD's entries (count 0) and the values they point to are zeroed.
 */
function tiffPatches(tiff: Buffer, base: number): Patch[] {
  if (tiff.length < 8) return [];
  const order = tiff.toString('latin1', 0, 2);
  if (order !== 'II' && order !== 'MM') return [];
  const le = order === 'II';
  const u16 = (o: number) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o: number) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  if (u16(2) !== 42) return [];
  const ifd0 = u32(4);
  if (ifd0 + 2 > tiff.length) return [];
  const count = u16(ifd0);
  let gps: number | null = null;
  for (let i = 0; i < count && i < 1000; i++) {
    const e = ifd0 + 2 + i * 12;
    if (e + 12 > tiff.length) break;
    if (u16(e) === 0x8825) gps = u32(e + 8);
  }
  if (gps === null || gps + 2 > tiff.length) return [];
  const n = Math.min(u16(gps), 1000);
  const patches: Patch[] = [];
  for (let i = 0; i < n; i++) {
    const e = gps + 2 + i * 12;
    if (e + 12 > tiff.length) break;
    const size = (TIFF_SIZES[u16(e + 2)] ?? 1) * u32(e + 4);
    if (size > 4) {
      const at = u32(e + 8);
      const len = Math.min(size, tiff.length - at);
      if (at < tiff.length && len > 0) patches.push({ at: base + at, bytes: Buffer.alloc(len) });
    }
  }
  const len = Math.min(2 + n * 12 + 4, tiff.length - gps);
  patches.push({ at: base + gps, bytes: Buffer.alloc(len) });
  return patches;
}

// ---- XMP ----

/** GPS fields in XMP text (attributes and elements), their values blanked with spaces. */
function xmpPatches(text: Buffer, base: number): Patch[] {
  const s = text.toString('latin1');
  const patches: Patch[] = [];
  const blank = (from: number, to: number) => {
    if (to > from) patches.push({ at: base + from, bytes: Buffer.alloc(to - from, 0x20) });
  };
  const attr =
    /\b(?:exif|exifEX|photoshop|Iptc4xmpExt|iptcExt):(?:GPS\w*|Location\w*|City|State|Country\w*)\s*=\s*(["'])/g;
  for (let m = attr.exec(s); m; m = attr.exec(s)) {
    const from = m.index + m[0].length;
    const to = s.indexOf(m[1]!, from);
    if (to > 0) blank(from, to);
  }
  const elem =
    /<((?:exif|exifEX|photoshop|Iptc4xmpExt|iptcExt):(?:GPS\w*|Location\w*|City|State|Country\w*))\b[^>]*>/g;
  for (let m = elem.exec(s); m; m = elem.exec(s)) {
    if (m[0].endsWith('/>')) continue;
    const from = m.index + m[0].length;
    const to = s.indexOf(`</${m[1]}>`, from);
    if (to > 0) {
      // Only the text between tags (nested markup stays, its text blanked).
      for (const t of s.slice(from, to).matchAll(/>([^<]*)</g)) {
        blank(from + t.index + 1, from + t.index + 1 + t[1]!.length);
      }
      const first = s.slice(from, to).search(/<|$/);
      blank(from, from + first);
      const last = s.slice(from, to).lastIndexOf('>');
      if (last >= 0) blank(from + last + 1, to);
    }
  }
  return patches;
}

const XMP_ID = 'http://ns.adobe.com/xap/1.0/\0';

// ---- Photos ----

function jpegPatches(r: Reader): Patch[] {
  const patches: Patch[] = [];
  let at = 2;
  for (let i = 0; i < 200 && at + 4 <= r.size; i++) {
    const h = r.bytes(at, 4);
    if (h.length < 4 || h[0] !== 0xff) break;
    const marker = h[1]!;
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      at += 2;
      continue;
    }
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // Start of scan or end of image: no more metadata segments.
    if (marker === 0xda || marker === 0xd9) break;
    const len = h.readUInt16BE(2);
    if (len < 2) break;
    if (marker === 0xe1) {
      const seg = r.bytes(at + 4, len - 2);
      if (seg.toString('latin1', 0, 6) === 'Exif\0\0') {
        patches.push(...tiffPatches(seg.subarray(6), at + 10));
      } else if (seg.toString('latin1', 0, XMP_ID.length) === XMP_ID) {
        patches.push(...xmpPatches(seg.subarray(XMP_ID.length), at + 4 + XMP_ID.length));
      }
    }
    at += 2 + len;
  }
  return patches;
}

function pngPatches(r: Reader): Patch[] {
  const patches: Patch[] = [];
  let at = 8;
  for (let i = 0; i < 1000 && at + 12 <= r.size; i++) {
    const h = r.bytes(at, 8);
    const len = h.readUInt32BE(0);
    const type = h.toString('latin1', 4, 8);
    // Metadata comes before the picture.
    if (type === 'IDAT' || type === 'IEND') break;
    if ((type === 'eXIf' || type === 'iTXt') && len <= 16 * 1024 * 1024) {
      const data = r.bytes(at + 8, len);
      let mine: Patch[] = [];
      if (type === 'eXIf') mine = tiffPatches(data, at + 8);
      else {
        // iTXt: keyword\0, compressed flag, method, language\0, translated\0, text.
        const kw = data.indexOf(0);
        if (data.toString('latin1', 0, kw) === 'XML:com.adobe.xmp' && data[kw + 1] === 0) {
          const lang = data.indexOf(0, kw + 3);
          const tr = lang >= 0 ? data.indexOf(0, lang + 1) : -1;
          if (tr >= 0) mine = xmpPatches(data.subarray(tr + 1), at + 8 + tr + 1);
        }
      }
      if (mine.length) {
        // The chunk's CRC has to match its new bytes.
        const body = Buffer.from(r.bytes(at + 4, len + 4));
        for (const p of mine) p.bytes.copy(body, p.at - (at + 4));
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(zlib.crc32(body));
        patches.push(...mine, { at: at + 8 + len, bytes: crc });
      }
    }
    at += 12 + len;
  }
  return patches;
}

function webpPatches(r: Reader): Patch[] {
  const patches: Patch[] = [];
  let at = 12;
  for (let i = 0; i < 100 && at + 8 <= r.size; i++) {
    const h = r.bytes(at, 8);
    const type = h.toString('latin1', 0, 4);
    const len = h.readUInt32LE(4);
    if ((type === 'EXIF' || type === 'XMP ') && len <= 16 * 1024 * 1024) {
      const data = r.bytes(at + 8, len);
      if (type === 'XMP ') patches.push(...xmpPatches(data, at + 8));
      else {
        const skip = data.toString('latin1', 0, 6) === 'Exif\0\0' ? 6 : 0;
        patches.push(...tiffPatches(data.subarray(skip), at + 8 + skip));
      }
    }
    at += 8 + len + (len % 2);
  }
  return patches;
}

// ---- ISO base media (HEIC, AVIF, MP4, MOV) ----

interface Box {
  type: string;
  /** Where the box starts, its header's size and its whole size. */
  at: number;
  head: number;
  size: number;
}

/** The boxes in data[from..to) (offsets within `data`). */
function boxesIn(data: Buffer, from: number, to: number): Box[] {
  const out: Box[] = [];
  let at = from;
  while (at + 8 <= to && out.length < 10000) {
    let size = data.readUInt32BE(at);
    const type = data.toString('latin1', at + 4, at + 8);
    let head = 8;
    if (size === 1) {
      if (at + 16 > to) break;
      size = Number(data.readBigUInt64BE(at + 8));
      head = 16;
    } else if (size === 0) size = to - at;
    if (size < head || at + size > to) break;
    out.push({ type, at, head, size });
    at += size;
  }
  return out;
}

/** The top-level boxes of a file, from their headers only. */
function topBoxes(r: Reader): Box[] {
  const out: Box[] = [];
  let at = 0;
  while (at + 8 <= r.size && out.length < 10000) {
    const h = r.bytes(at, 16);
    if (h.length < 8) break;
    let size = h.readUInt32BE(0);
    let head = 8;
    if (size === 1) {
      if (h.length < 16) break;
      size = Number(h.readBigUInt64BE(8));
      head = 16;
    } else if (size === 0) size = r.size - at;
    if (size < head) break;
    out.push({ type: h.toString('latin1', 4, 8), at, head, size });
    at += size;
  }
  return out;
}

/** A box's whole bytes (only for metadata boxes of sensible size). */
const MAX_META = 64 * 1024 * 1024;

/** HEIC/AVIF: the Exif item's GPS block, and GPS in an XMP item. */
function heifPatches(r: Reader): Patch[] {
  const meta = topBoxes(r).find((b) => b.type === 'meta');
  if (!meta || meta.size > MAX_META) return [];
  const data = r.bytes(meta.at, meta.size);
  // A full box: version and flags after the header.
  const children = boxesIn(data, meta.head + 4, data.length);
  const iinf = children.find((b) => b.type === 'iinf');
  const iloc = children.find((b) => b.type === 'iloc');
  if (!iinf || !iloc) return [];
  // Item ids of the Exif item(s) and XMP ("mime" items of type application/rdf+xml).
  const kinds = new Map<number, 'exif' | 'xmp'>();
  const v = data[iinf.at + iinf.head]!;
  const infes = boxesIn(data, iinf.at + iinf.head + 4 + (v === 0 ? 2 : 4), iinf.at + iinf.size);
  for (const infe of infes.filter((b) => b.type === 'infe')) {
    const o = infe.at + infe.head;
    const ver = data[o]!;
    if (ver < 2) continue;
    const id = ver === 2 ? data.readUInt16BE(o + 4) : data.readUInt32BE(o + 4);
    const t = o + 4 + (ver === 2 ? 2 : 4) + 2;
    const type = data.toString('latin1', t, t + 4);
    if (type === 'Exif') kinds.set(id, 'exif');
    else if (type === 'mime') {
      const name = data.indexOf(0, t + 4);
      const ctype = data.toString('latin1', name + 1, data.indexOf(0, name + 1));
      if (ctype === 'application/rdf+xml') kinds.set(id, 'xmp');
    }
  }
  if (!kinds.size) return [];
  // iloc: where each item's bytes are (one extent, construction method 0: in the file).
  const o = iloc.at + iloc.head;
  const ver = data[o]!;
  const sizes = data[o + 4]!;
  const offSize = sizes >> 4;
  const lenSize = sizes & 15;
  const baseSize = data[o + 5]! >> 4;
  const idxSize = ver === 1 || ver === 2 ? data[o + 5]! & 15 : 0;
  const read = (at: number, n: number) =>
    n === 0 ? 0 : n === 4 ? data.readUInt32BE(at) : n === 8 ? Number(data.readBigUInt64BE(at)) : -1;
  let p = o + 6;
  const count = ver < 2 ? data.readUInt16BE(p) : data.readUInt32BE(p);
  p += ver < 2 ? 2 : 4;
  const patches: Patch[] = [];
  for (let i = 0; i < count && i < 10000 && p < iloc.at + iloc.size; i++) {
    const id = ver < 2 ? data.readUInt16BE(p) : data.readUInt32BE(p);
    p += ver < 2 ? 2 : 4;
    const method = ver === 1 || ver === 2 ? data.readUInt16BE(p) & 15 : 0;
    if (ver === 1 || ver === 2) p += 2;
    p += 2; // data reference index
    const base = read(p, baseSize);
    p += baseSize;
    const extents = data.readUInt16BE(p);
    p += 2;
    let first: { at: number; len: number } | null = null;
    for (let e = 0; e < extents; e++) {
      p += idxSize;
      const off = read(p, offSize);
      p += offSize;
      const len = read(p, lenSize);
      p += lenSize;
      if (e === 0) first = { at: base + off, len };
    }
    const kind = kinds.get(id);
    if (!kind || method !== 0 || extents !== 1 || !first || first.len > MAX_META) continue;
    const item = r.bytes(first.at, first.len);
    if (kind === 'xmp') patches.push(...xmpPatches(item, first.at));
    else if (item.length >= 4) {
      // The Exif item starts with the offset of its TIFF header.
      const skip = 4 + item.readUInt32BE(0);
      patches.push(...tiffPatches(item.subarray(skip), first.at + skip));
    }
  }
  return patches;
}

/** QuickTime/MP4: location atoms become free space; Apple's location values are blanked. */
function moviePatches(r: Reader): Patch[] {
  const moov = topBoxes(r).find((b) => b.type === 'moov');
  if (!moov || moov.size > MAX_META) return [];
  const data = r.bytes(moov.at, moov.size);
  const patches: Patch[] = [];
  // The size stays; the type becomes "free" and what was inside is zeroed.
  const free = (b: Box) => {
    patches.push({ at: moov.at + b.at + 4, bytes: Buffer.from('free', 'latin1') });
    if (b.size > b.head) {
      patches.push({ at: moov.at + b.at + b.head, bytes: Buffer.alloc(b.size - b.head) });
    }
  };
  const walk = (from: number, to: number, depth: number) => {
    if (depth > 8) return;
    const boxes = boxesIn(data, from, to);
    for (const b of boxes) {
      const inner = b.at + b.head;
      const end = b.at + b.size;
      if (b.type === '©xyz' || b.type === 'loci') free(b);
      else if (['trak', 'udta', 'mdia', 'minf'].includes(b.type)) walk(inner, end, depth + 1);
      else if (b.type === 'meta') {
        // QuickTime's meta has no version and flags; MP4's has.
        const full = boxesIn(data, inner, end)[0]?.type !== 'hdlr';
        const kids = boxesIn(data, inner + (full ? 4 : 0), end);
        const keys = kids.find((k) => k.type === 'keys');
        const ilst = kids.find((k) => k.type === 'ilst');
        if (!keys || !ilst) continue;
        const located = new Set<number>();
        const entries = boxesIn(data, keys.at + keys.head + 8, keys.at + keys.size);
        entries.forEach((k, i) => {
          const name = data.toString('latin1', k.at + 8, k.at + k.size);
          if (/location/i.test(name)) located.add(i + 1);
        });
        for (const item of boxesIn(data, ilst.at + ilst.head, ilst.at + ilst.size)) {
          if (!located.has(data.readUInt32BE(item.at + 4))) continue;
          for (const d of boxesIn(data, item.at + item.head, item.at + item.size)) {
            // "data": type and locale (8 bytes), then the value.
            const value = d.at + d.head + 8;
            const len = d.at + d.size - value;
            if (d.type === 'data' && len > 0) {
              patches.push({ at: moov.at + value, bytes: Buffer.alloc(len, 0x20) });
            }
          }
        }
      }
    }
  };
  walk(moov.head, moov.size, 0);
  return patches;
}

const HEIF_BRANDS = /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1|avif|avis)$/;

/**
 * What to blank in a stored file so it no longer says where it was taken (sorted, none
 * overlapping the file's end). Empty for files that don't say, or that can't be read.
 */
export function locationPatches(
  read: (start: number, end: number) => Buffer | null,
  size: number,
): Patch[] {
  const r = new Reader(read, size);
  const head = r.bytes(0, 16);
  let patches: Patch[] = [];
  try {
    if (head[0] === 0xff && head[1] === 0xd8) patches = jpegPatches(r);
    else if (head.toString('hex', 0, 8) === '89504e470d0a1a0a') patches = pngPatches(r);
    else if (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP')
      patches = webpPatches(r);
    else if (head.toString('latin1', 4, 8) === 'ftyp') {
      patches = HEIF_BRANDS.test(head.toString('latin1', 8, 12)) ? heifPatches(r) : moviePatches(r);
    } else if (['moov', 'mdat', 'wide', 'free', 'skip'].includes(head.toString('latin1', 4, 8))) {
      patches = moviePatches(r);
    }
  } catch {
    // A file whose layout doesn't add up says nothing we can find.
    return [];
  }
  return patches
    .filter((p) => p.at >= 0 && p.at < size && p.bytes.length)
    .map((p) => ({ at: p.at, bytes: p.bytes.subarray(0, size - p.at) }))
    .sort((a, b) => a.at - b.at);
}

/** Writes the patches over a stream of the file's bytes from `start`. */
export function applyPatches(source: Readable, patches: Patch[], start: number): Readable {
  let pos = start;
  async function* out() {
    for await (const chunk of source) {
      const buf = Buffer.from(chunk as Buffer);
      const end = pos + buf.length;
      for (const p of patches) {
        if (p.at >= end) break;
        const pEnd = p.at + p.bytes.length;
        if (pEnd <= pos) continue;
        const from = Math.max(p.at, pos);
        const to = Math.min(pEnd, end);
        p.bytes.copy(buf, from - pos, from - p.at, to - p.at);
      }
      pos = end;
      yield buf;
    }
  }
  const stream = Readable.from(out(), { objectMode: false });
  stream.once('close', () => source.destroy());
  return stream;
}

/** Each stored original's patches, worked out once (originals never change). */
const known = new Map<string, Patch[]>();
const KNOWN_MAX = 500;

/**
 * A stored original's bytes start..end, without where it was taken. Lazy: nothing is read until
 * the stream is (a HEAD request reads nothing).
 */
export function originalStream(
  s: Pick<Services, 'files'>,
  fileId: string,
  start: number,
  end: number,
): Readable | null {
  const row = s.files.row(fileId);
  if (!row) return null;
  let inner: Readable | null = null;
  async function* out() {
    let patches = known.get(fileId);
    if (!patches) {
      patches = locationPatches((a, b) => s.files.readRange(fileId, a, b), row!.size);
      if (known.size >= KNOWN_MAX) known.delete(known.keys().next().value!);
      known.set(fileId, patches);
    }
    const source = s.files.stream(fileId, start, end);
    if (!source) throw new Error('The file is gone.');
    inner = patches.length ? applyPatches(source, patches, start) : source;
    yield* inner;
  }
  const stream = Readable.from(out(), { objectMode: false });
  stream.once('close', () => inner?.destroy());
  return stream;
}
