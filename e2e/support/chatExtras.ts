import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, type FileChooser, type Locator, type Page } from '@playwright/test';
import { callApi } from './trips';

/** Chrome's stand-in camera and microphone (a test pattern and a beep), with no prompt. */
export const FAKE_MEDIA_ARGS = [
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
];

/** Where an MP4's location tag points: the off-ramp (as a phone would write it). */
export const VIDEO_LOCATION = '+34.8461-116.3209/';

export interface ChatFiles {
  dir: string;
  /** A short H.264/AAC video with a location tag, as a phone records it. */
  video: string;
  /** A small animated GIF, for House GIFs. */
  gif: string;
  remove(): void;
}

/** Makes the test files with ffmpeg in a temporary folder. */
export function makeChatFiles(): ChatFiles {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-chat-files-'));
  const video = path.join(dir, 'dust-wall.mp4');
  const gif = path.join(dir, 'dust-devil.gif');
  const ffmpeg = process.env.FFMPEG_BIN ?? 'ffmpeg';
  // Long enough that its conversion is seen ("Processing…"), small enough to be quick.
  execFileSync(ffmpeg, [
    ...['-hide_banner', '-loglevel', 'error', '-y'],
    ...['-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=30'],
    ...['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100'],
    ...['-t', '6', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'],
    ...['-c:a', 'aac', '-metadata', `location=${VIDEO_LOCATION}`],
    ...['-metadata', 'title=Dust wall', video],
  ]);
  execFileSync(ffmpeg, [
    ...['-hide_banner', '-loglevel', 'error', '-y'],
    ...['-f', 'lavfi', '-i', 'testsrc=size=96x72:rate=5', '-t', '1', gif],
  ]);
  return { dir, video, gif, remove: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** A media file's tags (format and streams), as ffprobe reads them, all keys lowercased. */
export function mediaTags(file: string): Record<string, string> {
  const out = execFileSync(process.env.FFPROBE_BIN ?? 'ffprobe', [
    ...['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
  ]).toString();
  const info = JSON.parse(out) as {
    format?: { tags?: Record<string, string> };
    streams?: { tags?: Record<string, string> }[];
  };
  const tags: Record<string, string> = {};
  for (const t of [info.format?.tags, ...(info.streams ?? []).map((s) => s.tags)]) {
    for (const [k, v] of Object.entries(t ?? {})) tags[k.toLowerCase()] = v;
  }
  return tags;
}

/** Downloads a file the app serves (as whoever is signed in on this page) to a path. */
export async function download(page: Page, url: string, to: string): Promise<string> {
  const res = await page.request.get(url);
  expect(res.status(), url).toBe(200);
  fs.writeFileSync(to, await res.body());
  return to;
}

/** Posts a chat message through the API (for tests about other things). Returns its id. */
export async function say(
  page: Page,
  text: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const m = await callApi<{ id: string }>(page, 'POST', '/api/chat/messages', {
    clientId: randomUUID(),
    text,
    ...extra,
  });
  return m.id;
}

/** The chat's message list. */
export function chatLog(page: Page): Locator {
  return page.getByRole('log', { name: 'Messages in The Gang' });
}

/** A message in the chat (an article named "<who>, <time>"), found by what it shows. */
export function chatMessage(page: Page, has: string | RegExp): Locator {
  return chatLog(page).getByRole('article').filter({ hasText: has });
}

/** Opens the chat and waits for its messages. */
export async function openChat(page: Page, at?: string): Promise<void> {
  await page.goto(at ? `/chat?m=${encodeURIComponent(at)}` : '/chat');
  await expect(chatLog(page)).toBeVisible();
}

/** The message box (a combobox: it suggests people to @mention). */
export function messageBox(page: Page, name = 'Message The Gang'): Locator {
  return page.getByRole('combobox', { name });
}

/** Opens the message box's + menu. */
export async function openAttachMenu(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Attach a photo, video, poll or live location' }).click();
  const menu = page.getByRole('group', { name: 'Attach' });
  await expect(menu).toBeVisible();
  return menu;
}

/** Clicks a button that opens the file picker, and picks these files. */
export async function chooseFiles(
  page: Page,
  button: Locator,
  files: Parameters<FileChooser['setFiles']>[0],
): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await button.click();
  await (await chooser).setFiles(files);
}

/** A toast (its text is also in a screen-reader announcement, so find it by its role). */
export function toast(page: Page, text: string | RegExp): Locator {
  return page.getByRole('status').filter({ hasText: text });
}

/** Opens a message's actions from its time line (the visible way in on phones). */
export async function openActions(message: Locator): Promise<Locator> {
  await message.getByRole('button', { name: /Options for this message$/ }).click();
  const sheet = message.page().getByRole('dialog', { name: 'Message' });
  await expect(sheet).toBeVisible();
  return sheet;
}
