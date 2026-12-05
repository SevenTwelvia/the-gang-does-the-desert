import zlib from 'node:zlib';
import { locationPatches } from '../src/media/location';

// Files that say where they were taken, built byte by byte (no exiftool or ImageMagick in CI),
// laid out the way real tools write them, for server/src/media/location.ts's tests.

/** The position written in these files' XMP and text. */
export const LAT = '34.123456';
export const LON = '-116.567812';

/** XMP as a DJI drone writes it, plus IPTC's place name and a few fields that must stay. */
export const DJI_XMP = Buffer.from(
  '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF ' +
    'xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
    '<rdf:Description rdf:about="" xmlns:drone-dji="http://www.dji.com/drone-dji/1.0/" ' +
    'xmlns:Iptc4xmpCore="http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/" ' +
    'xmlns:exif="http://ns.adobe.com/exif/1.0/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" ' +
    'xmlns:tiff="http://ns.adobe.com/tiff/1.0/" ' +
    `drone-dji:GpsLatitude="+${LAT}" drone-dji:GpsLongtitude="${LON}" ` +
    'drone-dji:AbsoluteAltitude="+812.50" drone-dji:RelativeAltitude="+30.10" ' +
    `tiff:Make="DJI" photoshop:City='Joshua Tree'>` +
    '<Iptc4xmpCore:Location>Secret Spot</Iptc4xmpCore:Location>' +
    `<exif:GPSLatitude>34,7.4074N</exif:GPSLatitude>` +
    '<Iptc4xmpCore:LocationCreated><rdf:Bag><rdf:li>' +
    '<Iptc4xmpCore:Sublocation>Hidden Valley</Iptc4xmpCore:Sublocation>' +
    '</rdf:li></rdf:Bag></Iptc4xmpCore:LocationCreated>' +
    '<!-- <exif:GPSLatitude> in a comment --><dc:title>Golden hour</dc:title>' +
    '</rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>',
  'latin1',
);

/** What must be gone from a file after blanking. */
export const PLACES = [
  LAT,
  LON,
  '34,7.4074N',
  'Secret Spot',
  'Joshua Tree',
  'Hidden Valley',
  '812.50',
];
/** What must stay. */
export const KEPT = ['DJI', 'RelativeAltitude="+30.10"', 'Golden hour'];

/** The bytes after blanking (and the patches' count). */
export function blanked(file: Buffer): { bytes: Buffer; patches: number } {
  const patches = locationPatches((a, b) => file.subarray(a, b + 1), file.length);
  const out = Buffer.from(file);
  for (const p of patches) {
    if ('bytes' in p) p.bytes.copy(out, p.at);
    else out.fill(p.fill, p.at, p.at + p.length);
  }
  return { bytes: out, patches: patches.length };
}

// ---- JPEG ----

/** A JPEG segment. */
const segment = (marker: number, data: Buffer) => {
  const h = Buffer.from([0xff, marker, 0, 0]);
  h.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([h, data]);
};

/** A JPEG with an XMP segment right after its start. */
export function jpegWithXmp(jpeg: Buffer, xmp: Buffer): Buffer {
  const app1 = segment(0xe1, Buffer.concat([Buffer.from('http://ns.adobe.com/xap/1.0/\0'), xmp]));
  return Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]);
}

/** IPTC-IIM datasets as Lightroom writes them, with the places in PLACES and a caption. */
export const IIM_DATASETS: Array<[record: number, dataset: number, value: string]> = [
  [1, 90, '\x1b%G'],
  [2, 0, '\0\x04'],
  [2, 5, 'Golden hour'],
  [2, 90, 'Joshua Tree'],
  [2, 92, 'Hidden Valley'],
  [2, 95, 'California'],
  [2, 100, 'USA'],
  [2, 101, 'United States'],
  [2, 27, 'Secret Spot'],
  [2, 120, 'Sunset at camp'],
];

