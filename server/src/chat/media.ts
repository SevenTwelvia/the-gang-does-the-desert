import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UPLOAD_CHUNK_BYTES } from '@dg/shared';
import { whisperReady } from '../config';
import { tx } from '../db';
import type { JobDef } from '../jobs/runner';
import type { Services } from '../services';
import { getMessage, parseData, touchMessages, type MessageData, type StoredVoice } from './repo';

// Two jobs (requirements §8 and §13): 'chat-media' converts chat videos to H.264/AAC MP4 with a
// poster frame; 'chat-voice' converts voice notes to AAC, then transcribes them with Whisper.
// Each has its own lane in the job queue, so a long video never keeps a voice note (or the
// light jobs) waiting. One item at a time per job, each on a private temporary copy in
// DATA_DIR/tmp (deleted afterwards whatever happens), with ffmpeg and whisper-cli as child
// processes: no shell, only PATH in their environment, under `nice`, each with a time limit.
// The uploads are deleted once converted.

/** Videos. */
export const MEDIA_JOB = 'chat-media';
/** Voice notes and their transcripts. */
export const VOICE_JOB = 'chat-voice';
/** The safety net: the job runs this often even when nothing kicks it. */
export const MEDIA_EVERY_MS = 3 * 60_000;
/** A video or voice note that fails this many times is marked failed. */
export const MEDIA_TRIES = 3;
/** One run stops starting new items after this long (the next run carries on). */
const RUN_BUDGET_MS = 5 * 60_000;

const VIDEO_LIMIT_MS = 30 * 60_000;
const VOICE_LIMIT_MS = 2 * 60_000;
const WHISPER_LIMIT_MS = 5 * 60_000;
const PROBE_LIMIT_MS = 60_000;
/** Converted videos fit in 1920×1080 (or 1080×1920 standing up). */
const VIDEO_LONG = 1920;
const VIDEO_SHORT = 1080;
/** Whisper's threads (the NAS has other work to do). */
const WHISPER_THREADS = Math.max(1, Math.min(4, os.availableParallelism()));
const TMP_PREFIX = 'media-';

/** The videos job's definition, for registerJobs. */
export function mediaJob(s: Services): JobDef {
  return {
    name: MEDIA_JOB,
    everyMs: MEDIA_EVERY_MS,
    // A long video can take a while; the job queue shouldn't call that a failure.
    timeoutMs: VIDEO_LIMIT_MS + 15 * 60_000,
    firstDelayMs: 30_000,
    lane: 'video',
    run: () => runChatMedia(s, 'video'),
  };
}

/** The voice notes job's definition, for registerJobs. */
export function voiceJob(s: Services): JobDef {
  return {
    name: VOICE_JOB,
    everyMs: MEDIA_EVERY_MS,
    timeoutMs: RUN_BUDGET_MS + VOICE_LIMIT_MS + WHISPER_LIMIT_MS + 5 * 60_000,
    firstDelayMs: 30_000,
    lane: 'voice',
    run: () => runChatMedia(s, 'voice'),
  };
}

// ---- Child processes ----

/** ffmpeg (or another tool) isn't installed where the settings say. */
export class ToolMissing extends Error {}

/** A tool ran but failed (or took too long); `stderr` is the end of what it printed. */
export class ToolFailed extends Error {
  constructor(
    message: string,
    readonly stderr = '',
  ) {
    super(message);
  }
}

const STDERR_KEEP = 2048;
const STDOUT_MAX = 1024 * 1024;

