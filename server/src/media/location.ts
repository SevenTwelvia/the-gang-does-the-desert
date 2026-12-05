import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import type { Services } from '../services';

// Where a photo or video was taken, left out of downloads. Originals are kept as uploaded (§12),
// so duplicates still match and nothing is re-encoded; when one is downloaded (alone or in a
// zip), the bytes that say where it was taken are blanked on the way out, keeping the file's
// length and layout (so Range and the zip's length worked out up front still hold):
//
// - JPEG (and the extra pictures of a multi-picture JPEG), PNG, WebP, HEIC/AVIF: the EXIF GPS
//   block is emptied (its entries and values zeroed), and location fields in XMP are blanked
//   (GPS*, Location*, City, State, Country… under any prefix, so DJI's drone-dji:Gps* too).
//   PNG text chunks that hold location (ImageMagick's exif:GPS* and its raw profiles) are
//   blanked or, when compressed, turned into a private chunk type with zeroed data that readers
//   skip. GIF: location in its XMP block.
// - MP4/MOV: QuickTime's location atoms (©xyz, loci) become `free` space, Apple's
//   com.apple.quicktime.location.* and iTunes-style ©xyz values are blanked, XMP (a `uuid` or
//   `XMP_` box) as for photos, and the samples of subtitle and telemetry tracks (DJI, GoPro,
//   Google's camm) are zeroed. Matroska/WebM: location tags.
//
// Not covered (downloaded as uploaded): AVI, MPEG-TS, Ogg and sound files, telemetry in
// fragmented MP4s, and anything past the limits below.
//
// Nothing here runs any tool: it reads box, chunk and segment headers (bounded) through the
// store, and every scan is linear in what it reads.

/** Bytes to write over the file's own, at a position: given ones, or `length` copies of `fill`. */
export type Patch = { at: number; length: number } & ({ bytes: Buffer } | { fill: number });

const put = (at: number, bytes: Buffer): Patch => ({ at, length: bytes.length, bytes });
const fillAt = (at: number, length: number, fill = 0): Patch => ({ at, length, fill });

/** Writes the patches that fall inside `buf` (which starts at `base` in the file). */
function patchInto(buf: Buffer, base: number, patches: Patch[]): void {
  for (const p of patches) {
    const from = Math.max(p.at, base);
    const to = Math.min(p.at + p.length, base + buf.length);
    if (to <= from) continue;
    if ('bytes' in p) p.bytes.copy(buf, from - base, from - p.at, to - p.at);
    else buf.fill(p.fill, from - base, to - base);
  }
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

  private load(b: number): void {
    if (b === this.block) return;
    this.data = this.read(b * Reader.BLOCK, (b + 1) * Reader.BLOCK - 1) ?? Buffer.alloc(0);
    this.block = b;
  }

  /** The byte at `at` (-1 past the end). */
  u8(at: number): number {
    if (at < 0 || at >= this.size) return -1;
    const b = Math.floor(at / Reader.BLOCK);
    this.load(b);
    return this.data[at - b * Reader.BLOCK] ?? -1;
  }

  /** Up to `n` bytes from `at` (fewer at the end of the file). */
  bytes(at: number, n: number): Buffer {
    if (at < 0 || n <= 0 || at >= this.size) return Buffer.alloc(0);
    const end = Math.min(this.size, at + n);
    if (end - at > Reader.BLOCK) return this.read(at, end - 1) ?? Buffer.alloc(0);
    const parts: Buffer[] = [];
    for (let pos = at; pos < end;) {
      const b = Math.floor(pos / Reader.BLOCK);
      this.load(b);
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
      if (at < tiff.length && len > 0) patches.push(fillAt(base + at, len));
    }
  }
  patches.push(fillAt(base + gps, Math.min(2 + n * 12 + 4, tiff.length - gps)));
  return patches;
}

// ---- XMP ----

/** XMP bigger than this is blanked whole (no picture needs that much). */
const XMP_MAX = 1024 * 1024;
/** More blanked pieces than this in one XMP block: it's blanked whole. */
const XMP_PIECES = 2000;

/** Names (without their prefix) of properties that say where something was. */
const PLACE =
  /^(?:gps\w*|\w*location\w*|latitude|longitude|city|state|province\w*|country\w*|absolutealtitude)$/i;
const isPlace = (name: string) => PLACE.test(name.slice(name.lastIndexOf(':') + 1));

