import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CHAT_PHOTO_MAX_BYTES,
  UPLOAD_CHUNK_BYTES,
  type ChatMessage,
  type UploadStatus,
} from '@dg/shared';
import { DAY, HOUR, type Client, type TestApp } from './helpers';
import { JPEG, joinAsGuest } from './moneyKit';
import { runMaintenance } from '../src/maintenance';
import { gang, junkVideo, junkVoice, ok, piece, post, say, upload, type Gang } from './chatKit';

// Resumable uploads (requirements §4) and chat photos, videos and voice notes, and serving
// chat files with Range (requirements §8).

let g: Gang;
let t: TestApp;
let owner: Client;
let mari: Client;
let theo: Client;

beforeEach(async () => {
  g = await gang();
  ({ t, owner, mari, theo } = g);
});
afterEach(async () => {
  await t.close();
});

/** A "photo" bigger than one piece: a JPEG start, then random bytes. */
const bigPhoto = (size: number) =>
  Buffer.concat([JPEG.subarray(0, 4), crypto.randomBytes(size - 4)]);

const start = (c: Client, body: Record<string, unknown>) =>
  c.post<UploadStatus>('/api/uploads', { purpose: 'chat', mime: 'image/jpeg', ...body });

describe('uploads', () => {
  it('refuses a request sent for someone else (x-dg-user) as signed out', async () => {
    const me = (await mari.me())!;
    const theoId = (await theo.me())!.id;
    const body = { purpose: 'chat', mime: 'image/jpeg', size: 10 };
    // For the person signed in: fine.
    expect((await mari.post('/api/uploads', body, { 'x-dg-user': me.id })).status).toBe(201);
    // Sent for Theo after Mari signed in on this browser: refused, so nothing goes as Mari.
    const res = await mari.post<{ error: { code: string } }>('/api/uploads', body, {
      'x-dg-user': theoId,
    });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthorized');
    const sent = await mari.post(
      '/api/chat/messages',
      { clientId: 'c-x', text: 'hi' },
      {
        'x-dg-user': theoId,
      },
    );
    expect(sent.status).toBe(401);
  });

  it('takes pieces in order, says where to resume, and survives a restart', async () => {
    const bytes = bigPhoto(UPLOAD_CHUNK_BYTES + 70_000);
    const status = await ok(start(mari, { size: bytes.length }), 201);
    expect(status).toEqual({
      id: status.id,
      size: bytes.length,
      received: 0,
      chunkBytes: UPLOAD_CHUNK_BYTES,
      done: false,
    });
    const first = await piece(t, mari, status.id, 0, bytes.subarray(0, UPLOAD_CHUNK_BYTES));
    expect(first.json()).toMatchObject({ received: UPLOAD_CHUNK_BYTES, done: false });
    // The same piece again (a retry after a dropped answer) gets a 409 with where to go on.
    const again = await piece(t, mari, status.id, 0, bytes.subarray(0, UPLOAD_CHUNK_BYTES));
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({
      received: UPLOAD_CHUNK_BYTES,
      error: { code: 'conflict' },
    });
    // Only the owner sees it.
    expect((await theo.get(`/api/uploads/${status.id}`)).status).toBe(404);

    await t.restart();
    expect(await ok(mari.get<UploadStatus>(`/api/uploads/${status.id}`))).toMatchObject({
      received: UPLOAD_CHUNK_BYTES,
      done: false,
    });
    // A short piece that isn't the last is refused.
    const short = await piece(
      t,
      mari,
      status.id,
      UPLOAD_CHUNK_BYTES,
      bytes.subarray(UPLOAD_CHUNK_BYTES, UPLOAD_CHUNK_BYTES + 10),
    );
    expect(short.statusCode).toBe(400);
    const last = await piece(
      t,
      mari,
      status.id,
      UPLOAD_CHUNK_BYTES,
      bytes.subarray(UPLOAD_CHUNK_BYTES),
    );
    expect(last.json()).toMatchObject({ received: bytes.length, done: true });

    const fileId = (
      t.db.prepare('SELECT file_id FROM uploads WHERE id = ?').get(status.id) as {
        file_id: string;
      }
    ).file_id;
    expect(t.s.files.read(fileId)!.bytes.equals(bytes)).toBe(true);
    expect(
      t.s.files.readRange(fileId, 65_000, 140_000)!.equals(bytes.subarray(65_000, 140_001)),
    ).toBe(true);
    const copy = path.join(t.dir, 'copy.bin');
    expect(t.s.files.decryptToFile(fileId, copy)).toBe(true);
    expect(fs.readFileSync(copy).equals(bytes)).toBe(true);
  });

  it('checks the kind and size for each purpose', async () => {
    expect((await start(mari, { size: CHAT_PHOTO_MAX_BYTES + 1 })).status).toBe(413);
    expect((await start(mari, { mime: 'image/heic', size: 10 })).status).toBe(400);
    expect((await start(mari, { mime: 'video/quicktime', size: 50_000_000 })).status).toBe(201);
    expect((await start(mari, { purpose: 'voice', mime: 'video/mp4', size: 10 })).status).toBe(400);
    const voice = await start(mari, { purpose: 'voice', mime: 'audio/webm;codecs=opus', size: 10 });
    expect(voice.status).toBe(201);
    expect(
      (t.db.prepare('SELECT mime FROM uploads WHERE id = ?').get(voice.body.id) as { mime: string })
        .mime,
    ).toBe('audio/webm');
  });

  it('lets guests upload only while they can post', async () => {
    const jess = await joinAsGuest(t, owner, g.trip.id);
    expect((await start(jess.client, { size: 10 })).status).toBe(403);
  });
});