/** Photoshop image resource (8BIM): its id, an odd-length name (padded) and data (padded). */
function resource(id: number, data: Buffer, name = ''): Buffer {
  const head = Buffer.alloc(6);
  head.write('8BIM', 0, 'latin1');
  head.writeUInt16BE(id, 4);
  const pascal = Buffer.concat([Buffer.from([name.length]), Buffer.from(name, 'latin1')]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  return Buffer.concat([
    head,
    pascal,
    Buffer.alloc(pascal.length % 2),
    size,
    data,
    Buffer.alloc(data.length % 2),
  ]);
}

/**
 * A JPEG with an APP13 (Photoshop 3.0) segment right after its start: a resolution resource, the
 * IPTC-IIM block (these datasets), and XMP as a resource (0x0424).
 */
export function jpegWithIptc(jpeg: Buffer, datasets = IIM_DATASETS, xmp = DJI_XMP): Buffer {
  const iim = Buffer.concat(
    datasets.map(([record, dataset, value]) => {
      const v = Buffer.from(value, 'latin1');
      const h = Buffer.from([0x1c, record, dataset, 0, 0]);
      h.writeUInt16BE(v.length, 3);
      return Buffer.concat([h, v]);
    }),
  );
  const app13 = segment(
    0xed,
    Buffer.concat([
      Buffer.from('Photoshop 3.0\0', 'latin1'),
      resource(0x03ed, Buffer.alloc(16, 1), 'Res'),
      resource(0x0404, iim),
      resource(0x0424, xmp),
    ]),
  );
  return Buffer.concat([jpeg.subarray(0, 2), app13, jpeg.subarray(2)]);
}

/** The IPTC-IIM datasets of a JPEG made by `jpegWithIptc`. */
export function iimDatasets(jpeg: Buffer): Array<[number, number, string]> {
  const id = Buffer.from('Photoshop 3.0\0', 'latin1');
  const seg = jpeg.indexOf(id);
  // The resolution resource (8BIM, id, "Res" padded, size, 16 bytes), then the IIM's header.
  let p = seg + id.length + 6 + 4 + 4 + 16 + 6 + 2 + 4;
  const end = p + jpeg.readUInt32BE(p - 4);
  const out: Array<[number, number, string]> = [];
  while (p < end && jpeg[p] === 0x1c) {
    const len = jpeg.readUInt16BE(p + 3);
    out.push([jpeg[p + 1]!, jpeg[p + 2]!, jpeg.toString('latin1', p + 5, p + 5 + len)]);
    p += 5 + len;
  }
  return out;
}

/** The TIFF structure of a JPEG's EXIF segment. */
export function exifTiff(jpeg: Buffer): Buffer {
  let at = 2;
  while (at + 4 < jpeg.length) {
    const len = jpeg.readUInt16BE(at + 2);
    if (jpeg[at + 1] === 0xe1 && jpeg.toString('latin1', at + 4, at + 10) === 'Exif\0\0') {
      return jpeg.subarray(at + 10, at + 2 + len);
    }
    at += 2 + len;
  }
  throw new Error('No EXIF');
}

/**
 * A multi-picture JPEG (MPF, like a phone's depth or gain map): the picture, then a second one
 * (a copy of it unless given), which carries its own EXIF GPS. `copies`: how many of the MPF
 * index's entries point at the second picture.
 */
export function multiPicture(jpeg: Buffer, second = jpeg, copies = 1): Buffer {
  const entries = 1 + copies;
  // MPF: "MPF\0", then a big-endian TIFF header, one IFD holding the MP entries (16 bytes each).
  const tiff = Buffer.alloc(8 + 2 + 12 + 4 + 16 * entries);
  tiff.write('MM\0*', 0, 'latin1');
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(1, 8);
  tiff.writeUInt16BE(0xb002, 10);
  tiff.writeUInt16BE(7, 12);
  tiff.writeUInt32BE(16 * entries, 14);
  tiff.writeUInt32BE(26, 18);
  const app2 = segment(0xe2, Buffer.concat([Buffer.from('MPF\0', 'latin1'), tiff]));
  const first = Buffer.concat([jpeg.subarray(0, 2), app2, jpeg.subarray(2)]);
  // The other entries: the second picture's size and offset, counted from the MPF TIFF header
  // (after SOI, the APP2 header and "MPF\0"); the entries start 26 bytes into the TIFF.
  const tiffAt = 2 + 4 + 4;
  for (let k = 1; k <= copies; k++) {
    first.writeUInt32BE(second.length, tiffAt + 26 + 16 * k + 4);
    first.writeUInt32BE(first.length - tiffAt, tiffAt + 26 + 16 * k + 8);
  }
  return Buffer.concat([first, second]);
}

// ---- PNG ----

export function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])));
  return Buffer.concat([head, data, crc]);
}