/** Letters, digits and `_ - . :` (XML names, with their prefix). */
function nameChar(c: number): boolean {
  return (
    (c >= 0x61 && c <= 0x7a) ||
    (c >= 0x41 && c <= 0x5a) ||
    (c >= 0x30 && c <= 0x3a) ||
    c === 0x5f ||
    c === 0x2d ||
    c === 0x2e ||
    c >= 0x80
  );
}

/**
 * Location fields in XMP text held in `text` (at `base` in the file): attribute values and the
 * text inside location elements (and everything nested in them) become spaces. One pass, no
 * backtracking; too big or too many pieces, and the whole block becomes spaces.
 */
function xmpPatches(text: Buffer, base: number): Patch[] {
  const whole = [fillAt(base, text.length, 0x20)];
  if (text.length > XMP_MAX) return whole;
  const s = text;
  const n = s.length;
  const patches: Patch[] = [];
  const blank = (from: number, to: number) => {
    if (to > from) patches.push(fillAt(base + from, to - from, 0x20));
  };
  const LT = 0x3c;
  const GT = 0x3e;
  const SLASH = 0x2f;
  // How deep inside a location element we are (0: not inside one).
  let inside = 0;
  let i = 0;
  while (i < n) {
    if (patches.length > XMP_PIECES) return whole;
    let lt = s.indexOf(LT, i);
    if (lt < 0) lt = n;
    if (inside) blank(i, lt);
    if (lt >= n) break;
    let j = lt + 1;
    const c = s[j];
    // Comments, CDATA, processing instructions and declarations: up to their end.
    if (c === 0x21 || c === 0x3f) {
      const cdata = s.toString('latin1', j, j + 8) === '![CDATA[';
      const close = cdata ? s.indexOf(']]>', j) : s.indexOf(GT, j);
      const end = close < 0 ? n : close;
      if (inside && cdata) blank(j + 8, end);
      i = close < 0 ? n : end + (cdata ? 3 : 1);
      continue;
    }
    const closing = c === SLASH;
    if (closing) j++;
    const nameAt = j;
    while (j < n && nameChar(s[j]!)) j++;
    const name = s.toString('latin1', nameAt, j);
    // Attributes, up to the tag's end (or a stray "<", where the next tag starts).
    let selfClosing = false;
    while (j < n && s[j] !== GT && s[j] !== LT) {
      if (s[j] === SLASH) {
        selfClosing = true;
        j++;
        continue;
      }
      if (!nameChar(s[j]!)) {
        j++;
        continue;
      }
      selfClosing = false;
      const attrAt = j;
      while (j < n && nameChar(s[j]!)) j++;
      const attr = s.toString('latin1', attrAt, j);
      while (j < n && (s[j] === 0x20 || s[j] === 0x09 || s[j] === 0x0a || s[j] === 0x0d)) j++;
      if (s[j] !== 0x3d) continue;
      j++;
      while (j < n && (s[j] === 0x20 || s[j] === 0x09 || s[j] === 0x0a || s[j] === 0x0d)) j++;
      const q = s[j];
      if (q !== 0x22 && q !== 0x27) continue;
      let end = s.indexOf(q, j + 1);
      if (end < 0) end = n;
      if (inside || isPlace(attr)) blank(j + 1, end);
      j = end + 1;
    }
    if (!closing && !selfClosing && name) {
      if (inside) inside++;
      else if (isPlace(name)) inside = 1;
    } else if (closing && inside) inside--;
    i = j < n && s[j] === GT ? j + 1 : j;
  }
  return patches.length > XMP_PIECES ? whole : patches;
}

/** XMP of `len` bytes at `at` in the file (read only when it's small enough to look into). */
function xmpAt(r: Reader, at: number, len: number): Patch[] {
  if (len <= 0) return [];
  if (len > XMP_MAX) return [fillAt(at, len, 0x20)];
  return xmpPatches(r.bytes(at, len), at);
}

const XMP_ID = 'http://ns.adobe.com/xap/1.0/\0';
/** Extended XMP: this, a 32-byte id, the full length and this piece's offset (4 bytes each). */
const XMP_EXT_ID = 'http://ns.adobe.com/xmp/extension/\0';

// ---- Photos ----

/** Metadata segments looked at in one JPEG picture (each up to 64 KB). */
const JPEG_SEGMENTS = 2000;
/** Pictures looked at in a multi-picture JPEG (MPF: depth maps, gain maps, 3D pairs). */
const JPEG_PICTURES = 16;