/** The full path of a program (as given, or found on PATH), or null when it isn't there. */
export function findTool(bin: string): string | null {
  const canRun = (p: string) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  if (bin.includes('/')) return canRun(bin) ? path.resolve(bin) : null;
  for (const dir of (process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin').split(path.delimiter)) {
    if (dir && canRun(path.join(dir, bin))) return path.join(dir, bin);
  }
  return null;
}

let niceBin: string | null | undefined;

/**
 * Runs a tool with an argument list (never a shell), only PATH in its environment, in `cwd`,
 * under `nice -n 10` when there is one, and kills it after `timeoutMs`.
 */
export function runTool(
  bin: string,
  args: string[],
  opts: { cwd: string; timeoutMs: number },
): Promise<{ stdout: string; stderr: string }> {
  const exe = findTool(bin);
  if (!exe) return Promise.reject(new ToolMissing(`${bin} isn’t installed`));
  if (niceBin === undefined) niceBin = findTool('nice');
  const [cmd, argv] = niceBin ? [niceBin, ['-n', '10', exe, ...args]] : [exe, args];
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, argv, {
      cwd: opts.cwd,
      env: { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin' },
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (d: Buffer) => {
      if (stdout.length < STDOUT_MAX) stdout += d.toString();
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-STDERR_KEEP);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, opts.timeoutMs);
    timer.unref();
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new ToolFailed(`${path.basename(exe)}: ${err.message}`, stderr));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const name = path.basename(exe);
      if (timedOut) reject(new ToolFailed(`${name} took too long`, stderr));
      else if (code !== 0) {
        reject(new ToolFailed(`${name} stopped (${signal ?? `exit ${code}`})`, stderr));
      } else resolve({ stdout, stderr });
    });
  });
}

/** A private temporary folder in DATA_DIR/tmp, deleted afterwards whatever happens. */
async function withTemp<T>(s: Services, fn: (dir: string) => Promise<T>): Promise<T> {
  const root = path.join(s.config.dataDir, 'tmp');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = fs.mkdtempSync(path.join(root, TMP_PREFIX));
  fs.chmodSync(dir, 0o700);
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Folders left behind by a run the server didn't finish (it stopped mid-way). */
function clearLeftovers(s: Services): void {
  const root = path.join(s.config.dataDir, 'tmp');
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return;
  }
  for (const n of names) {
    if (n.startsWith(TMP_PREFIX)) fs.rmSync(path.join(root, n), { recursive: true, force: true });
  }
}

// ---- ffprobe and ffmpeg ----

export interface Probe {
  /** As shown (rotation applied). */
  width: number | null;
  height: number | null;
  durationMs: number | null;
  rotation: number;
  video: boolean;
  audio: boolean;
  /** The container's metadata tags (tests check they're gone). */
  tags: Record<string, string>;
}

interface ProbeJson {
  format?: { duration?: string; tags?: Record<string, string> };
  streams?: Array<{
    codec_type?: string;
    width?: number;
    height?: number;
    duration?: string;
    tags?: Record<string, string>;
    side_data_list?: Array<{ rotation?: number }>;
  }>;
}

/**
 * What ffmpeg and ffprobe may open: plain video and sound containers, from local files only.
 * Without it an "upload" could be a DASH manifest or playlist that makes ffmpeg fetch addresses
 * on the home network (requirements §12). The protocol list alone doesn't stop DASH; the format
 * list does, before anything is fetched.
 */
export const INPUT_FORMATS = [
  '-format_whitelist',
  'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts,ogg,mp3,aac,wav,flac',
  '-protocol_whitelist',
  'file',
];

