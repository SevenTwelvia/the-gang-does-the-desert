import path from 'node:path';
import { HLS_LABELS, MEDIA_DISPLAY_PX, MEDIA_THUMB_PX } from '@dg/shared';
import type { Services } from '../services';
import type { MediaRow } from './access';
import { NotMedia, openOriginal, saveReady, type MadeFile, type Rendition } from './photos';
import {
  INPUT_FORMATS,
  MAX_VIDEO_PIXELS,
  NO_METADATA,
  ToolFailed,
  ffmpeg,
  outputSize,
  probe,
  readOutput,
  storeFile,
} from './tools';

// Uploaded videos (requirements §7, §12; design/briefs/MEDIA-BUILD.md "Processing"): checked
// and hashed like photos, then one ffmpeg run makes an HLS stream at each size up to the
// original's (360p always, then 720p and 1080p): H.264/AAC in fMP4, 6-second segments that line
// up across sizes, one file per size holding its init segment and segments by byte range, every
// metadata tag dropped. Each size's playlist is rebuilt from what ffmpeg wrote, with {{FILE}}
// where its file's address goes (hls.ts fills it in), and its real peak bandwidth. Plus a
// poster (2048 px) and a thumbnail (640 px) from half a second in.

/** One video's conversion may take this long (a 10 GB 4K video on a NAS takes a while). */
export const HLS_LIMIT_MS = 4 * 3_600_000;
const FRAME_LIMIT_MS = 5 * 60_000;
const SEGMENT_SECONDS = 6;
/** A keyframe every 2 s at every size, so the sizes' segments line up for switching. */
const KEYFRAME_SECONDS = 2;
/** Each size's bit rate ceiling (CRF picks less for easy scenes). */
const MAX_RATE: Record<number, number> = { 360: 1_000_000, 720: 3_000_000, 1080: 6_000_000 };
const DEFAULT_CODECS = 'avc1.640028,mp4a.40.2';

/** The sizes made for a video (by short side): 360 always, then each up to the original's. */
export function hlsLabels(width: number, height: number): number[] {
  const short = Math.min(width, height);
  return HLS_LABELS.filter((label, i) => i === 0 || label <= short);
}

/** A size's picture: its short side the label (never bigger than the original), both even. */
export function renditionSize(
  width: number,
  height: number,
  label: number,
): { width: number; height: number } {
  const scale = Math.min(1, label / Math.min(width, height));
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  return { width: even(width * scale), height: even(height * scale) };
}

interface Segment {
  duration: number;
  length: number;
  offset: number;
}

/**
 * Reads a size's playlist as ffmpeg wrote it (one file, byte ranges) and rebuilds it with only
 * what's needed: the init segment's and each segment's range, and {{FILE}} for the file's
 * address. Nothing from ffmpeg's text is passed on as is (the tool works on someone's upload).
 * Throws if it doesn't add up within the file's size.
 */