function jpegPatches(r: Reader, start = 0, depth = 0): Patch[] {
  const patches: Patch[] = [];
  if (r.u8(start) !== 0xff || r.u8(start + 1) !== 0xd8) return patches;
  let at = start + 2;
  for (let i = 0; i < JPEG_SEGMENTS && at + 4 <= r.size; i++) {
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
    if (marker === 0xe1 || marker === 0xe2) {
      const seg = r.bytes(at + 4, len - 2);
      const id = (s: string) => seg.toString('latin1', 0, s.length) === s;
      if (marker === 0xe1 && id('Exif\0\0')) {
        patches.push(...tiffPatches(seg.subarray(6), at + 10));
      } else if (marker === 0xe1 && id(XMP_ID)) {
        patches.push(...xmpPatches(seg.subarray(XMP_ID.length), at + 4 + XMP_ID.length));
      } else if (marker === 0xe1 && id(XMP_EXT_ID)) {
        const skip = XMP_EXT_ID.length + 40;
        patches.push(...xmpPatches(seg.subarray(skip), at + 4 + skip));
      } else if (marker === 0xe2 && id('MPF\0') && depth === 0) {
        // The other pictures, at offsets from the MPF block's TIFF header.
        for (const off of mpfOffsets(seg.subarray(4)).slice(0, JPEG_PICTURES)) {
          const pic = at + 8 + off;
          if (off > 0 && pic > at && pic < r.size) patches.push(...jpegPatches(r, pic, 1));
        }
      }
    }
    at += 2 + len;
  }
  return patches;
}

/** The pictures' offsets in a JPEG's MPF index (from its MP entries). */
function mpfOffsets(tiff: Buffer): number[] {
  if (tiff.length < 8) return [];
  const le = tiff.toString('latin1', 0, 2) === 'II';
  const u16 = (o: number) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o: number) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  const ifd = u32(4);
  if (ifd + 2 > tiff.length) return [];
  const out: number[] = [];
  for (let i = 0; i < Math.min(u16(ifd), 100); i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > tiff.length || u16(e) !== 0xb002) continue;
    const at = u32(e + 8);
    const len = u32(e + 4);
    for (let k = 0; k + 16 <= len && at + k + 16 <= tiff.length && out.length < 100; k += 16) {
      out.push(u32(at + k + 8));
    }
  }
  return out;
}

/** PNG chunks looked at (IDAT included; each costs one small read). */
const PNG_CHUNKS = 100_000;
/** Metadata chunks bigger than this aren't read: they're turned into a private chunk. */
const PNG_META_MAX = 16 * 1024 * 1024;
/** Text chunks that hold a whole metadata block (hex or compressed). */
const PNG_PROFILE = /^(?:raw profile type (?:exif|xmp|app1|iptc|8bim)|xml:com\.adobe\.xmp)$/i;

function pngPatches(r: Reader): Patch[] {
  const patches: Patch[] = [];
  let at = 8;
  for (let i = 0; i < PNG_CHUNKS && at + 12 <= r.size; i++) {
    const h = r.bytes(at, 8);
    const len = h.readUInt32BE(0);
    const type = h.toString('latin1', 4, 8);
    if (type === 'IEND') break;
    const text = type === 'tEXt' || type === 'zTXt' || type === 'iTXt';
    if (type === 'eXIf' || text) {
      const data = at + 8;
      // What to change: patches inside the chunk's data, or the whole chunk made private.
      let mine: Patch[] = [];
      let hide = false;
      if (len > PNG_META_MAX) hide = true;
      else if (type === 'eXIf') mine = tiffPatches(r.bytes(data, len), data);
      else {
        const head = r.bytes(data, Math.min(len, 200));
        let kw = head.indexOf(0);
        if (kw < 0) kw = head.length;
        const keyword = head.toString('latin1', 0, kw);
        // Where the text starts, and whether it's compressed.
        let from = kw + 1;
        let compressed = type === 'zTXt';
        if (type === 'iTXt') {
          compressed = head[kw + 1] !== 0;
          const lang = head.indexOf(0, kw + 3);
          const tr = lang >= 0 ? head.indexOf(0, lang + 1) : -1;
          from = tr >= 0 ? tr + 1 : -1;
        }
        const xmp = keyword === 'XML:com.adobe.xmp';
        if (PNG_PROFILE.test(keyword) || isPlace(keyword)) {
          if (compressed || from < 0 || (!xmp && /^raw profile/i.test(keyword))) hide = true;
          else if (xmp) mine = xmpAt(r, data + from, len - from);
          else mine = [fillAt(data + from, len - from, 0x20)];
        }
      }
      if (hide) {
        // An ancillary, private, safe-to-copy type that no reader knows: skipped, data zeroed.
        mine = [put(at + 4, Buffer.from('blNk', 'latin1'))];
        if (len) mine.push(fillAt(data, len));
      }
      if (mine.length) patches.push(...mine, put(data + len, pngCrc(r, at, len, mine)));
    }
    at += 12 + len;
  }
  return patches;
}