export async function probe(s: Services, file: string, cwd: string): Promise<Probe> {
  const { stdout } = await runTool(
    s.config.ffprobeBin,
    [
      '-v',
      'error',
      ...INPUT_FORMATS,
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      file,
    ],
    { cwd, timeoutMs: PROBE_LIMIT_MS },
  );
  let j: ProbeJson;
  try {
    j = JSON.parse(stdout) as ProbeJson;
  } catch {
    throw new ToolFailed('ffprobe said something unreadable');
  }
  const streams = j.streams ?? [];
  const v = streams.find((x) => x.codec_type === 'video');
  const a = streams.find((x) => x.codec_type === 'audio');
  const rotation = (() => {
    const side = v?.side_data_list?.find((d) => typeof d.rotation === 'number')?.rotation;
    const tag = Number(v?.tags?.rotate ?? 0);
    return Math.round(Number(side ?? tag) || 0);
  })();
  const sideways = Math.abs(rotation) % 180 === 90;
  const seconds = Number(j.format?.duration ?? v?.duration ?? a?.duration ?? NaN);
  return {
    width: v?.width ? (sideways ? v.height! : v.width) : null,
    height: v?.height ? (sideways ? v.width! : v.height) : null,
    durationMs: Number.isFinite(seconds) ? Math.round(seconds * 1000) : null,
    rotation,
    video: !!v,
    audio: !!a,
    tags: j.format?.tags ?? {},
  };
}

/** The size a video is converted to: within 1920×1080 (either way up), even, never bigger. */
export function fitVideo(width: number, height: number): { width: number; height: number } {
  const [maxW, maxH] = width >= height ? [VIDEO_LONG, VIDEO_SHORT] : [VIDEO_SHORT, VIDEO_LONG];
  const scale = Math.min(1, maxW / width, maxH / height);
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  return { width: even(width * scale), height: even(height * scale) };
}

const FFMPEG_START = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y'];
/** No location, dates, device names or chapters in what we make. */
const NO_METADATA = ['-map_metadata', '-1', '-map_chapters', '-1'];

function ffmpeg(s: Services, args: string[], cwd: string, timeoutMs: number) {
  return runTool(s.config.ffmpegBin, [...FFMPEG_START, ...args], { cwd, timeoutMs });
}

/** Stores a file from disk encrypted, a piece at a time (videos can be big). */
function storeFile(
  s: Services,
  file: string,
  args: { kind: string; mime: string; createdBy: string | null },
): string {
  const size = fs.statSync(file).size;
  if (!size) throw new ToolFailed(`${path.basename(file)} came out empty`);
  const f = s.files.beginPieces();
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(UPLOAD_CHUNK_BYTES);
      for (let at = 0; at < size; at += UPLOAD_CHUNK_BYTES) {
        const n = fs.readSync(fd, buf, 0, Math.min(UPLOAD_CHUNK_BYTES, size - at), at);
        s.files.writePiece({ ...f, size }, at, buf.subarray(0, n));
      }
    } finally {
      fs.closeSync(fd);
    }
    s.files.finishPieces(f, { ...args, size }, s.now());
  } catch (err) {
    s.files.discardPieces(f.fileId);
    throw err;
  }
  return f.fileId;
}

// ---- What's waiting ----

type Item =
  | { kind: 'voice'; messageId: string }
  | { kind: 'transcript'; messageId: string }
  | { kind: 'video'; messageId: string; attachmentId: string };

/**
 * Voice notes first (they're short and people wait to hear them), then transcripts, then videos.
 * Messages in the trash wait: they may be restored (then the job is kicked again), and erasing
 * them after 30 days drops their uploads.
 */
function nextItem(s: Services, which: MediaWork): Item | null {
  if (which === 'video') return nextVideo(s);
  const voice = s.db
    .prepare(
      `SELECT id FROM messages WHERE kind = 'voice' AND deleted IS NULL
         AND json_extract(data, '$.voice.status') = 'processing'
       ORDER BY coalesce(json_extract(data, '$.voice.tries'), 0), seq LIMIT 1`,
    )
    .get() as { id: string } | undefined;
  if (voice) return { kind: 'voice', messageId: voice.id };
  const transcript = s.db
    .prepare(
      `SELECT id FROM messages WHERE kind = 'voice' AND deleted IS NULL
         AND json_extract(data, '$.voice.status') = 'ready'
         AND json_extract(data, '$.voice.transcript.status') = 'pending'
       ORDER BY seq LIMIT 1`,
    )
    .get() as { id: string } | undefined;
  if (transcript) return { kind: 'transcript', messageId: transcript.id };
  return null;
}

