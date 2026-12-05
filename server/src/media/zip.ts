import { Readable } from 'node:stream';
import zlib from 'node:zlib';

// Zips of originals (design/briefs/MEDIA-BUILD.md "Viewing and downloading"): streamed, stored
// (photos and videos don't compress), with a Content-Length worked out before the first byte.
// Each file's CRC-32 is only known once it has been read, so entries use data descriptors (flag
// bit 3) after their bytes; names are UTF-8 (flag bit 11). Entries and offsets past 4 GB use
// ZIP64 (extra fields, 64-bit descriptor sizes, and the ZIP64 end records), smaller zips are
// plain zips, which every unzip tool opens. `planZip` is the whole layout as a pure function,
// so its sizes are tested against the bytes `zipStream` produces.

const LOCAL_SIG = 0x04034b50;
const DESCRIPTOR_SIG = 0x08074b50;
const CENTRAL_SIG = 0x02014b50;
const END_SIG = 0x06054b50;
const ZIP64_END_SIG = 0x06064b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const MAX32 = 0xffffffff;
const MAX16 = 0xffff;
/** Data descriptor follows (bit 3), names are UTF-8 (bit 11). */
const FLAGS = 0x0808;
const VERSION_ZIP64 = 45;
const VERSION_PLAIN = 20;
/** Made by Unix (3), so the permission bits below are read. */
const MADE_BY_UNIX = 3 << 8;
/** A regular file, rw-r--r--. */
const FILE_ATTRS = (0o100644 << 16) >>> 0;