describe('photos, videos and voice notes in messages', () => {
  it('attaches finished photos at once and serves them with Range to people who can see them', async () => {
    const bytes = bigPhoto(300_000);
    const id = await upload(t, mari, bytes);
    const m = await say(mari, {
      text: 'Sunset',
      uploads: [{ id, caption: 'From the ridge' }],
      addToMedia: true,
    });
    expect(m.kind).toBe('media');
    expect(m.attachments).toEqual([
      expect.objectContaining({
        type: 'photo',
        status: 'ready',
        caption: 'From the ridge',
        addToMedia: true,
        width: 10,
        height: 10,
      }),
    ]);
    const url = m.attachments[0]!.file!.url;
    expect(m.attachments[0]!.file!.mime).toBe('image/jpeg');

    const whole = await theo.get(url);
    expect(whole.status).toBe(200);
    expect(whole.headers['accept-ranges']).toBe('bytes');
    expect(Number(whole.headers['content-length'])).toBe(bytes.length);
    const part = await theo.get(url, { range: 'bytes=100000-199999' });
    expect(part.status).toBe(206);
    expect(part.headers['content-range']).toBe(`bytes 100000-199999/${bytes.length}`);
    const raw = await t.app.inject({
      method: 'GET',
      url,
      headers: { ...theo.headers(), range: 'bytes=-10' },
    });
    expect(raw.rawPayload.equals(bytes.subarray(bytes.length - 10))).toBe(true);
    const mid = await t.app.inject({
      method: 'GET',
      url,
      headers: { ...theo.headers(), range: 'bytes=70000-70100' },
    });
    expect(mid.rawPayload.equals(bytes.subarray(70_000, 70_101))).toBe(true);
    expect((await theo.get(url, { range: 'bytes=999999999-' })).status).toBe(416);

    // A used upload can't go in a second message.
    expect((await post(mari, { uploads: [{ id }] })).status).toBe(409);
    // A guest outside the window, and anyone once it's unsent, get a 404.
    const jess = await joinAsGuest(t, owner, g.trip.id);
    expect((await jess.client.get(url)).status).toBe(404);
    await ok(mari.del(`/api/chat/messages/${m.id}`));
    expect((await theo.get(url)).status).toBe(404);
  });

  it('refuses unfinished uploads, other people’s, and photos that aren’t pictures', async () => {
    const open = await ok(start(mari, { size: 100 }), 201);
    expect((await post(mari, { uploads: [{ id: open.id }] })).status).toBe(409);
    const theirs = await upload(t, theo, JPEG);
    expect((await post(mari, { uploads: [{ id: theirs }] })).status).toBe(400);
    const fake = await upload(t, mari, Buffer.from('definitely not a photo'), {
      mime: 'image/png',
    });
    expect((await post(mari, { uploads: [{ id: fake }] })).status).toBe(400);
  });

  it('refuses videos and voice notes that aren’t video or sound files (a DASH manifest)', async () => {
    const mpd = Buffer.from(
      '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"><BaseURL>http://192.168.1.1/</BaseURL></MPD>',
    );
    const video = await upload(t, mari, mpd, { mime: 'video/mp4' });
    const res = await post(mari, { uploads: [{ id: video }] });
    expect(res.status).toBe(400);
    expect(t.db.prepare('SELECT count(*) AS n FROM message_attachments').get()).toEqual({ n: 0 });
    const voice = await upload(t, mari, mpd, { purpose: 'voice', mime: 'audio/webm' });
    expect(
      (await post(mari, { voice: { upload: voice, durationMs: 1000, peaks: [0.5] } })).status,
    ).toBe(400);
    // Neither upload was used up.
    expect(
      t.db.prepare('SELECT count(*) AS n FROM uploads WHERE used_at IS NOT NULL').get(),
    ).toEqual({ n: 0 });
  });

  it('queues videos and voice notes for the chat-media job', async () => {
    const runs: string[] = [];
    t.s.jobs.register({ name: 'chat-media', everyMs: HOUR, run: () => void runs.push('x') });
    t.db
      .prepare("UPDATE jobs SET next_run_at = ? WHERE name = 'chat-media'")
      .run(t.clock.now() + HOUR);
    const video = await upload(t, mari, junkVideo(5000), { mime: 'video/mp4' });
    const photo = await upload(t, mari, JPEG);
    const m = await say(mari, { uploads: [{ id: photo }, { id: video }] });
    expect(m.attachments.map((a) => [a.type, a.status, a.file])).toEqual([
      ['photo', 'ready', expect.anything()],
      ['video', 'processing', null],
    ]);
    const row = t.db
      .prepare("SELECT source_file_id FROM message_attachments WHERE type = 'video'")
      .get() as { source_file_id: string };
    expect(row.source_file_id).toBeTruthy();
    // The raw upload isn't served to anyone.
    expect((await theo.get(`/api/files/${row.source_file_id}`)).status).toBe(404);
    const job = t.db.prepare("SELECT next_run_at FROM jobs WHERE name = 'chat-media'").get() as {
      next_run_at: number;
    };
    expect(job.next_run_at).toBe(t.clock.now());

    const voice = await upload(t, theo, junkVoice(3000), {
      purpose: 'voice',
      mime: 'audio/webm',
    });
    const v = await say(theo, {
      voice: { upload: voice, durationMs: 18_000, peaks: [0.1, 0.5, 1] },
    });
    expect(v.voice).toEqual({
      status: 'processing',
      file: null,
      durationMs: 18_000,
      peaks: [0.1, 0.5, 1],
      transcript: { status: 'unavailable' },
    });
    const pushed = (await ok(mari.get<{ messages: ChatMessage[] }>('/api/chat/messages'))).messages;
    expect(pushed.at(-1)!.kind).toBe('voice');
  });

  it('throws away uploads that stopped, and finished ones nobody used', async () => {
    const stalled = await ok(start(mari, { size: UPLOAD_CHUNK_BYTES * 2 }), 201);
    await piece(t, mari, stalled.id, 0, crypto.randomBytes(UPLOAD_CHUNK_BYTES));
    const unused = await upload(t, mari, JPEG);
    const used = await upload(t, mari, JPEG);
    await say(mari, { uploads: [{ id: used }] });
    const fileOf = (id: string) =>
      (
        t.db.prepare('SELECT file_id FROM uploads WHERE id = ?').get(id) as
          { file_id: string } | undefined
      )?.file_id;
    const unusedFile = fileOf(unused)!;
    const usedFile = fileOf(used)!;
    t.clock.advance(25 * HOUR);
    runMaintenance(t.s);
    expect(fileOf(unused)).toBeUndefined();
    expect(t.s.files.row(unusedFile)).toBeUndefined();
    expect(fileOf(used)).toBeUndefined();
    expect(t.s.files.row(usedFile)).toBeDefined();
    expect(fileOf(stalled.id)).toBeDefined();
    t.clock.advance(2 * DAY);
    runMaintenance(t.s);
    expect(fileOf(stalled.id)).toBeUndefined();
  });
});