function nextVideo(s: Services): Item | null {
  const video = s.db
    .prepare(
      `SELECT a.id, a.message_id FROM message_attachments a JOIN messages m ON m.id = a.message_id
       WHERE a.type = 'video' AND a.status = 'processing' AND m.deleted IS NULL
       ORDER BY a.tries, m.seq, a.position LIMIT 1`,
    )
    .get() as { id: string; message_id: string } | undefined;
  if (video) return { kind: 'video', messageId: video.message_id, attachmentId: video.id };
  return null;
}

/** A voice note as stored, with the job's count of tries. */
type JobVoice = StoredVoice & { tries?: number };

/** Changes a voice note's stored details inside a transaction (read fresh, so nothing's lost). */
function updateVoice(
  s: Services,
  messageId: string,
  fn: (v: JobVoice) => JobVoice | null,
): boolean {
  const m = getMessage(s.db, messageId);
  if (!m) return false;
  const data = parseData(m.data) as MessageData & { voice?: JobVoice };
  if (!data.voice) return false;
  const next = fn(data.voice);
  if (!next) return false;
  data.voice = next;
  s.db.prepare('UPDATE messages SET data = ? WHERE id = ?').run(JSON.stringify(data), messageId);
  return true;
}

type Trashable = { deleted: string | null; erased_at: number | null } | undefined;
/** Erased (or never there): its media will never be shown. */
const missing = (m: Trashable) => !m || m.erased_at !== null;
/** In the 30-day trash: it may come back, so its upload stays until it's erased. */
const trashed = (m: Trashable) => !!m && m.deleted !== null;

// ---- The jobs ----

/** What a job converts: videos, or voice notes and their transcripts. */
export type MediaWork = 'video' | 'voice';

const running = new WeakMap<Services, Map<MediaWork, Promise<void>>>();
const cleared = new WeakSet<Services>();
const warnedMissing = new WeakSet<Services>();

/**
 * The 'chat-media' (videos) and 'chat-voice' (voice notes, then transcripts) jobs: convert
 * what's waiting, one item at a time, until nothing is left or the run has gone on for a while.
 * The two run side by side. A failed item counts a try and fails the run, so the job queue tries
 * again after a wait; after MEDIA_TRIES it's marked failed. Without ffmpeg, videos wait (it's
 * logged once) and voice notes fail after their tries.
 */
export function runChatMedia(s: Services, which: MediaWork): Promise<void> {
  let runs = running.get(s);
  if (!runs) running.set(s, (runs = new Map()));
  const busy = runs.get(which);
  if (busy) return busy;
  // Folders a stopped server left behind: only before this server's first run, since the
  // other job's folder may be in use from then on.
  if (!cleared.has(s)) {
    cleared.add(s);
    clearLeftovers(s);
  }
  const mine = runs;
  const run = (async () => {
    const started = Date.now();
    for (;;) {
      const item = nextItem(s, which);
      if (!item) return;
      await processItem(s, item);
      if (Date.now() - started > RUN_BUDGET_MS) return;
    }
  })().finally(() => mine.delete(which));
  runs.set(which, run);
  return run;
}

async function processItem(s: Services, item: Item): Promise<void> {
  try {
    if (item.kind === 'voice') await convertVoice(s, item.messageId);
    else if (item.kind === 'video') await convertVideo(s, item.messageId, item.attachmentId);
    else await transcribe(s, item.messageId);
  } catch (err) {
    const stderr = err instanceof ToolFailed ? err.stderr : '';
    if (err instanceof ToolMissing) {
      if (!warnedMissing.has(s)) {
        warnedMissing.add(s);
        s.log.error(
          { ffmpeg: s.config.ffmpegBin, ffprobe: s.config.ffprobeBin },
          'Chat videos and voice notes need ffmpeg and ffprobe, which aren’t installed (set FFMPEG_BIN). Videos wait until they are.',
        );
      }
      // Videos wait for ffmpeg; voice notes count the try (they can be recorded again).
      if (item.kind === 'video') throw err;
    }
    const tries = countTry(s, item);
    s.log.warn(
      { item: item.kind, message: item.messageId, tries, err: (err as Error).message, stderr },
      'Chat media conversion failed',
    );
    if (tries < MEDIA_TRIES) throw err;
    markFailed(s, item);
  }
}