/** A PNG chunk's CRC (over its type and data) once the patches are applied. */
function pngCrc(r: Reader, at: number, len: number, patches: Patch[]): Buffer {
  let crc = 0;
  const STEP = 1024 * 1024;
  for (let pos = at + 4; pos < at + 8 + len; pos += STEP) {
    const n = Math.min(STEP, at + 8 + len - pos);
    // Zeroed whole: no need to read it.
    const zeroed = patches.some(
      (p) => 'fill' in p && p.fill === 0 && p.at <= pos && p.at + p.length >= pos + n,
    );
    const piece = zeroed ? Buffer.alloc(n) : Buffer.from(r.bytes(pos, n));
    patchInto(piece, pos, patches);
    crc = zlib.crc32(piece, crc);
  }
  const out = Buffer.alloc(4);
  out.writeUInt32BE(crc);
  return out;
}

/** WebP chunks looked at (an animation has one per frame before its metadata). */
const WEBP_CHUNKS = 100_000;

function webpPatches(r: Reader): Patch[] {
  const patches: Patch[] = [];
  let at = 12;
  for (let i = 0; i < WEBP_CHUNKS && at + 8 <= r.size; i++) {
    const h = r.bytes(at, 8);
    const type = h.toString('latin1', 0, 4);
    const len = h.readUInt32LE(4);
    if (type === 'XMP ') patches.push(...xmpAt(r, at + 8, len));
    else if (type === 'EXIF') {
      if (len > 16 * 1024 * 1024) patches.push(fillAt(at + 8, len));
      else {
        const data = r.bytes(at + 8, len);
        const skip = data.toString('latin1', 0, 6) === 'Exif\0\0' ? 6 : 0;
        patches.push(...tiffPatches(data.subarray(skip), at + 8 + skip));
      }
    }
    at += 8 + len + (len % 2);
  }
  return patches;
}

/** GIF: location in an XMP application extension ("XMP DataXMP"). */
function gifPatches(r: Reader): Patch[] {
  const patches: Patch[] = [];
  const packed = r.u8(10);
  let at = 13 + (packed & 0x80 ? 3 * 2 ** ((packed & 7) + 1) : 0);
  // Skips sub-blocks from `p` (each a length byte, then that many bytes); answers the position
  // after the terminating empty one, or -1.
  let steps = 0;
  const skipBlocks = (p: number): number => {
    for (;;) {
      if (++steps > 5_000_000) return -1;
      const n = r.u8(p);
      if (n < 0) return -1;
      if (n === 0) return p + 1;
      p += 1 + n;
    }
  };
  for (let i = 0; i < 1_000_000 && at < r.size; i++) {
    const b = r.u8(at);
    if (b === 0x2c) {
      // An image: its descriptor, local colour table, then the picture's sub-blocks.
      const local = r.u8(at + 9);
      const p = at + 10 + (local & 0x80 ? 3 * 2 ** ((local & 7) + 1) : 0) + 1;
      at = skipBlocks(p);
    } else if (b === 0x21) {
      const label = r.u8(at + 1);
      const isXmp =
        label === 0xff &&
        r.u8(at + 2) === 11 &&
        r.bytes(at + 3, 11).toString('latin1') === 'XMP DataXMP';
      const start = at + 2;
      at = skipBlocks(start);
      if (isXmp && at > 0) {
        // The XMP text runs from after the identifier to its 258-byte "magic trailer" (0x01
        // 0xFF 0xFE … 0x01 0x00 0x00), which brings the sub-block walk above to the end
        // whatever the text's bytes are, so blanking the text keeps the GIF readable.
        const from = start + 12;
        const trailer = at - 258;
        const magic = r.bytes(trailer, 4).equals(Buffer.from([0x01, 0xff, 0xfe, 0xfd]));
        if (magic && trailer >= from) patches.push(...xmpAt(r, from, trailer - from));
      }
    } else break;
    if (at < 0) break;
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
/** XMP's `uuid` box. */
const XMP_UUID = 'be7acfcb97a942e89c71999491e3afac';

/** HEIC/AVIF: the Exif item's GPS block, and location in an XMP item. */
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
    for (let e = 0; e < extents && e < 10000; e++) {
      p += idxSize;
      const off = read(p, offSize);
      p += offSize;
      const len = read(p, lenSize);
      p += lenSize;
      if (e === 0) first = { at: base + off, len };
    }
    const kind = kinds.get(id);
    if (!kind || method !== 0 || extents !== 1 || !first) continue;
    if (kind === 'xmp') patches.push(...xmpAt(r, first.at, first.len));
    else if (first.len <= MAX_META) {
      const item = r.bytes(first.at, first.len);
      if (item.length < 4) continue;
      // The Exif item starts with the offset of its TIFF header.
      const skip = 4 + item.readUInt32BE(0);
      patches.push(...tiffPatches(item.subarray(skip), first.at + skip));
    }
  }
  return patches;
}