export function rebuildPlaylist(
  text: string,
  fileSize: number,
): { playlist: string; bandwidth: number; durationMs: number } {
  const lines = text.split('\n').map((l) => l.trim());
  const range = (v: string) => {
    const m = /^(\d+)@(\d+)$/.exec(v);
    if (!m) return null;
    return { length: Number(m[1]), offset: Number(m[2]) };
  };
  let init: { length: number; offset: number } | null = null;
  const segments: Segment[] = [];
  let duration: number | null = null;
  for (const line of lines) {
    let m: RegExpExecArray | null;
    if ((m = /^#EXT-X-MAP:.*BYTERANGE="([^"]+)"/.exec(line))) init = range(m[1]!);
    else if ((m = /^#EXTINF:([\d.]+),/.exec(line))) duration = Number(m[1]);
    else if ((m = /^#EXT-X-BYTERANGE:(\S+)$/.exec(line))) {
      const r = range(m[1]!);
      if (!r || duration === null || !(duration > 0)) throw new ToolFailed('Odd HLS playlist');
      segments.push({ ...r, duration });
      duration = null;
    }
  }
  if (!init || !segments.length) throw new ToolFailed('The HLS playlist is incomplete');
  const inFile = (r: { length: number; offset: number }) =>
    r.length > 0 && r.offset >= 0 && r.offset + r.length <= fileSize;
  if (!inFile(init) || !segments.every(inFile))
    throw new ToolFailed('HLS ranges run past the file');
  // Peak bit rate over segments (what BANDWIDTH means), with a little room.
  const peak = Math.max(...segments.map((g) => (g.length * 8) / g.duration));
  const target = Math.ceil(Math.max(...segments.map((g) => g.duration)));
  const out = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    `#EXT-X-TARGETDURATION:${target}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-INDEPENDENT-SEGMENTS',
    `#EXT-X-MAP:URI="{{FILE}}",BYTERANGE="${init.length}@${init.offset}"`,
  ];
  for (const g of segments) {
    out.push(
      `#EXTINF:${g.duration.toFixed(6)},`,
      `#EXT-X-BYTERANGE:${g.length}@${g.offset}`,
      '{{FILE}}',
    );
  }
  out.push('#EXT-X-ENDLIST', '');
  const durationMs = Math.round(segments.reduce((n, g) => n + g.duration, 0) * 1000);
  return { playlist: out.join('\n'), bandwidth: Math.ceil(peak * 1.1), durationMs };
}

/** CODECS and RESOLUTION for each size from ffmpeg's master playlist (checked, or defaults). */
export function parseMaster(
  text: string,
): Map<string, { codecs: string | null; resolution: string | null }> {
  const out = new Map<string, { codecs: string | null; resolution: string | null }>();
  const lines = text.split('\n').map((l) => l.trim());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    const uri = lines.slice(i + 1).find((l) => l && !l.startsWith('#'));
    const name = /^(\d+)\.m3u8$/.exec(uri ?? '')?.[1];
    if (!name) continue;
    const codecs = /CODECS="([A-Za-z0-9.,]{1,100})"/.exec(line)?.[1] ?? null;
    const resolution = /RESOLUTION=(\d{1,5}x\d{1,5})/.exec(line)?.[1] ?? null;
    out.set(name, { codecs, resolution });
  }
  return out;
}

export async function processVideo(s: Services, row: MediaRow, dir: string): Promise<void> {
  const opened = await openOriginal(s, row, dir, 'original');
  if (!opened) return;
  const input = 'original';
  let info;
  try {
    info = await probe(s, input, dir);
  } catch (err) {
    // ffprobe can't open it as a video container at all. One that couldn't start, took too
    // long or was killed counts as a try, like any other step.
    if (err instanceof ToolFailed && !err.transient)
      throw new NotMedia(`Not a video ffmpeg can read: ${err.message}`);
    throw err;
  }
  if (!info.video || !info.width || !info.height) throw new NotMedia('No picture in it.');
  if (info.width * info.height > MAX_VIDEO_PIXELS)
    throw new NotMedia('The video is too big to show.');
  const { width, height } = info;
  const labels = hlsLabels(width, height);
  const sizes = labels.map((label) => ({ label, ...renditionSize(width, height, label) }));

  // One run makes every size: the picture is split, scaled and encoded per size, and each
  // size's video and sound go to their own playlist and file (var_stream_map).
  const split = sizes.map((_, i) => `[s${i}]`).join('');
  const scales = sizes
    .map((z, i) => `[s${i}]scale=${z.width}:${z.height},setsar=1,format=yuv420p[v${i}]`)
    .join(';');
  const maps: string[] = [];
  const rates: string[] = [];
  sizes.forEach((z, i) => {
    maps.push('-map', `[v${i}]`);
    if (info.audio) maps.push('-map', '0:a:0');
    const rate = MAX_RATE[z.label] ?? MAX_RATE[1080]!;
    rates.push(`-maxrate:v:${i}`, String(rate), `-bufsize:v:${i}`, String(rate * 2));
  });
  const streamMap = sizes
    .map((z, i) => (info.audio ? `v:${i},a:${i},name:${z.label}` : `v:${i},name:${z.label}`))
    .join(' ');
  await ffmpeg(
    s,
    [
      ...INPUT_FORMATS,
      '-i',
      input,
      '-filter_complex',
      `[0:v:0]split=${sizes.length}${split};${scales}`,
      ...maps,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '22',
      '-profile:v',
      'high',
      ...rates,
      '-force_key_frames',
      `expr:gte(t,n_forced*${KEYFRAME_SECONDS})`,
      '-sc_threshold',
      '0',
      ...(info.audio ? ['-c:a', 'aac', '-b:a', '128k', '-ac', '2'] : []),
      ...NO_METADATA,
      '-max_muxing_queue_size',
      '4096',
      '-f',
      'hls',
      '-hls_time',
      String(SEGMENT_SECONDS),
      '-hls_playlist_type',
      'vod',
      '-hls_segment_type',
      'fmp4',
      '-hls_flags',
      'single_file+independent_segments',
      '-var_stream_map',
      streamMap,
      '-master_pl_name',
      'master.m3u8',
      '%v.m3u8',
    ],
    dir,
    HLS_LIMIT_MS,
  );

  const master = parseMaster(await readText(s, dir, 'master.m3u8'));
  const built = [];
  for (const z of sizes) {
    const file = path.join(dir, `${z.label}.m4s`);
    // Checked again when it's stored (storeFile reads only a plain file the tool made).
    const size = outputSize(file);
    if (!size) throw new ToolFailed(`The ${z.label}p stream came out empty`);
    const pl = rebuildPlaylist(await readText(s, dir, `${z.label}.m3u8`), size);
    const m = master.get(String(z.label));
    const res = /^(\d+)x(\d+)$/.exec(m?.resolution ?? '');
    built.push({
      ...z,
      width: res ? Number(res[1]) : z.width,
      height: res ? Number(res[2]) : z.height,
      codecs: m?.codecs ?? DEFAULT_CODECS,
      file,
      ...pl,
    });
  }

  await frames(s, dir, input, info.durationMs ?? 0);

  const made: MadeFile[] = [];
  const renditions: Rendition[] = [];
  const createdBy = row.uploader_id;
  try {
    for (const b of built) {
      const fileId = await storeFile(s, b.file, {
        kind: 'media-rendition',
        mime: 'video/mp4',
        createdBy,
      });
      made.push({ fileId, role: 'rendition', owned: 1 });
      renditions.push({
        label: b.label,
        width: b.width,
        height: b.height,
        bandwidth: b.bandwidth,
        codecs: b.codecs,
        fileId,
        playlist: b.playlist,
      });
    }
    made.push({
      fileId: await storeFile(s, path.join(dir, 'poster.jpg'), {
        kind: 'media-poster',
        mime: 'image/jpeg',
        createdBy,
      }),
      role: 'poster',
      owned: 1,
    });
    made.push({
      fileId: await storeFile(s, path.join(dir, 'thumb.jpg'), {
        kind: 'media-thumb',
        mime: 'image/jpeg',
        createdBy,
      }),
      role: 'thumb',
      owned: 1,
    });
  } catch (err) {
    for (const f of made) s.files.remove(f.fileId);
    throw err;
  }
  // Renditions are linked as files too (role 'rendition'), so /api/files serves them.
  saveReady(
    s,
    row.id,
    {
      width,
      height,
      durationMs: info.durationMs ?? built[0]!.durationMs,
      takenAt: info.createdAt,
      sha256: opened.sha256,
    },
    made,
    renditions,
  );
}

/** A playlist ffmpeg wrote (small: anything big here isn't one). */
async function readText(s: Services, dir: string, name: string): Promise<string> {
  return (await readOutput(s, path.join(dir, name), 4 * 1024 * 1024)).toString('utf8');
}

/** The poster (fits in 2048 px) and thumbnail (640 px), JPEG, from half a second in. */
async function frames(s: Services, dir: string, input: string, durationMs: number) {
  const fit = (px: number) =>
    `scale=w='min(${px},iw)':h='min(${px},ih)':force_original_aspect_ratio=decrease`;
  const grab = (at: string) =>
    ffmpeg(
      s,
      [
        '-ss',
        at,
        ...INPUT_FORMATS,
        '-i',
        input,
        '-filter_complex',
        `[0:v:0]split=2[a][b];[a]${fit(MEDIA_DISPLAY_PX)}[p];[b]${fit(MEDIA_THUMB_PX)}[t]`,
        '-map',
        '[p]',
        '-frames:v',
        '1',
        ...NO_METADATA,
        '-q:v',
        '3',
        '-f',
        'image2',
        'poster.jpg',
        '-map',
        '[t]',
        '-frames:v',
        '1',
        ...NO_METADATA,
        '-q:v',
        '4',
        '-f',
        'image2',
        'thumb.jpg',
      ],
      dir,
      FRAME_LIMIT_MS,
    );
  const made = () => ['poster.jpg', 'thumb.jpg'].every((n) => outputSize(path.join(dir, n)) > 0);
  // Half a second in is often better than a black first frame; very short videos: the first.
  await grab(durationMs > 600 ? '0.5' : '0');
  if (!made()) await grab('0');
  if (!made()) throw new ToolFailed('No poster frame');
}