function countTry(s: Services, item: Item): number {
  return tx(s.db, () => {
    if (item.kind === 'video') {
      s.db
        .prepare('UPDATE message_attachments SET tries = tries + 1 WHERE id = ?')
        .run(item.attachmentId);
      const row = s.db
        .prepare('SELECT tries FROM message_attachments WHERE id = ?')
        .get(item.attachmentId) as { tries: number } | undefined;
      return row?.tries ?? MEDIA_TRIES;
    }
    let tries = MEDIA_TRIES;
    updateVoice(s, item.messageId, (v) => {
      tries = (v.tries ?? 0) + 1;
      return { ...v, tries };
    });
    return tries;
  });
}

/** Gives up on an item: "This video couldn't be converted", or a voice note that failed. */
function markFailed(s: Services, item: Item): void {
  const dropped = tx(s.db, () => {
    if (item.kind === 'video') {
      const a = s.db
        .prepare('SELECT source_file_id FROM message_attachments WHERE id = ?')
        .get(item.attachmentId) as { source_file_id: string | null } | undefined;
      s.db
        .prepare(
          "UPDATE message_attachments SET status = 'failed', source_file_id = NULL WHERE id = ?",
        )
        .run(item.attachmentId);
      return a?.source_file_id ?? null;
    }
    let source: string | null = null;
    updateVoice(s, item.messageId, (v) => {
      source = v.sourceFileId;
      const transcript =
        v.transcript.status === 'pending' ? { status: 'unavailable' as const } : v.transcript;
      return { ...v, status: 'failed', sourceFileId: null, transcript };
    });
    return source;
  });
  if (dropped) s.files.remove(dropped);
  touchMessages(s, [item.messageId]);
}