/** Track handlers and sample formats whose samples are zeroed (subtitles and telemetry). */
const TEXT_HANDLERS = new Set(['sbtl', 'text', 'subt', 'camm']);
const TELEMETRY_FORMATS = new Set(['gpmd', 'djmd', 'dbgi', 'camm', 'tx3g', 'text', 'wvtt', 'stpp']);
/** Chunks and samples looked at in one track. */
const TRACK_ITEMS = 2_000_000;

/**
 * A subtitle or telemetry track's samples (`data`: `moov`'s bytes), blanked in place, found
 * from its sample table (sizes, chunks and their offsets in the file). Text samples (a 2-byte
 * length, then the text) keep their length and get spaces; anything else is zeroed.
 */
function trackPatches(r: Reader, data: Buffer, trak: Box): Patch[] {
  const child = (b: Box | undefined, type: string, skip = 0) =>
    b ? boxesIn(data, b.at + b.head + skip, b.at + b.size).find((k) => k.type === type) : undefined;
  const mdia = child(trak, 'mdia');
  const hdlr = child(mdia, 'hdlr');
  const stbl = child(child(mdia, 'minf'), 'stbl');
  const stsd = child(stbl, 'stsd');
  if (!hdlr || !stbl || !stsd) return [];
  const handler = data.toString('latin1', hdlr.at + hdlr.head + 8, hdlr.at + hdlr.head + 12);
  const entry = boxesIn(data, stsd.at + stsd.head + 8, stsd.at + stsd.size)[0];
  const format = entry?.type ?? '';
  const appleLocation =
    format === 'mebx' && /location/i.test(data.toString('latin1', stsd.at, stsd.at + stsd.size));
  if (!TEXT_HANDLERS.has(handler) && !TELEMETRY_FORMATS.has(format) && !appleLocation) return [];
  const stsz = child(stbl, 'stsz');
  const stz2 = child(stbl, 'stz2');
  const stsc = child(stbl, 'stsc');
  const stco = child(stbl, 'stco') ?? child(stbl, 'co64');
  if ((!stsz && !stz2) || !stsc || !stco) return [];
  // Sample sizes.
  let fixed = 0;
  let count: number;
  let sizeOf: (i: number) => number;
  if (stsz) {
    const o = stsz.at + stsz.head + 4;
    fixed = data.readUInt32BE(o);
    count = data.readUInt32BE(o + 4);
    sizeOf = (i) => {
      const at = o + 8 + i * 4;
      return at + 4 <= stsz.at + stsz.size ? data.readUInt32BE(at) : 0;
    };
  } else {
    const o = stz2!.at + stz2!.head + 4;
    const bits = data[o + 3]!;
    count = data.readUInt32BE(o + 4);
    const end = stz2!.at + stz2!.size;
    sizeOf = (i) => {
      const at = o + 8 + Math.floor((i * bits) / 8);
      if (at + bits / 8 > end || at >= end) return 0;
      if (bits === 16) return data.readUInt16BE(at);
      if (bits === 8) return data[at]!;
      return i % 2 ? data[at]! & 15 : data[at]! >> 4;
    };
  }
  count = Math.min(count, TRACK_ITEMS);
  // Chunks and where they are.
  const wide = stco.type === 'co64';
  const co = stco.at + stco.head + 4;
  const chunks = Math.min(data.readUInt32BE(co), TRACK_ITEMS);
  const chunkAt = (c: number) => {
    const at = co + 4 + c * (wide ? 8 : 4);
    if (at + (wide ? 8 : 4) > stco.at + stco.size) return -1;
    return wide ? Number(data.readBigUInt64BE(at)) : data.readUInt32BE(at);
  };
  const sc = stsc.at + stsc.head + 4;
  const runs = Math.min(data.readUInt32BE(sc), Math.floor((stsc.at + stsc.size - sc - 4) / 12));
  const text = format === 'tx3g' || format === 'text';
  const patches: Patch[] = [];
  let sample = 0;
  for (let k = 0; k < runs && sample < count; k++) {
    const first = data.readUInt32BE(sc + 4 + k * 12) - 1;
    const perChunk = data.readUInt32BE(sc + 8 + k * 12);
    const next = k + 1 < runs ? data.readUInt32BE(sc + 4 + (k + 1) * 12) - 1 : chunks;
    for (let c = Math.max(first, 0); c < Math.min(next, chunks) && sample < count; c++) {
      let at = chunkAt(c);
      if (at < 0) break;
      if (!text) {
        let len = 0;
        for (let s = 0; s < perChunk && sample < count; s++, sample++)
          len += fixed || sizeOf(sample);
        if (len > 0) patches.push(fillAt(at, len));
        continue;
      }
      for (let s = 0; s < perChunk && sample < count; s++, sample++) {
        const size = fixed || sizeOf(sample);
        const len = Math.min(r.u8(at) * 256 + r.u8(at + 1), size - 2);
        if (len > 0) patches.push(fillAt(at + 2, len, 0x20));
        at += size;
      }
    }
  }
  return patches;
}