export interface ZipInput {
  /** The path inside the zip ("Trip/Day 1 - Thu, Jan 27/0941 Sandy - IMG_1.HEIC"). */
  name: string;
  size: number;
  /** When it was taken, as camp time's calendar parts (zips store local time). */
  time: { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

export interface ZipEntryPlan {
  name: Buffer;
  size: number;
  /** Where its local header starts. */
  offset: number;
  /** Sizes or offset past 4 GB: ZIP64 extra fields and a 64-bit data descriptor. */
  zip64: boolean;
  dosTime: number;
  dosDate: number;
  headerLength: number;
  descriptorLength: number;
}

export interface ZipPlan {
  entries: ZipEntryPlan[];
  centralOffset: number;
  centralLength: number;
  /** The ZIP64 end records are written (many entries, or the directory past 4 GB). */
  zip64End: boolean;
  endLength: number;
  /** The whole zip's length: the Content-Length. */
  total: number;
}

function dos(t: ZipInput['time']): { dosTime: number; dosDate: number } {
  // Zips can't say anything before 1980.
  if (t.year < 1980) return { dosTime: 0, dosDate: (0 << 9) | (1 << 5) | 1 };
  return {
    dosTime: (t.hour << 11) | (t.minute << 5) | Math.floor(t.second / 2),
    dosDate: ((Math.min(t.year, 2107) - 1980) << 9) | (t.month << 5) | t.day,
  };
}

/** Where everything goes, and how long the zip is. `forceZip64` is for tests. */
export function planZip(inputs: ZipInput[], opts: { forceZip64?: boolean } = {}): ZipPlan {
  let offset = 0;
  const entries: ZipEntryPlan[] = inputs.map((input) => {
    const name = Buffer.from(input.name, 'utf8');
    if (name.length > MAX16) throw new Error('Zip entry name too long');
    const zip64 = !!opts.forceZip64 || input.size >= MAX32 || offset >= MAX32;
    const headerLength = 30 + name.length + (zip64 ? 20 : 0);
    const descriptorLength = zip64 ? 24 : 16;
    const entry: ZipEntryPlan = {
      name,
      size: input.size,
      offset,
      zip64,
      ...dos(input.time),
      headerLength,
      descriptorLength,
    };
    offset += headerLength + input.size + descriptorLength;
    return entry;
  });
  const centralOffset = offset;
  const centralLength = entries.reduce(
    (n, e) => n + 46 + e.name.length + centralExtra(e).length,
    0,
  );
  const zip64End =
    !!opts.forceZip64 ||
    entries.length >= MAX16 ||
    centralOffset >= MAX32 ||
    centralLength >= MAX32 ||
    entries.some((e) => e.zip64);
  const endLength = 22 + (zip64End ? 56 + 20 : 0);
  return {
    entries,
    centralOffset,
    centralLength,
    zip64End,
    endLength,
    total: centralOffset + centralLength + endLength,
  };
}

/** The local header: no CRC or sizes yet (they follow the bytes, in the data descriptor). */
export function localHeader(e: ZipEntryPlan): Buffer {
  const b = Buffer.alloc(e.headerLength);
  b.writeUInt32LE(LOCAL_SIG, 0);
  b.writeUInt16LE(e.zip64 ? VERSION_ZIP64 : VERSION_PLAIN, 4);
  b.writeUInt16LE(FLAGS, 6);
  b.writeUInt16LE(0, 8); // stored
  b.writeUInt16LE(e.dosTime, 10);
  b.writeUInt16LE(e.dosDate, 12);
  b.writeUInt32LE(0, 14); // CRC-32: in the descriptor
  // ZIP64: the sizes are in the extra field (zero here, in the descriptor), as 0xFFFFFFFF says.
  b.writeUInt32LE(e.zip64 ? MAX32 : 0, 18);
  b.writeUInt32LE(e.zip64 ? MAX32 : 0, 22);
  b.writeUInt16LE(e.name.length, 26);
  b.writeUInt16LE(e.zip64 ? 20 : 0, 28);
  e.name.copy(b, 30);
  if (e.zip64) {
    const x = 30 + e.name.length;
    b.writeUInt16LE(0x0001, x);
    b.writeUInt16LE(16, x + 2);
    b.writeBigUInt64LE(0n, x + 4);
    b.writeBigUInt64LE(0n, x + 12);
  }
  return b;
}

/** After the bytes: the CRC and sizes (64-bit for ZIP64 entries). */
export function dataDescriptor(e: ZipEntryPlan, crc: number): Buffer {
  const b = Buffer.alloc(e.descriptorLength);
  b.writeUInt32LE(DESCRIPTOR_SIG, 0);
  b.writeUInt32LE(crc >>> 0, 4);
  if (e.zip64) {
    b.writeBigUInt64LE(BigInt(e.size), 8);
    b.writeBigUInt64LE(BigInt(e.size), 16);
  } else {
    b.writeUInt32LE(e.size, 8);
    b.writeUInt32LE(e.size, 12);
  }
  return b;
}

/** A central entry's ZIP64 extra field: the values too big for their 32-bit places, in order. */
function centralExtra(e: ZipEntryPlan): Buffer {
  const big: bigint[] = [];
  if (e.size >= MAX32 || e.zip64) big.push(BigInt(e.size), BigInt(e.size));
  if (e.offset >= MAX32 || e.zip64) big.push(BigInt(e.offset));
  if (!big.length) return Buffer.alloc(0);
  const b = Buffer.alloc(4 + 8 * big.length);
  b.writeUInt16LE(0x0001, 0);
  b.writeUInt16LE(8 * big.length, 2);
  big.forEach((v, i) => b.writeBigUInt64LE(v, 4 + 8 * i));
  return b;
}

/** The central directory and the end records, once every CRC is known. */
export function zipEnd(plan: ZipPlan, crcs: number[]): Buffer {
  const parts: Buffer[] = [];
  plan.entries.forEach((e, i) => {
    const extra = centralExtra(e);
    const sizesBig = e.size >= MAX32 || e.zip64;
    const offsetBig = e.offset >= MAX32 || e.zip64;
    const b = Buffer.alloc(46 + e.name.length + extra.length);
    b.writeUInt32LE(CENTRAL_SIG, 0);
    b.writeUInt16LE(MADE_BY_UNIX | VERSION_ZIP64, 4);
    b.writeUInt16LE(e.zip64 ? VERSION_ZIP64 : VERSION_PLAIN, 6);
    b.writeUInt16LE(FLAGS, 8);
    b.writeUInt16LE(0, 10);
    b.writeUInt16LE(e.dosTime, 12);
    b.writeUInt16LE(e.dosDate, 14);
    b.writeUInt32LE(crcs[i]! >>> 0, 16);
    b.writeUInt32LE(sizesBig ? MAX32 : e.size, 20);
    b.writeUInt32LE(sizesBig ? MAX32 : e.size, 24);
    b.writeUInt16LE(e.name.length, 28);
    b.writeUInt16LE(extra.length, 30);
    b.writeUInt16LE(0, 32); // comment
    b.writeUInt16LE(0, 34); // disk
    b.writeUInt16LE(0, 36); // internal attributes
    b.writeUInt32LE(FILE_ATTRS, 38);
    b.writeUInt32LE(offsetBig ? MAX32 : e.offset, 42);
    e.name.copy(b, 46);
    extra.copy(b, 46 + e.name.length);
    parts.push(b);
  });
  const count = plan.entries.length;
  if (plan.zip64End) {
    const z = Buffer.alloc(56);
    z.writeUInt32LE(ZIP64_END_SIG, 0);
    z.writeBigUInt64LE(44n, 4); // the record's size after this field
    z.writeUInt16LE(MADE_BY_UNIX | VERSION_ZIP64, 12);
    z.writeUInt16LE(VERSION_ZIP64, 14);
    z.writeUInt32LE(0, 16);
    z.writeUInt32LE(0, 20);
    z.writeBigUInt64LE(BigInt(count), 24);
    z.writeBigUInt64LE(BigInt(count), 32);
    z.writeBigUInt64LE(BigInt(plan.centralLength), 40);
    z.writeBigUInt64LE(BigInt(plan.centralOffset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(ZIP64_LOCATOR_SIG, 0);
    locator.writeUInt32LE(0, 4);
    locator.writeBigUInt64LE(BigInt(plan.centralOffset + plan.centralLength), 8);
    locator.writeUInt32LE(1, 16);
    parts.push(z, locator);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_SIG, 0);
  end.writeUInt16LE(Math.min(count, MAX16), 8);
  end.writeUInt16LE(Math.min(count, MAX16), 10);
  end.writeUInt32LE(Math.min(plan.centralLength, MAX32), 12);
  end.writeUInt32LE(Math.min(plan.centralOffset, MAX32), 16);
  parts.push(end);
  return Buffer.concat(parts);
}

/**
 * The zip as a stream: each entry's header, its bytes (from `open`, a stream of exactly
 * `size` bytes, read only when its turn comes, with backpressure) and its descriptor, then the
 * directory. Fails (cutting the download short) if a file isn't the size planned.
 */
export function zipStream(
  plan: ZipPlan,
  open: (index: number) => AsyncIterable<Buffer> | null,
): Readable {
  async function* bytes(): AsyncGenerator<Buffer> {
    const crcs: number[] = [];
    for (let i = 0; i < plan.entries.length; i++) {
      const e = plan.entries[i]!;
      yield localHeader(e);
      let crc = 0;
      let got = 0;
      const source = e.size > 0 ? open(i) : null;
      if (e.size > 0 && !source) throw new Error(`Zip entry ${i} is gone`);
      if (source) {
        for await (const chunk of source) {
          got += chunk.length;
          if (got > e.size) throw new Error(`Zip entry ${i} is bigger than planned`);
          crc = zlib.crc32(chunk, crc);
          yield chunk;
        }
      }
      if (got !== e.size) throw new Error(`Zip entry ${i} is smaller than planned`);
      crcs.push(crc);
      yield dataDescriptor(e, crc);
    }
    yield zipEnd(plan, crcs);
  }
  return Readable.from(bytes(), { objectMode: false });
}

// ---- Names ----

// Control characters, characters Windows refuses, and invisible direction marks.
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001f\u007f-\u009f<>:"/\\|?*\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/**
 * One part of a path inside the zip, safe on any computer: no slashes, control characters or
 * characters Windows refuses, no leading dots (hidden files, "..") or trailing dots and spaces,
 * and not too long (the extension is kept).
 */
export function safeName(input: string, max = 120, fallback = 'file'): string {
  let name = input.normalize('NFC').replace(UNSAFE, '_').replace(/\s+/g, ' ').trim();
  name = name.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  if (!name) name = fallback;
  if ([...name].length > max) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 10 ? name.slice(dot) : '';
    name =
      [...name.slice(0, name.length - ext.length)]
        .slice(0, max - ext.length)
        .join('')
        .trim() + ext;
  }
  // Names Windows keeps for devices.
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) name = `_${name}`;
  return name;
}

/** Makes names unique within the zip (case aside): "IMG_1.jpg", "IMG_1 (2).jpg", … */
export function uniqueNames(paths: string[]): string[] {
  const used = new Set<string>();
  return paths.map((p) => {
    const slash = p.lastIndexOf('/');
    const dir = p.slice(0, slash + 1);
    const file = p.slice(slash + 1);
    const dot = file.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [file.slice(0, dot), file.slice(dot)] : [file, ''];
    let candidate = p;
    for (let n = 2; used.has(candidate.toLowerCase()); n++)
      candidate = `${dir}${stem} (${n})${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}
