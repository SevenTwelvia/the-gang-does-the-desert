import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ChatMessage, ChatState, SearchResults } from '@dg/shared';
import { MEDIA_JOB, MEDIA_TRIES, VOICE_JOB, findTool, fitVideo } from '../src/chat/media';
import { eraseChatTrash } from '../src/chat/trash';
import { chatState, junkVideo, junkVoice, messages, ok, say, upload } from './chatKit';
import {
  DAY,
  MARISOL,
  THEO,
  addMember,
  makeApp,
  setupOwner,
  type Client,
  type TestApp,
} from './helpers';

// The chat-media job (requirements §8): videos converted to H.264/AAC MP4 with a poster and no
// metadata, voice notes to AAC with a Whisper transcript (a stand-in whisper-cli here), retries,
// failures, messages unsent meanwhile, and the private temporary copies. Inputs are made with
// the real ffmpeg at test time.

const FAKE_WHISPER = path.resolve(import.meta.dirname, 'fixtures/fake-whisper.mjs');
const HAVE_FFMPEG = !!findTool('ffmpeg') && !!findTool('ffprobe');
if (!HAVE_FFMPEG) {
  console.warn(
    'chatMedia tests skipped: ffmpeg and ffprobe aren’t installed (apt install ffmpeg).',
  );
}

let work: string;
let videoFile: string;
let rotated: string | null;
let voiceFile: string;

const ffmpegRun = (...args: string[]) =>
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { cwd: work });

function ffprobe(file: string) {
  const out = execFileSync('ffprobe', [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    file,
  ]).toString();
  return JSON.parse(out) as {
    format: { duration: string; tags?: Record<string, string> };
    streams: Array<{
      codec_type: string;
      codec_name: string;
      width?: number;
      height?: number;
      channels?: number;
      tags?: Record<string, string>;
      side_data_list?: unknown[];
    }>;
  };
}

beforeAll(() => {
  if (!HAVE_FFMPEG) return;
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-media-'));
  // A second of test pattern with a tone, saved like a phone would: QuickTime, with a location.
  videoFile = path.join(work, 'in.mov');
  ffmpegRun(
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=1:size=320x240:rate=10',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=1',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    '-metadata',
    'location=+34.0000-116.0000/',
    '-metadata',
    'title=Secret spot',
    '-f',
    'mov',
    videoFile,
  );
  // The same, held sideways (a phone filming upright): turned 90°.
  rotated = path.join(work, 'rotated.mov');
  try {
    ffmpegRun('-display_rotation', '90', '-i', videoFile, '-c', 'copy', rotated);
  } catch {
    rotated = null;
  }
  // A second of tone, as Chrome records voice notes (WebM/Opus).
  voiceFile = path.join(work, 'voice.webm');
  ffmpegRun(
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=1',
    '-c:a',
    'libopus',
    '-f',
    'webm',
    voiceFile,
  );
});

afterAll(() => {
  if (work) fs.rmSync(work, { recursive: true, force: true });
});

let t: TestApp;
let owner: Client;
let mari: Client;
let theo: Client;

async function start(env: Record<string, string> = {}) {
  t = await makeApp({ WHISPER_BIN: FAKE_WHISPER, WHISPER_MODEL: FAKE_WHISPER, ...env });
  owner = await setupOwner(t);
  mari = (await addMember(t, owner, MARISOL)).client;
  theo = (await addMember(t, owner, THEO)).client;
}

afterEach(async () => {
  await t?.close();
});

/** One run of each chat media job: voice notes (and transcripts), then videos. */
const runJob = async () => {
  await t.s.jobs.runNow(VOICE_JOB);
  await t.s.jobs.runNow(MEDIA_JOB);
};

async function find(c: Client, id: string): Promise<ChatMessage> {
  const m = (await messages(c)).messages.find((x) => x.id === id);
  if (!m) throw new Error(`message ${id} not found`);
  return m;
}

/** A stored file's bytes, as someone's phone downloads them. */
async function download(c: Client, url: string): Promise<{ status: number; bytes: Buffer }> {
  const res = await t.app.inject({ method: 'GET', url, headers: c.headers() });
  return { status: res.statusCode, bytes: res.rawPayload };
}

const fileExists = (id: string) => !!t.db.prepare('SELECT 1 FROM files WHERE id = ?').get(id);
const tmpEntries = () => {
  const dir = path.join(t.config.dataDir, 'tmp');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};