/**
 * QuickTime/MP4: location atoms become free space; Apple's and iTunes-style location values and
 * XMP are blanked; subtitle and telemetry tracks' samples are zeroed.
 */
function moviePatches(r: Reader): Patch[] {
  const patches: Patch[] = [];
  for (const top of topBoxes(r)) {
    if (top.type === 'uuid') {
      const id = r.bytes(top.at + top.head, 16).toString('hex');
      const from = top.head + 16;
      if (id === XMP_UUID) patches.push(...xmpAt(r, top.at + from, top.size - from));
    } else if (['moov', 'meta', 'udta'].includes(top.type) && top.size <= MAX_META) {
      patches.push(...moovPatches(r, r.bytes(top.at, top.size), top));
    }
  }
  return patches;
}

/** One top-level box's patches (`data`: its bytes). */
function moovPatches(r: Reader, data: Buffer, top: Box): Patch[] {
  const base = top.at;
  const patches: Patch[] = [];
  // The size stays; the type becomes "free" and what was inside is zeroed.
  const free = (b: Box) => {
    patches.push(put(base + b.at + 4, Buffer.from('free', 'latin1')));
    if (b.size > b.head) patches.push(fillAt(base + b.at + b.head, b.size - b.head));
  };
  const xmp = (from: number, to: number) => {
    if (to - from > XMP_MAX) patches.push(fillAt(base + from, to - from, 0x20));
    else patches.push(...xmpPatches(data.subarray(from, to), base + from));
  };
  // A "data" box's value (after its type and locale) becomes spaces.
  const blankValues = (item: Box) => {
    for (const d of boxesIn(data, item.at + item.head, item.at + item.size)) {
      const value = d.at + d.head + 8;
      const len = d.at + d.size - value;
      if (d.type === 'data' && len > 0) patches.push(fillAt(base + value, len, 0x20));
    }
  };
  const meta = (inner: number, end: number) => {
    // QuickTime's meta has no version and flags; MP4's has.
    const full = boxesIn(data, inner, end)[0]?.type !== 'hdlr';
    const kids = boxesIn(data, inner + (full ? 4 : 0), end);
    const keys = kids.find((k) => k.type === 'keys');
    const ilst = kids.find((k) => k.type === 'ilst');
    for (const k of kids) {
      if (k.type === 'XMP_') xmp(k.at + k.head, k.at + k.size);
    }
    if (!ilst) return;
    // Apple's keys: items are numbered after them.
    const located = new Set<number>();
    if (keys) {
      boxesIn(data, keys.at + keys.head + 8, keys.at + keys.size).forEach((k, i) => {
        if (/location/i.test(data.toString('latin1', k.at + 8, k.at + k.size))) located.add(i + 1);
      });
    }
    for (const item of boxesIn(data, ilst.at + ilst.head, ilst.at + ilst.size)) {
      const kind = data.readUInt32BE(item.at + 4);
      // iTunes-style: the item's type says what it is (©xyz), or a "----" item names itself.
      let place = located.has(kind) || item.type === '©xyz';
      if (item.type === '----') {
        const name = boxesIn(data, item.at + item.head, item.at + item.size).find(
          (b) => b.type === 'name',
        );
        place =
          !!name &&
          /location|gps|xyz/i.test(data.toString('latin1', name.at + 12, name.at + name.size));
      }
      if (place) blankValues(item);
    }
  };
  const walk = (from: number, to: number, depth: number) => {
    if (depth > 8) return;
    for (const b of boxesIn(data, from, to)) {
      const inner = b.at + b.head;
      const end = b.at + b.size;
      if (b.type === '©xyz' || b.type === 'loci') free(b);
      else if (b.type === 'XMP_') xmp(inner, end);
      else if (b.type === 'uuid') {
        if (data.toString('hex', inner, inner + 16) === XMP_UUID) xmp(inner + 16, end);
      } else if (b.type === 'meta') meta(inner, end);
      else if (b.type === 'trak') {
        patches.push(...trackPatches(r, data, b));
        walk(inner, end, depth + 1);
      } else if (['udta', 'mdia', 'minf'].includes(b.type)) walk(inner, end, depth + 1);
    }
  };
  if (top.type === 'meta') meta(top.head, top.size);
  else walk(top.head, top.size, 0);
  return patches;
}