async function convertVideo(s: Services, messageId: string, attachmentId: string): Promise<void> {
  const row = () =>
    s.db.prepare('SELECT * FROM message_attachments WHERE id = ?').get(attachmentId) as
      { source_file_id: string | null; status: string } | undefined;
  const a = row();
  if (!a || a.status !== 'processing') return;
  const m = getMessage(s.db, messageId);
  // Erased while it waited: nobody will see it, so the upload goes.
  if (missing(m) || !a.source_file_id) {
    markFailed(s, { kind: 'video', messageId, attachmentId });
    return;
  }
  // In the trash: it waits (restoring it kicks the job again).
  if (trashed(m)) return;
  const source = a.source_file_id;
  await withTemp(s, async (dir) => {
    const input = path.join(dir, 'input');
    if (!s.files.decryptToFile(source, input)) throw new ToolFailed('The upload is gone.');
    const info = await probe(s, input, dir);
    if (!info.video || !info.width || !info.height) throw new ToolFailed('No picture in it.');
    const size = fitVideo(info.width, info.height);
    const out = path.join(dir, 'video.mp4');
    // ffmpeg turns the picture the way the phone meant it (autorotate), then scales it.
    await ffmpeg(
      s,
      [
        ...INPUT_FORMATS,
        '-i',
        input,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-vf',
        `scale=${size.width}:${size.height},setsar=1,format=yuv420p`,
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '23',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        ...NO_METADATA,
        '-movflags',
        '+faststart',
        '-max_muxing_queue_size',
        '1024',
        '-f',
        'mp4',
        out,
      ],
      dir,
      VIDEO_LIMIT_MS,
    );
    const done = await probe(s, out, dir);
    const poster = path.join(dir, 'poster.jpg');
    const frame = (at: string) =>
      ffmpeg(
        s,
        [
          '-ss',
          at,
          ...INPUT_FORMATS,
          '-i',
          out,
          '-frames:v',
          '1',
          ...NO_METADATA,
          '-q:v',
          '3',
          '-f',
          'image2',
          poster,
        ],
        dir,
        VOICE_LIMIT_MS,
      );
    // A frame half a second in (often better than a black first frame), or the first.
    await frame((done.durationMs ?? 0) > 600 ? '0.5' : '0');
    if (!fs.existsSync(poster) || !fs.statSync(poster).size) await frame('0');

    const author = m!.author_id;
    const videoId = storeFile(s, out, { kind: 'chat-video', mime: 'video/mp4', createdBy: author });
    let posterId: string | null = null;
    try {
      posterId = storeFile(s, poster, {
        kind: 'chat-poster',
        mime: 'image/jpeg',
        createdBy: author,
      });
    } catch {
      // A video without a poster still plays.
    }
    const saved = tx(s.db, () => {
      const now = row();
      // Saved even for a message in the trash: restoring it brings the video back, and
      // erasing it drops the files linked here.
      if (!now || now.status !== 'processing' || missing(getMessage(s.db, messageId))) {
        return false;
      }
      s.db
        .prepare(
          `UPDATE message_attachments SET status = 'ready', file_id = ?, poster_file_id = ?,
             source_file_id = NULL, width = ?, height = ?, duration_ms = ? WHERE id = ?`,
        )
        .run(
          videoId,
          posterId,
          done.width ?? size.width,
          done.height ?? size.height,
          done.durationMs ?? info.durationMs,
          attachmentId,
        );
      const link = s.db.prepare(
        'INSERT INTO message_files (file_id, message_id, role, attachment_id) VALUES (?, ?, ?, ?)',
      );
      link.run(videoId, messageId, 'video', attachmentId);
      if (posterId) link.run(posterId, messageId, 'poster', attachmentId);
      s.files.remove(source);
      return true;
    });
    if (!saved) {
      // Erased while it was converting: drop what was made, and the upload.
      s.files.remove(videoId);
      if (posterId) s.files.remove(posterId);
      if (row()?.status === 'processing') markFailed(s, { kind: 'video', messageId, attachmentId });
      return;
    }
    touchMessages(s, [messageId]);
  });
}

async function convertVoice(s: Services, messageId: string): Promise<void> {
  const m = getMessage(s.db, messageId);
  const voice = m ? (parseData(m.data).voice as JobVoice | undefined) : undefined;
  if (!voice || voice.status !== 'processing') return;
  if (missing(m) || !voice.sourceFileId) {
    markFailed(s, { kind: 'voice', messageId });
    return;
  }
  if (trashed(m)) return;
  const source = voice.sourceFileId;
  await withTemp(s, async (dir) => {
    const input = path.join(dir, 'input');
    if (!s.files.decryptToFile(source, input)) throw new ToolFailed('The upload is gone.');
    const out = path.join(dir, 'voice.m4a');
    await ffmpeg(
      s,
      [
        ...INPUT_FORMATS,
        '-i',
        input,
        '-map',
        '0:a:0',
        '-vn',
        '-ac',
        '1',
        '-c:a',
        'aac',
        '-b:a',
        '64k',
        ...NO_METADATA,
        '-movflags',
        '+faststart',
        '-f',
        'mp4',
        out,
      ],
      dir,
      VOICE_LIMIT_MS,
    );
    const info = await probe(s, out, dir);
    if (!info.audio || !info.durationMs) throw new ToolFailed('No sound in it.');
    const fileId = storeFile(s, out, {
      kind: 'chat-voice',
      mime: 'audio/mp4',
      createdBy: m!.author_id,
    });
    const transcribing = whisperReady(s.config);
    const saved = tx(s.db, () => {
      if (missing(getMessage(s.db, messageId))) return false;
      const ok = updateVoice(s, messageId, (v) => {
        if (v.status !== 'processing') return null;
        const rest = { ...v };
        delete rest.tries;
        const transcript =
          v.transcript.status === 'pending' && !transcribing
            ? { status: 'unavailable' as const }
            : v.transcript;
        return {
          ...rest,
          status: 'ready',
          fileId,
          sourceFileId: null,
          durationMs: info.durationMs!,
          transcript,
        };
      });
      if (!ok) return false;
      s.db
        .prepare(
          "INSERT INTO message_files (file_id, message_id, role, attachment_id) VALUES (?, ?, 'voice', NULL)",
        )
        .run(fileId, messageId);
      s.files.remove(source);
      return true;
    });
    if (!saved) {
      s.files.remove(fileId);
      const now = getMessage(s.db, messageId);
      if (now && parseData(now.data).voice?.status === 'processing') {
        markFailed(s, { kind: 'voice', messageId });
      }
      return;
    }
    touchMessages(s, [messageId]);
  });
}