/** A PNG's chunks: type, data and whether the CRC matches. */
export function pngChunks(png: Buffer): Array<{ type: string; data: Buffer; crcOk: boolean }> {
  const out = [];
  for (let at = 8; at + 12 <= png.length;) {
    const len = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + len);
    const crcOk = zlib.crc32(png.subarray(at + 4, at + 8 + len)) === png.readUInt32BE(at + 8 + len);
    out.push({ type, data, crcOk });
    at += 12 + len;
  }
  return out;
}

/**
 * A 2×2 PNG laid out as ImageMagick writes one converted from a GPS-tagged photo: the XMP as a
 * compressed "Raw profile type xmp" before the picture, then the EXIF (eXIf) and its fields as
 * text chunks after it; plus an uncompressed and a compressed iTXt XMP (other tools' way).
 */
export function imagemagickPng(tiff: Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const pixels = zlib.deflateSync(Buffer.from([0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 9, 9, 9]));
  const text = (kw: string, value: string) => Buffer.from(`${kw}\0${value}`, 'latin1');
  const hex = DJI_XMP.toString('hex').replace(/(.{72})/g, '$1\n');
  const rawProfile = `\nxmp\n${String(DJI_XMP.length).padStart(8)}\n${hex}\n`;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', ihdr),
    pngChunk(
      'zTXt',
      Buffer.concat([Buffer.from('Raw profile type xmp\0\0'), zlib.deflateSync(rawProfile)]),
    ),
    pngChunk('iTXt', Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\0\0\0\0'), DJI_XMP])),
    pngChunk('IDAT', pixels),
    pngChunk('eXIf', tiff),
    pngChunk('tEXt', text('exif:GPSLatitude', '34/1,7/1,2222/50')),
    pngChunk('tEXt', text('exif:GPSLongitudeRef', 'W')),
    pngChunk('tEXt', text('xmp:GPSLongitude', `116,34.06872W`)),
    pngChunk('tEXt', text('exif:Make', 'TestCam')),
    pngChunk(
      'iTXt',
      Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\x01\0\0\0'), zlib.deflateSync(DJI_XMP)]),
    ),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- GIF ----

/** A GIF with an XMP application extension ("XMP DataXMP" and its magic trailer). */
export function gifWithXmp(gif: Buffer, xmp: Buffer): Buffer {
  const packed = gif[10]!;
  const head = 13 + (packed & 0x80 ? 3 * 2 ** ((packed & 7) + 1) : 0);
  const trailer = Buffer.alloc(258);
  trailer[0] = 1;
  for (let i = 1; i < 256; i++) trailer[i] = 256 - i;
  const ext = Buffer.concat([
    Buffer.from([0x21, 0xff, 11]),
    Buffer.from('XMP DataXMP', 'latin1'),
    xmp,
    trailer,
  ]);
  return Buffer.concat([gif.subarray(0, head), ext, gif.subarray(head)]);
}

// ---- MP4 ----

/** An ISO box. */
export function box(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
}

/** A full box (version and flags first). */
export function fullBox(type: string, version: number, ...parts: Buffer[]): Buffer {
  return box(type, Buffer.from([version, 0, 0, 0]), ...parts);
}

const u32s = (...values: number[]) => {
  const out = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => out.writeUInt32BE(v, i * 4));
  return out;
};

/**
 * A track whose samples are all `size` bytes, `perChunk` to a chunk, in chunks at `chunks`
 * (handler and sample format: a subtitle track's by default). `chapters`: the ids its tref/chap
 * names as chapter tracks.
 */
export function sampleTrack(args: {
  id?: number;
  handler?: string;
  format?: string;
  size: number;
  count: number;
  perChunk: number;
  chunks: number[];
  chapters?: number[];
}): Buffer {
  const { id = 1, handler = 'sbtl', format = 'tx3g', size, count, perChunk, chunks } = args;
  // tkhd v0: times (8 bytes), then the track id.
  const tkhd = fullBox('tkhd', 0, u32s(0, 0, id), Buffer.alloc(72));
  const hdlr = fullBox('hdlr', 0, u32s(0), Buffer.from(handler, 'latin1'), Buffer.alloc(13));
  const stsd = fullBox('stsd', 0, u32s(1), box(format, Buffer.alloc(8)));
  const stbl = box(
    'stbl',
    stsd,
    fullBox('stsz', 0, u32s(size, count)),
    fullBox('stsc', 0, u32s(1, 1, perChunk, 1)),
    fullBox('stco', 0, u32s(chunks.length, ...chunks)),
  );
  const tref = args.chapters ? [box('tref', box('chap', u32s(...args.chapters)))] : [];
  return box('trak', tkhd, ...tref, box('mdia', hdlr, box('minf', stbl)));
}

/** A `udta` box with an iTunes-style location (meta/ilst/©xyz), as ffmpeg writes it. */
export function itunesLocation(): Buffer {
  const zero4 = Buffer.alloc(4);
  const hdlr = box(
    'hdlr',
    zero4,
    zero4,
    Buffer.from('mdir', 'latin1'),
    Buffer.alloc(12),
    Buffer.from([0]),
  );
  const value = Buffer.from(`+${LAT}${LON}/`, 'latin1');
  const data = box('data', Buffer.from([0, 0, 0, 1]), zero4, value);
  return box('udta', box('meta', zero4, hdlr, box('ilst', box('\xa9xyz', data))));
}

/**
 * A big file made on demand, without holding it: zeros, with `pieces` (each at its position)
 * written over them. `counted`: the bytes read from it so far.
 */
export function sparseFile(size: number, pieces: Array<[at: number, bytes: Buffer]>) {
  const sorted = [...pieces].sort((a, b) => a[0] - b[0]);
  const counted = { bytes: 0 };
  const read = (start: number, end: number) => {
    const last = Math.min(end, size - 1);
    const out = Buffer.alloc(Math.max(0, last - start + 1));
    counted.bytes += out.length;
    for (const [at, bytes] of sorted) {
      if (at > last) break;
      if (at + bytes.length <= start) continue;
      const from = Math.max(at, start);
      bytes.copy(out, from - start, from - at, Math.min(at + bytes.length, last + 1) - at);
    }
    return out;
  };
  return { read, size, counted };
}

/**
 * An MP4 (its moov last, as ffmpeg writes without faststart) with an iTunes-style location
 * (udta/meta/ilst/©xyz, no keys box) and XMP in a top-level uuid box after it.
 */
export function mp4WithPlaces(mp4: Buffer): Buffer {
  let at = 0;
  let moov = -1;
  while (at + 8 <= mp4.length) {
    if (mp4.toString('latin1', at + 4, at + 8) === 'moov') moov = at;
    at += mp4.readUInt32BE(at);
  }
  if (moov < 0 || moov + mp4.readUInt32BE(moov) !== mp4.length) throw new Error('moov not last');
  const zero4 = Buffer.alloc(4);
  const hdlr = box(
    'hdlr',
    zero4,
    zero4,
    Buffer.from('mdir', 'latin1'),
    Buffer.alloc(12),
    Buffer.from([0]),
  );
  const value = Buffer.from(`+${LAT}${LON}/`, 'latin1');
  const data = box('data', Buffer.from([0, 0, 0, 1]), zero4, value);
  const ilst = box('ilst', box('\xa9xyz', data));
  const udta = box('udta', box('meta', zero4, hdlr, ilst));
  const newMoov = Buffer.concat([mp4.subarray(moov), udta]);
  newMoov.writeUInt32BE(newMoov.length, 0);
  const uuid = box(
    'uuid',
    Buffer.from('be7acfcb97a942e89c71999491e3afac', 'hex'),
    Buffer.from(DJI_XMP),
  );
  return Buffer.concat([mp4.subarray(0, moov), newMoov, uuid]);
}