async function sendVideo(c: Client, file: string): Promise<ChatMessage> {
  const id = await upload(t, c, fs.readFileSync(file), { mime: 'video/quicktime' });
  return say(c, { uploads: [{ id, caption: 'Look at this' }] });
}

async function sendVoice(c: Client, bytes: Buffer, durationMs = 4000): Promise<ChatMessage> {
  const id = await upload(t, c, bytes, { purpose: 'voice', mime: 'audio/webm' });
  return say(c, { voice: { upload: id, durationMs, peaks: [0.2, 0.8, 0.4] } });
}

describe('fitting videos into 1080p', () => {
  it('keeps the shape, never grows, and keeps both sides even', () => {
    expect(fitVideo(3840, 2160)).toEqual({ width: 1920, height: 1080 });
    expect(fitVideo(2160, 3840)).toEqual({ width: 1080, height: 1920 });
    expect(fitVideo(320, 240)).toEqual({ width: 320, height: 240 });
    expect(fitVideo(1921, 1081)).toEqual({ width: 1918, height: 1080 });
    expect(fitVideo(4000, 1000)).toEqual({ width: 1920, height: 480 });
    expect(fitVideo(333, 201)).toEqual({ width: 332, height: 200 });
  });
});

describe.skipIf(!HAVE_FFMPEG)('chat videos', () => {
  it('converts a video to H.264/AAC MP4 with a poster, no metadata and no upload left', async () => {
    await start();
    const sent = await sendVideo(mari, videoFile);
    expect(sent.attachments[0]).toMatchObject({ type: 'video', status: 'processing', file: null });
    const source = (
      t.db.prepare('SELECT source_file_id FROM message_attachments').get() as {
        source_file_id: string;
      }
    ).source_file_id;

    await runJob();
    const m = await find(theo, sent.id);
    const a = m.attachments[0]!;
    expect(a).toMatchObject({
      type: 'video',
      status: 'ready',
      width: 320,
      height: 240,
      caption: 'Look at this',
    });
    expect(a.file!.mime).toBe('video/mp4');
    expect(a.poster!.mime).toBe('image/jpeg');
    expect(a.durationMs).toBeGreaterThan(800);
    expect(a.durationMs).toBeLessThan(1300);

    // Theo downloads it: a real MP4 with H.264 and AAC, and no location or title.
    const video = await download(theo, a.file!.url);
    expect(video.status).toBe(200);
    const saved = path.join(work, `${crypto.randomUUID()}.mp4`);
    fs.writeFileSync(saved, video.bytes);
    const info = ffprobe(saved);
    expect(info.streams.map((x) => x.codec_name).sort()).toEqual(['aac', 'h264']);
    const tags = JSON.stringify([info.format.tags, ...info.streams.map((x) => x.tags)]);
    expect(tags).not.toMatch(/location|34\.0000|Secret spot/i);
    const poster = await download(theo, a.poster!.url);
    expect(poster.bytes.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));

    // Seeking works (Range), and the upload itself is gone.
    const range = await t.app.inject({
      method: 'GET',
      url: a.file!.url,
      headers: { ...theo.headers(), range: 'bytes=0-99' },
    });
    expect(range.statusCode).toBe(206);
    expect(range.rawPayload.length).toBe(100);
    expect(fileExists(source)).toBe(false);
    expect(t.db.prepare('SELECT source_file_id, tries FROM message_attachments').get()).toEqual({
      source_file_id: null,
      tries: 0,
    });
    expect(
      (
        t.db
          .prepare('SELECT role FROM message_files WHERE message_id = ? ORDER BY role')
          .all(sent.id) as { role: string }[]
      ).map((r) => r.role),
    ).toEqual(['poster', 'video']);
    expect(tmpEntries()).toEqual([]);
  });

  it('turns a sideways video the way it was filmed', async () => {
    // Older ffmpeg can't make a turned test video; nothing to check then.
    if (!rotated) return;
    await start();
    const sent = await sendVideo(mari, rotated!);
    await runJob();
    const a = (await find(mari, sent.id)).attachments[0]!;
    expect([a.status, a.width, a.height]).toEqual(['ready', 240, 320]);
    const saved = path.join(work, `${crypto.randomUUID()}.mp4`);
    fs.writeFileSync(saved, (await download(mari, a.file!.url)).bytes);
    const v = ffprobe(saved).streams.find((x) => x.codec_type === 'video')!;
    expect([v.width, v.height]).toEqual([240, 320]);
  });

  it('marks a video that won’t convert as failed after three tries', async () => {
    await start();
    const sent = await sendVideo(mari, videoFile);
    // Not a video at all.
    const junk = await upload(t, mari, junkVideo(4000), { mime: 'video/mp4' });
    const bad = await say(mari, { uploads: [{ id: junk }] });
    const source = (
      t.db
        .prepare('SELECT source_file_id FROM message_attachments WHERE message_id = ?')
        .get(bad.id) as { source_file_id: string }
    ).source_file_id;

    // The good one converts; the junk fails each time and the job queue tries again later.
    await runJob();
    expect((await find(mari, sent.id)).attachments[0]!.status).toBe('ready');
    const job = () =>
      t.db.prepare('SELECT failures, last_error FROM jobs WHERE name = ?').get(MEDIA_JOB) as {
        failures: number;
        last_error: string | null;
      };
    expect(job().failures).toBe(1);
    expect((await find(mari, bad.id)).attachments[0]!.status).toBe('processing');
    for (let i = 1; i < MEDIA_TRIES; i++) await runJob();
    const failed = await find(theo, bad.id);
    expect(failed.attachments[0]).toMatchObject({ status: 'failed', file: null });
    expect(fileExists(source)).toBe(false);
    expect(job().failures).toBe(0);
    expect(tmpEntries()).toEqual([]);
  });

  it('keeps a video unsent before it converted, converts it once restored, and drops it once erased', async () => {
    await start();
    const sent = await sendVideo(mari, videoFile);
    const source = (
      t.db.prepare('SELECT source_file_id FROM message_attachments').get() as {
        source_file_id: string;
      }
    ).source_file_id;
    expect((await mari.del(`/api/chat/messages/${sent.id}`)).status).toBe(200);
    // In the trash it waits, upload and all (it may come back).
    await runJob();
    expect(fileExists(source)).toBe(true);
    expect(t.db.prepare('SELECT status, tries FROM message_attachments').get()).toEqual({
      status: 'processing',
      tries: 0,
    });
    // Undo: it converts as if nothing happened.
    expect((await mari.post(`/api/chat/messages/${sent.id}/restore`)).status).toBe(200);
    await runJob();
    const back = await find(theo, sent.id);
    expect(back.attachments[0]).toMatchObject({ status: 'ready' });
    expect(fileExists(source)).toBe(false);
    const made = (
      t.db.prepare('SELECT file_id FROM message_files WHERE message_id = ?').all(sent.id) as {
        file_id: string;
      }[]
    ).map((r) => r.file_id);
    expect(made).toHaveLength(2);

    // Unsent again and erased after 30 days: everything goes.
    expect((await mari.del(`/api/chat/messages/${sent.id}`)).status).toBe(200);
    t.clock.advance(31 * DAY);
    eraseChatTrash(t.s);
    for (const id of made) expect(fileExists(id)).toBe(false);
    expect(t.db.prepare('SELECT count(*) AS n FROM message_attachments').get()).toEqual({ n: 0 });
  });

  it('drops the upload of a video unsent and erased before it converted', async () => {
    await start();
    const sent = await sendVideo(mari, videoFile);
    const source = (
      t.db.prepare('SELECT source_file_id FROM message_attachments').get() as {
        source_file_id: string;
      }
    ).source_file_id;
    expect((await mari.del(`/api/chat/messages/${sent.id}`)).status).toBe(200);
    await runJob();
    t.clock.advance(31 * DAY);
    eraseChatTrash(t.s);
    expect(fileExists(source)).toBe(false);
    expect(t.db.prepare('SELECT count(*) AS n FROM message_files').get()).toEqual({ n: 0 });
  });

  it('never lets ffmpeg fetch what a DASH manifest posing as a video points at', async () => {
    await start();
    // A listener standing in for something on the home network.
    const asked: string[] = [];
    const lan = http.createServer((req, res) => {
      asked.push(req.url ?? '');
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => lan.listen(0, '127.0.0.1', r));
    const port = (lan.address() as net.AddressInfo).port;
    try {
      // Starts like an MP4 (so it passes the byte check), the rest is a manifest; and the
      // manifest alone, put straight in the queue as if it had got past the check.
      const mpd = `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT1S" minBufferTime="PT1S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011">
<BaseURL>http://127.0.0.1:${port}/</BaseURL>
<Period><AdaptationSet mimeType="video/mp4"><Representation id="1" bandwidth="1000"><BaseURL>dash.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>`;
      const sent = await sendVideo(mari, videoFile);
      const source = (
        t.db.prepare('SELECT source_file_id FROM message_attachments').get() as {
          source_file_id: string;
        }
      ).source_file_id;
      const manifest = t.s.files.put(
        { kind: 'upload', mime: 'video/mp4', bytes: Buffer.from(mpd), createdBy: null },
        t.clock.now(),
      );
      t.db
        .prepare('UPDATE message_attachments SET source_file_id = ? WHERE message_id = ?')
        .run(manifest, sent.id);
      t.s.files.remove(source);
      for (let i = 0; i < MEDIA_TRIES; i++) await runJob();
      expect((await find(mari, sent.id)).attachments[0]!.status).toBe('failed');
      expect(asked).toEqual([]);
    } finally {
      lan.closeAllConnections();
      await new Promise((r) => lan.close(r));
    }
  });

  it('cleans up temporary copies a stopped run left behind', async () => {
    await start();
    const left = path.join(t.config.dataDir, 'tmp', 'media-left');
    fs.mkdirSync(left, { recursive: true });
    fs.writeFileSync(path.join(left, 'input'), 'decrypted video');
    await runJob();
    expect(tmpEntries()).toEqual([]);
  });
});