// ---- Matroska / WebM ----

const EBML = {
  segment: 0x18538067,
  seekHead: 0x114d9b74,
  seek: 0x4dbb,
  seekId: 0x53ab,
  seekPosition: 0x53ac,
  tags: 0x1254c367,
  tag: 0x7373,
  simpleTag: 0x67c8,
  tagName: 0x45a3,
  tagString: 0x4487,
  tagBinary: 0x4485,
};

interface Element {
  id: number;
  /** Where its data starts, and its size (-1: unknown). */
  data: number;
  size: number;
}

/** An EBML element's header at `at` in `get` (a byte reader), or null. */
function ebmlAt(get: (at: number) => number, at: number): Element | null {
  const first = get(at);
  if (first <= 0) return null;
  let idLen = 1;
  while (idLen <= 4 && !(first & (0x80 >> (idLen - 1)))) idLen++;
  if (idLen > 4) return null;
  let id = 0;
  for (let i = 0; i < idLen; i++) id = id * 256 + Math.max(get(at + i), 0);
  const s = get(at + idLen);
  if (s <= 0) return null;
  let sizeLen = 1;
  while (sizeLen <= 8 && !(s & (0x80 >> (sizeLen - 1)))) sizeLen++;
  if (sizeLen > 8) return null;
  let size = s & (0xff >> sizeLen);
  let unknown = size === 0xff >> sizeLen;
  for (let i = 1; i < sizeLen; i++) {
    const b = get(at + idLen + i);
    if (b < 0) return null;
    size = size * 256 + b;
    if (b !== 0xff) unknown = false;
  }
  return { id, data: at + idLen + sizeLen, size: unknown ? -1 : size };
}