/** Whisper's markers for silence and sounds, which aren't words. */
const NOT_SPEECH = /\[(?:BLANK_AUDIO|MUSIC|NOISE|SILENCE|INAUDIBLE|[A-Z _]+)\]|\((?:[a-z ]+)\)/g;

/** What whisper-cli wrote, as one tidy paragraph. */
export function cleanTranscript(text: string): string {
  return text.replace(NOT_SPEECH, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Makes a voice note's transcript with Whisper. Anything that goes wrong (no Whisper, nothing
 * heard, a crash) leaves it "unavailable"; the voice note itself is fine either way.
 */
async function transcribe(s: Services, messageId: string): Promise<void> {
  const m = getMessage(s.db, messageId);
  const voice = m ? parseData(m.data).voice : undefined;
  if (!voice || voice.status !== 'ready' || voice.transcript.status !== 'pending') return;
  let text = '';
  // A voice note in the trash waits for its transcript (nextItem skips it).
  if (trashed(m)) return;
  if (whisperReady(s.config) && !missing(m) && voice.fileId) {
    const fileId = voice.fileId;
    try {
      text = await withTemp(s, async (dir) => {
        const input = path.join(dir, 'voice.m4a');
        if (!s.files.decryptToFile(fileId, input)) return '';
        const wav = path.join(dir, 'speech.wav');
        await ffmpeg(
          s,
          [
            ...INPUT_FORMATS,
            '-i',
            input,
            '-ar',
            '16000',
            '-ac',
            '1',
            '-c:a',
            'pcm_s16le',
            '-f',
            'wav',
            wav,
          ],
          dir,
          VOICE_LIMIT_MS,
        );
        await runTool(
          s.config.whisperBin!,
          [
            '-m',
            s.config.whisperModel!,
            '-f',
            wav,
            '-l',
            'en',
            '-t',
            String(WHISPER_THREADS),
            '-nt',
            '-np',
            '-otxt',
            '-of',
            path.join(dir, 'out'),
          ],
          { cwd: dir, timeoutMs: WHISPER_LIMIT_MS },
        );
        return cleanTranscript(fs.readFileSync(path.join(dir, 'out.txt'), 'utf8'));
      });
    } catch (err) {
      s.log.warn(
        {
          message: messageId,
          err: (err as Error).message,
          stderr: err instanceof ToolFailed ? err.stderr : '',
        },
        'Voice note transcript failed',
      );
      text = '';
    }
  }
  const saved = tx(s.db, () =>
    updateVoice(s, messageId, (v) => {
      // The sender may have deleted it meanwhile.
      if (v.transcript.status !== 'pending') return null;
      return {
        ...v,
        transcript: text ? { status: 'done', text } : { status: 'unavailable' },
      };
    }),
  );
  if (saved) touchMessages(s, [messageId]);
}