describe.skipIf(!HAVE_FFMPEG)('voice notes', () => {
  it('converts a voice note to AAC with its real length, and transcribes it', async () => {
    await start();
    expect((await chatState(mari)).transcripts).toBe(true);
    const sent = await sendVoice(mari, fs.readFileSync(voiceFile), 4000);
    expect(sent.voice).toMatchObject({ status: 'processing', transcript: { status: 'pending' } });
    const source = (
      JSON.parse(
        (
          t.db.prepare('SELECT data FROM messages WHERE id = ?').get(sent.id) as {
            data: string;
          }
        ).data,
      ) as { voice: { sourceFileId: string } }
    ).voice.sourceFileId;

    await runJob();
    const m = await find(theo, sent.id);
    expect(m.voice).toMatchObject({
      status: 'ready',
      peaks: [0.2, 0.8, 0.4],
      transcript: { status: 'done', text: 'Who moved the ice chest' },
    });
    expect(m.voice!.file!.mime).toBe('audio/mp4');
    // The phone said 4 s; the file says about 1 s.
    expect(m.voice!.durationMs).toBeGreaterThan(800);
    expect(m.voice!.durationMs).toBeLessThan(1300);
    expect(fileExists(source)).toBe(false);

    const audio = await download(theo, m.voice!.file!.url);
    expect(audio.status).toBe(200);
    const saved = path.join(work, `${crypto.randomUUID()}.m4a`);
    fs.writeFileSync(saved, audio.bytes);
    const info = ffprobe(saved);
    expect(info.streams.map((x) => [x.codec_type, x.codec_name, x.channels])).toEqual([
      ['audio', 'aac', 1],
    ]);

    // Transcripts are searchable.
    const found = await ok(theo.get<SearchResults>('/api/search?q=ice%20chest&kind=chat'));
    expect(found.chat.map((r) => r.message.id)).toEqual([sent.id]);
    expect(tmpEntries()).toEqual([]);
  });

  it('leaves transcripts unavailable when Whisper is off', async () => {
    await start({ WHISPER_MODEL: 'off' });
    expect((await chatState(mari)).transcripts).toBe(false);
    const sent = await sendVoice(mari, fs.readFileSync(voiceFile));
    expect(sent.voice!.transcript).toEqual({ status: 'unavailable' });
    await runJob();
    const m = await find(mari, sent.id);
    expect(m.voice).toMatchObject({ status: 'ready', transcript: { status: 'unavailable' } });
  });

  it('leaves the transcript unavailable when Whisper went away, and the voice note plays', async () => {
    const model = path.join(work, `${crypto.randomUUID()}.bin`);
    fs.writeFileSync(model, 'model');
    await start({ WHISPER_MODEL: model });
    const sent = await sendVoice(mari, fs.readFileSync(voiceFile));
    expect(sent.voice!.transcript).toEqual({ status: 'pending' });
    fs.rmSync(model);
    await runJob();
    expect((await find(mari, sent.id)).voice).toMatchObject({
      status: 'ready',
      transcript: { status: 'unavailable' },
    });
  });

  it('keeps a transcript the sender deleted while it was being made deleted', async () => {
    await start();
    const sent = await sendVoice(mari, fs.readFileSync(voiceFile));
    expect((await mari.del(`/api/chat/messages/${sent.id}/transcript`)).status).toBe(200);
    await runJob();
    expect((await find(mari, sent.id)).voice).toMatchObject({
      status: 'ready',
      transcript: { status: 'deleted' },
    });
  });

  it('marks a voice note that won’t convert as failed after three tries', async () => {
    await start();
    const sent = await sendVoice(mari, junkVoice(3000));
    for (let i = 1; i < MEDIA_TRIES; i++) {
      await runJob();
      expect((await find(mari, sent.id)).voice!.status).toBe('processing');
    }
    await runJob();
    expect((await find(theo, sent.id)).voice).toMatchObject({
      status: 'failed',
      file: null,
      transcript: { status: 'unavailable' },
    });
    const data = JSON.parse(
      (t.db.prepare('SELECT data FROM messages WHERE id = ?').get(sent.id) as { data: string })
        .data,
    ) as { voice: { sourceFileId: string | null } };
    expect(data.voice.sourceFileId).toBeNull();
  });

  it('keeps a voice note unsent before it converted, and converts it once restored', async () => {
    await start();
    const sent = await sendVoice(mari, fs.readFileSync(voiceFile));
    await mari.del(`/api/chat/messages/${sent.id}`);
    await runJob();
    const stored = () =>
      (
        JSON.parse(
          (t.db.prepare('SELECT data FROM messages WHERE id = ?').get(sent.id) as { data: string })
            .data,
        ) as { voice?: { status: string; sourceFileId: string | null; fileId: string | null } }
      ).voice;
    const source = stored()!.sourceFileId!;
    expect(stored()).toMatchObject({ status: 'processing', fileId: null });
    expect(fileExists(source)).toBe(true);
    // Restored, it converts and plays.
    expect((await mari.post(`/api/chat/messages/${sent.id}/restore`)).status).toBe(200);
    await runJob();
    expect((await find(mari, sent.id)).voice).toMatchObject({
      status: 'ready',
      transcript: { status: 'done' },
    });
    expect(fileExists(source)).toBe(false);
    // Unsent and erased: the converted file goes too.
    const fileId = stored()!.fileId!;
    await mari.del(`/api/chat/messages/${sent.id}`);
    t.clock.advance(31 * DAY);
    eraseChatTrash(t.s);
    expect(fileExists(fileId)).toBe(false);
    expect(stored()).toBeUndefined();
  });

  it('tells open apps when a voice note is ready', async () => {
    await start();
    const before = (await chatState(theo)).rev;
    const sent = await sendVoice(mari, fs.readFileSync(voiceFile));
    await runJob();
    const after = await ok(theo.get<ChatState>('/api/chat'));
    expect(after.rev).toBeGreaterThan(before + 1);
    const changed = await ok(
      theo.get<{ messages: ChatMessage[] }>(`/api/chat/changes?since=${before + 1}`),
    );
    expect(changed.messages.map((m) => [m.id, m.voice?.status])).toEqual([[sent.id, 'ready']]);
  });
});

describe('without ffmpeg', () => {
  it('keeps videos waiting and fails voice notes after their tries', async () => {
    await start({ FFMPEG_BIN: '/nowhere/ffmpeg' });
    const video = await upload(t, mari, junkVideo(2000), { mime: 'video/mp4' });
    const v = await say(mari, { uploads: [{ id: video }] });
    const voice = await sendVoice(mari, junkVoice(2000));
    for (let i = 0; i < MEDIA_TRIES + 2; i++) await runJob();
    expect((await find(mari, voice.id)).voice!.status).toBe('failed');
    expect((await find(mari, v.id)).attachments[0]!.status).toBe('processing');
    expect(t.db.prepare('SELECT tries FROM message_attachments').get()).toEqual({ tries: 0 });
  });
});