/** Matroska/WebM: the values of location tags. */
function matroskaPatches(r: Reader): Patch[] {
  const get = (at: number) => r.u8(at);
  const header = ebmlAt(get, 0);
  if (!header || header.size < 0) return [];
  const segment = ebmlAt(get, header.data + header.size);
  if (!segment || segment.id !== EBML.segment) return [];
  const start = segment.data;
  const end = segment.size < 0 ? r.size : Math.min(r.size, start + segment.size);
  const tagsAt = new Set<number>();
  // The segment's own elements, skipping clusters by their size (an unknown size ends the walk:
  // the index, read first, still points at the tags).
  for (let at = start, i = 0; at < end && i < 1_000_000; i++) {
    const e = ebmlAt(get, at);
    if (!e || e.size < 0) break;
    if (e.id === EBML.tags) tagsAt.add(at);
    else if (e.id === EBML.seekHead && e.size <= MAX_META) {
      const buf = r.bytes(e.data, e.size);
      for (const seek of children(buf, 0, buf.length)) {
        if (seek.id !== EBML.seek) continue;
        const kids = children(buf, seek.data, seek.data + seek.size);
        const id = kids.find((k) => k.id === EBML.seekId);
        const pos = kids.find((k) => k.id === EBML.seekPosition);
        if (id && pos && uint(buf, id.data, id.size) === EBML.tags) {
          tagsAt.add(start + uint(buf, pos.data, pos.size));
        }
      }
    }
    at = e.data + e.size;
  }
  const patches: Patch[] = [];
  for (const at of tagsAt) {
    const e = ebmlAt(get, at);
    if (!e || e.id !== EBML.tags || e.size < 0 || e.size > MAX_META) continue;
    const buf = r.bytes(e.data, e.size);
    const simple = (from: number, to: number, place: boolean, depth: number) => {
      if (depth > 8) return;
      const kids = children(buf, from, to);
      const name = kids.find((k) => k.id === EBML.tagName);
      const here =
        place ||
        (!!name &&
          /location|gps|latitude|longitude|coordinates|xyz/i.test(
            buf.toString('utf8', name.data, name.data + name.size),
          ));
      for (const k of kids) {
        if (here && (k.id === EBML.tagString || k.id === EBML.tagBinary) && k.size > 0) {
          patches.push(fillAt(e.data + k.data, k.size, k.id === EBML.tagString ? 0x20 : 0));
        } else if (k.id === EBML.simpleTag) simple(k.data, k.data + k.size, here, depth + 1);
      }
    };
    for (const tag of children(buf, 0, buf.length)) {
      if (tag.id !== EBML.tag) continue;
      for (const k of children(buf, tag.data, tag.data + tag.size)) {
        if (k.id === EBML.simpleTag) simple(k.data, k.data + k.size, false, 0);
      }
    }
  }
  return patches;
}

/** An unsigned big-endian number of `n` bytes (up to 8). */
function uint(buf: Buffer, at: number, n: number): number {
  let v = 0;
  for (let i = 0; i < Math.min(n, 8); i++) v = v * 256 + (buf[at + i] ?? 0);
  return v;
}

/** The elements in buf[from..to) (known sizes only). */
function children(buf: Buffer, from: number, to: number): Element[] {
  const out: Element[] = [];
  const get = (at: number) => (at < to ? buf[at]! : -1);
  for (let at = from; at < to && out.length < 100_000;) {
    const e = ebmlAt(get, at);
    if (!e || e.size < 0 || e.data + e.size > to) break;
    out.push(e);
    at = e.data + e.size;
  }
  return out;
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
    const four = (at: number) => head.toString('latin1', at, at + 4);
    if (head[0] === 0xff && head[1] === 0xd8) patches = jpegPatches(r);
    else if (head.toString('hex', 0, 8) === '89504e470d0a1a0a') patches = pngPatches(r);
    else if (four(0) === 'RIFF' && four(8) === 'WEBP') patches = webpPatches(r);
    else if (four(0) === 'GIF8') patches = gifPatches(r);
    else if (head.toString('hex', 0, 4) === '1a45dfa3') patches = matroskaPatches(r);
    else if (four(4) === 'ftyp') {
      patches = HEIF_BRANDS.test(four(8)) ? heifPatches(r) : moviePatches(r);
    } else if (['moov', 'mdat', 'wide', 'free', 'skip'].includes(four(4))) {
      patches = moviePatches(r);
    }
  } catch {
    // A file whose layout doesn't add up says nothing we can find.
    return [];
  }
  return patches
    .filter((p) => p.at >= 0 && p.at < size && p.length > 0)
    .map((p) => (p.at + p.length > size ? trim(p, size - p.at) : p))
    .sort((a, b) => a.at - b.at);
}

const trim = (p: Patch, length: number): Patch =>
  'bytes' in p ? put(p.at, p.bytes.subarray(0, length)) : fillAt(p.at, length, p.fill);

/** Writes the patches over a stream of the file's bytes from `start`. */
export function applyPatches(source: Readable, patches: Patch[], start: number): Readable {
  let pos = start;
  // Patches are sorted by where they start; ones that ended before `pos` are passed for good.
  let first = 0;
  async function* out() {
    for await (const chunk of source) {
      const buf = Buffer.from(chunk as Buffer);
      const end = pos + buf.length;
      while (first < patches.length && patches[first]!.at + patches[first]!.length <= pos) first++;
      const here: Patch[] = [];
      for (let i = first; i < patches.length && patches[i]!.at < end; i++) here.push(patches[i]!);
      patchInto(buf, pos, here);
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
