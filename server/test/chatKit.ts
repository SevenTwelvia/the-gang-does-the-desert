import crypto from 'node:crypto';
import { expect } from 'vitest';
import type { WebSocket } from 'ws';
import {
  UPLOAD_CHUNK_BYTES,
  type ChatChanges,
  type ChatMessage,
  type ChatState,
  type MessagePage,
  type UploadStatus,
} from '@dg/shared';
import type { Client } from './helpers';
import { type Res, type TestApp } from './helpers';
import { gang as moneyGang, type Gang } from './moneyKit';

// Shared setup for the Chat tests: the Money gang (Dustin the owner, Marisol and Theo, and
// Golden Hour, Wed, Jan 27 – Sat, Jan 30, 2027), with the clock on Tue, Jan 5, 10 AM Pacific.

export type { Gang };

/** The Money gang, starting from an empty chat (creating Golden Hour posted "… is on"). */
export async function gang(): Promise<Gang> {
  const g = await moneyGang();
  g.t.db.exec('DELETE FROM chat_search; DELETE FROM chat_posts_sent; DELETE FROM messages;');
  return g;
}

export const clientId = () => crypto.randomBytes(9).toString('base64url');

/** Sends a message (text unless the body says otherwise). */
export function post(c: Client, body: Record<string, unknown> | string) {
  const b = typeof body === 'string' ? { text: body } : body;
  return c.post<ChatMessage>('/api/chat/messages', { clientId: clientId(), ...b });
}

/** Sends a message that has to work. */
export async function say(c: Client, body: Record<string, unknown> | string): Promise<ChatMessage> {
  const res = await post(c, body);
  if (res.status !== 201) throw new Error(`send failed: ${res.status} ${res.text}`);
  return res.body;
}

export async function ok<T>(res: Promise<Res<T>> | Res<T>, status = 200): Promise<T> {
  const r = await res;
  if (r.status !== status) throw new Error(`expected ${status}, got ${r.status}: ${r.text}`);
  return r.body;
}

export const chatState = (c: Client) => ok(c.get<ChatState>('/api/chat'));
export const messages = (c: Client, query = '') =>
  ok(c.get<MessagePage>(`/api/chat/messages${query ? `?${query}` : ''}`));
export const changes = (c: Client, since: number) =>
  ok(c.get<ChatChanges>(`/api/chat/changes?since=${since}`));

/** The texts of a page, in order. */
export const texts = (page: { messages: ChatMessage[] }) => page.messages.map((m) => m.text);

/** Starts an upload and sends every piece; returns its id. */
export async function upload(
  t: TestApp,
  c: Client,
  bytes: Buffer,
  opts: { purpose?: 'chat' | 'voice'; mime?: string; pieces?: number } = {},
): Promise<string> {
  const status = await ok(
    c.post<UploadStatus>('/api/uploads', {
      purpose: opts.purpose ?? 'chat',
      mime: opts.mime ?? 'image/jpeg',
      size: bytes.length,
      width: 10,
      height: 10,
    }),
    201,
  );
  for (let at = 0; at < bytes.length; at += UPLOAD_CHUNK_BYTES) {
    const res = await piece(t, c, status.id, at, bytes.subarray(at, at + UPLOAD_CHUNK_BYTES));
    expect(res.statusCode).toBe(200);
  }
  return status.id;
}

/** Sends one piece of an upload, the way the app does. */
export const piece = (t: TestApp, c: Client, id: string, offset: number, bytes: Buffer) =>
  t.app.inject({
    method: 'PUT',
    url: `/api/uploads/${id}?offset=${offset}`,
    payload: bytes,
    headers: { ...c.headers(), 'content-type': 'application/octet-stream' },
  });

/** Someone's open app: events as they arrive, and a way to send to the server. */
export interface Socket {
  ws: WebSocket;
  events: Record<string, unknown>[];
  /** Waits for the next event of a type (or any), up to a second. */
  next: (type?: string) => Promise<Record<string, unknown>>;
  send: (m: unknown) => void;
  close: () => void;
}

export async function connect(t: TestApp, c: Client): Promise<Socket> {
  const events: Record<string, unknown>[] = [];
  let seen = 0;
  const ws = await t.app.injectWS(
    '/api/live',
    { headers: c.headers(), socket: { remoteAddress: '127.0.0.1', encrypted: false } } as never,
    {
      onInit: (socket: WebSocket) => {
        socket.on('message', (data: Buffer) => {
          events.push(JSON.parse(data.toString()) as Record<string, unknown>);
        });
      },
    },
  );
  const next = async (type?: string) => {
    for (let i = 0; i < 100; i++) {
      while (seen < events.length) {
        const e = events[seen++]!;
        if (!type || e.type === type) return e;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`no ${type ?? ''} event came`);
  };
  return {
    ws,
    events,
    next,
    send: (m) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)),
    close: () => ws.close(),
  };
}

/** A tiny real PNG (1×1). */
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
/** The start of a GIF and of an MP4 (enough for the byte checks). */
export const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(30)]);
export const MP4 = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from('ftypmp42'),
  Buffer.alloc(40),
]);

/** Bytes that start like a video (MP4) or a voice note (WebM) but aren't one: they pass the
 * byte check on sending and fail in ffmpeg. */
export const junkVideo = (size: number) =>
  Buffer.concat([MP4.subarray(0, 12), crypto.randomBytes(size)]);
export const junkVoice = (size: number) =>
  Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), crypto.randomBytes(size)]);

/** Adds a custom emoji, sticker or house GIF the way the app does. */
export const addAsset = (
  t: TestApp,
  c: Client,
  query: string,
  body: Buffer = PNG,
  type = 'image/png',
) =>
  t.app.inject({
    method: 'POST',
    url: `/api/chat/assets?${query}`,
    payload: body,
    headers: { ...c.headers(), 'content-type': type },
  });
