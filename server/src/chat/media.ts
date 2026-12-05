import os from 'node:os';
import path from 'node:path';
import { whisperReady } from '../config';
import { tx } from '../db';
import type { JobDef } from '../jobs/runner';
import {
  INPUT_FORMATS,
  MAX_VIDEO_PIXELS,
  NO_METADATA,
  SandboxBroken,
  ToolFailed,
  ToolMissing,
  decryptTo,
  ffmpeg,
  outputSize,
  probe,
  readOutput,
  runTool,
  startMediaWork,
  storeFile,
  withTemp,
} from '../media/tools';
import type { Services } from '../services';
import { getMessage, parseData, touchMessages, type MessageData, type StoredVoice } from './repo';

// Two jobs (requirements §8 and §13): 'chat-media' converts chat videos to H.264/AAC MP4 with a
// poster frame; 'chat-voice' converts voice notes to AAC, then transcribes them with Whisper.
// Each has its own lane in the job queue, so a long video never keeps a voice note (or the
// light jobs) waiting. One item at a time per job, each on a private temporary copy in
// DATA_DIR/tmp (deleted afterwards whatever happens), with ffmpeg and whisper-cli as child
// processes (media/tools.ts: no shell, only PATH in their environment, under `nice`, each with a
// time limit, as the media user when the sandbox is on). The uploads are deleted once converted.

// The tools moved to media/tools.ts (Media uses them too); the tests still find them here.
export { INPUT_FORMATS, ToolFailed, ToolMissing, findTool, probe, runTool } from '../media/tools';
export type { Probe } from '../media/tools';

/** Videos. */
export const MEDIA_JOB = 'chat-media';
/** Media's photo job (media/jobs.ts; named here to keep the modules from importing each other). */
const MEDIA_PHOTOS_JOB = 'media-photos';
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
/** Converted videos fit in 1920×1080 (or 1080×1920 standing up). */
const VIDEO_LONG = 1920;
const VIDEO_SHORT = 1080;
/** Whisper's threads (the NAS has other work to do). */
const WHISPER_THREADS = Math.max(1, Math.min(4, os.availableParallelism()));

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

/** The size a video is converted to: within 1920×1080 (either way up), even, never bigger. */
export function fitVideo(width: number, height: number): { width: number; height: number } {
  const [maxW, maxH] = width >= height ? [VIDEO_LONG, VIDEO_SHORT] : [VIDEO_SHORT, VIDEO_LONG];
  const scale = Math.min(1, maxW / width, maxH / height);
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  return { width: even(width * scale), height: even(height * scale) };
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
  // Folders a stopped server left behind: only before this server's first run of any media
  // job, since other jobs' folders may be in use from then on.
  startMediaWork(s);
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
    // The sandbox can't switch users (logged by the check): everything waits for the fix.
    if (err instanceof SandboxBroken) throw err;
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
  if (item.kind === 'video') kickMediaItem(s, item.attachmentId);
}

/**
 * A chat video sent with "Also add to Media" finished (or failed): Media's photo job links its
 * files and makes the thumbnail (or marks the item failed).
 */
function kickMediaItem(s: Services, attachmentId: string): void {
  const item = s.db
    .prepare("SELECT 1 FROM media_items WHERE attachment_id = ? AND status = 'processing'")
    .get(attachmentId);
  if (item) s.jobs.kick(MEDIA_PHOTOS_JOB);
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
  // Tools get names inside the work folder (the media user can't see the folders above it).
  await withTemp(s, async (dir) => {
    const input = 'input';
    if (!(await decryptTo(s, source, path.join(dir, input)))) {
      throw new ToolFailed('The upload is gone.');
    }
    const info = await probe(s, input, dir);
    if (!info.video || !info.width || !info.height) throw new ToolFailed('No picture in it.');
    if (info.width * info.height > MAX_VIDEO_PIXELS) throw new ToolFailed('The video is too big.');
    const size = fitVideo(info.width, info.height);
    const out = 'video.mp4';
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
    const poster = 'poster.jpg';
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
    const posterAt = path.join(dir, poster);
    if (!outputSize(posterAt)) await frame('0');

    const author = m!.author_id;
    const videoId = await storeFile(s, path.join(dir, out), {
      kind: 'chat-video',
      mime: 'video/mp4',
      createdBy: author,
    });
    let posterId: string | null = null;
    try {
      posterId = await storeFile(s, posterAt, {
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
    kickMediaItem(s, attachmentId);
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
    const input = 'input';
    if (!(await decryptTo(s, source, path.join(dir, input)))) {
      throw new ToolFailed('The upload is gone.');
    }
    const out = 'voice.m4a';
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
    const fileId = await storeFile(s, path.join(dir, out), {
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
        const input = 'voice.m4a';
        if (!(await decryptTo(s, fileId, path.join(dir, input)))) return '';
        const wav = 'speech.wav';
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
          s,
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
            'out',
          ],
          { cwd: dir, timeoutMs: WHISPER_LIMIT_MS },
        );
        return cleanTranscript(
          (await readOutput(s, path.join(dir, 'out.txt'), 1024 * 1024)).toString('utf8'),
        );
      });
    } catch (err) {
      // The sandbox can't switch users: the transcript waits for the fix.
      if (err instanceof SandboxBroken) throw err;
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
