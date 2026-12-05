// How the message list is laid out (tested in chatLayout.test.ts): day dividers in the viewer's
// local calendar, the "New messages" line, grouping by person and minute, and the short lines
// the chat shows (late messages, typing, member counts, guest banners, one-line summaries).

import {
  compareMessages,
  formatClock,
  monthDay,
  parseMessage,
  plainText,
  type ChatMessage,
  type ChatState,
  type GuestWindow,
} from '@dg/shared/client';
import type { ShownMessage } from '../../api/chat';
import { listNames, plural } from '../../lib/format';
import { systemText } from './system';

const timeFmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const weekdayFmt = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
});
const weekdayYearFmt = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const shortDateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

/** "11:40 AM", in the viewer's own time zone. */
export const timeText = (ms: number) => timeFmt.format(ms);

/** "Jan 24". */
export const shortDateText = (ms: number) => shortDateFmt.format(ms);

/** The viewer's local calendar day, as a sortable key. */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function daysApart(a: string, b: string): number {
  const ms = (k: string) => Date.UTC(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10));
  return Math.round((ms(b) - ms(a)) / 86_400_000);
}

/** "Fri, Jan 28" (with the year when it isn't this year). */
export function dateText(ms: number, now: number): string {
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  return (sameYear ? weekdayFmt : weekdayYearFmt).format(ms);
}

/** "Today · Fri, Jan 28", "Yesterday · Thu, Jan 27", "Wed, Jan 26". */
export function dayLabel(ms: number, now: number): string {
  const apart = daysApart(dayKey(ms), dayKey(now));
  const date = dateText(ms, now);
  if (apart === 0) return `Today · ${date}`;
  if (apart === 1) return `Yesterday · ${date}`;
  return date;
}

/** "Fri, Jan 28 · 1:15 PM", for pins, bookmarks and a thread's first message. */
export function whenText(ms: number, now: number): string {
  return `${dateText(ms, now)} · ${timeText(ms)}`;
}

/** "Written offline at 12:58 PM · arrived 2:09 PM" (with the day when it arrived on another). */
export function lateText(m: Pick<ChatMessage, 'writtenAt' | 'createdAt'>): string {
  const sameDay = dayKey(m.writtenAt) === dayKey(m.createdAt);
  const arrived = sameDay
    ? timeText(m.createdAt)
    : `${shortDateFmt.format(m.createdAt)}, ${timeText(m.createdAt)}`;
  return `Written offline at ${timeText(m.writtenAt)} · arrived ${arrived}`;
}

export type Row =
  | { type: 'day'; key: string; label: string }
  | { type: 'new'; key: string }
  | {
      type: 'msg';
      key: string;
      shown: ShownMessage;
      /** The first of a run by one person in one minute: shows their name and the time. */
      head: boolean;
      /** The last of the run. */
      tail: boolean;
    };

function sameGroup(a: ChatMessage, b: ChatMessage): boolean {
  return (
    a.kind !== 'system' &&
    b.kind !== 'system' &&
    a.author !== null &&
    a.author.id === b.author?.id &&
    timeText(a.writtenAt) === timeText(b.writtenAt) &&
    dayKey(a.writtenAt) === dayKey(b.writtenAt)
  );
}

/**
 * The first message that arrived after the read point, not counting your own: "New messages"
 * goes above it. Arrival order (seq) decides, so a late message still counts as new.
 */
export function firstUnread(
  list: readonly ShownMessage[],
  readSeq: number,
  meId: string,
): string | null {
  const hit = list.find(
    ({ m, pending }) => !pending && m.seq > readSeq && m.author?.id !== meId && m.deleted === null,
  );
  return hit?.m.id ?? null;
}

/**
 * How far the chat can be marked read, given the messages that have been on screen (by id).
 * The read point is one arrival number (seq) while the list is in written order, so a late
 * message (written long ago, arrived last) sits high up with the highest seq: marking read up
 * to it would skip everything below it that hasn't been seen. So the read point stops just
 * before the first unread message (by arrival) that hasn't been on screen, and never goes past
 * the newest one that has. With more to load below (`hasAfter`), it also stays at or below the
 * last loaded message's seq: messages not loaded yet usually arrived after it. 0: nothing to mark.
 */
export function readUpTo(
  list: readonly ShownMessage[],
  opts: { readSeq: number; seen: ReadonlySet<string>; meId: string; hasAfter: boolean },
): number {
  let seenMax = 0;
  let unseen = Infinity;
  let last = 0;
  for (const { m, pending } of list) {
    if (pending) continue;
    last = m.seq;
    if (opts.seen.has(m.id)) seenMax = Math.max(seenMax, m.seq);
    else if (m.seq > opts.readSeq && m.author?.id !== opts.meId && m.deleted === null) {
      unseen = Math.min(unseen, m.seq);
    }
  }
  let target = Math.min(seenMax, unseen - 1);
  if (opts.hasAfter) target = Math.min(target, last);
  return target > opts.readSeq ? target : 0;
}

/**
 * Messages from other people that showed up in the list since it was last laid out (`known`):
 * candidates for "1 earlier message arrived". Not an older page loaded by scrolling up: while
 * there's more to load above, a message arriving live is only merged in at or below the top of
 * the loaded stretch (api/chat.ts mergeIntoWindow), so anything new above that top (`top.first`
 * before the change) came with the page.
 */
export function newArrivals(
  list: readonly ShownMessage[],
  opts: {
    known: ReadonlySet<string>;
    top: { first: ChatMessage | undefined; hasBefore: boolean };
    meId: string;
  },
): ShownMessage[] {
  const { first, hasBefore } = opts.top;
  return list.filter(
    ({ m, pending }) =>
      !pending &&
      !opts.known.has(m.id) &&
      m.author !== null &&
      m.author.id !== opts.meId &&
      !(hasBefore && first !== undefined && compareMessages(m, first) < 0),
  );
}

/** The rows of the message list, top to bottom. */
export function buildRows(
  list: readonly ShownMessage[],
  opts: { readSeq: number | null; meId: string; now: number },
): Row[] {
  const rows: Row[] = [];
  const unreadId = opts.readSeq === null ? null : firstUnread(list, opts.readSeq, opts.meId);
  let lastDay = '';
  let prev: Extract<Row, { type: 'msg' }> | null = null;
  for (const shown of list) {
    const m = shown.m;
    const day = dayKey(m.writtenAt);
    let broken = false;
    if (day !== lastDay) {
      rows.push({ type: 'day', key: `day-${day}`, label: dayLabel(m.writtenAt, opts.now) });
      lastDay = day;
      broken = true;
    }
    if (m.id === unreadId) {
      rows.push({ type: 'new', key: 'new' });
      broken = true;
    }
    const head = broken || !prev || !sameGroup(prev.shown.m, m);
    if (prev && head) prev.tail = true;
    const row: Extract<Row, { type: 'msg' }> = {
      type: 'msg',
      key: m.clientId ? `c-${m.clientId}` : m.id,
      shown,
      head,
      tail: true,
    };
    if (prev && !head) prev.tail = false;
    rows.push(row);
    prev = row;
  }
  return rows;
}

/** The viewer's own newest message that the server has: "Seen by N" goes under it. */
export function seenTarget(list: readonly ShownMessage[], meId: string): string | null {
  for (let i = list.length - 1; i >= 0; i--) {
    const { m, pending } = list[i]!;
    if (!pending && m.author?.id === meId && m.deleted === null) return m.id;
  }
  return null;
}

/** "Sandy is typing…", "Sandy and Chef are typing…", "Several people are typing…". */
export function typingText(names: readonly string[]): string {
  if (!names.length) return '';
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  return 'Several people are typing…';
}

/** "16 members + 1 guest". */
export function memberCountText(s: Pick<ChatState, 'memberCount' | 'guestCount'>): string {
  const members = plural(s.memberCount, 'member');
  return s.guestCount ? `${members} + ${plural(s.guestCount, 'guest')}` : members;
}

/** The drop overlay's second line: whether dropped photos and videos also go to Media. */
export function dropNote(addToMedia: boolean): string {
  return addToMedia
    ? 'Photos and videos also go to Media · switch that off in the + menu'
    : 'Chat only · Also add to Media is off';
}

/** "Jan 9 – Feb 6": from the RSVP (local date) to the window's last day (camp date). */
export function windowDates(w: Pick<GuestWindow, 'from' | 'lastDay'>): string {
  return `${shortDateFmt.format(w.from)} – ${monthDay(w.lastDay)}`;
}

/**
 * The guest banner: for members, "Jess (guest) can see the chat Jan 9 – Feb 6" ("Jess and Sam
 * (guests) can see the chat…"); for a guest, "You can see the chat Jan 9 – Feb 6".
 */
export function guestBanner(
  s: Pick<ChatState, 'guestWindows' | 'isGuest'>,
): { who: string; rest: string } | null {
  const windows = s.guestWindows.filter((w) => w.going);
  if (!windows.length) return null;
  const dates = [...new Set(windows.map(windowDates))];
  if (s.isGuest) return { who: 'You', rest: `can see the chat ${dates.join(', ')}` };
  const names = [...new Set(windows.map((w) => w.person.nickname))];
  const who = `${listNames(names)} (${names.length === 1 ? 'guest' : 'guests'})`;
  return { who, rest: dates.length === 1 ? `can see the chat ${dates[0]}` : 'can see the chat' };
}

/** A photo, a video, or several: "Photo", "3 photos", "2 photos and a video". */
function mediaSummary(m: ChatMessage): string {
  const photos = m.attachments.filter((a) => a.type === 'photo').length;
  const videos = m.attachments.length - photos;
  const part = (n: number, one: string) =>
    n === 0 ? null : n === 1 ? one : `${n} ${one.toLowerCase()}s`;
  const parts = [part(photos, 'Photo'), part(videos, 'Video')].filter(Boolean) as string[];
  const text = parts.length === 2 ? `${parts[0]} and ${parts[1]!.toLowerCase()}` : parts[0];
  const caption = m.text || m.attachments.find((a) => a.caption)?.caption;
  return [text ?? 'Photo', caption].filter(Boolean).join(' · ');
}

/**
 * One line for a message: its text without formatting, or what it is ("Voice note · 0:18",
 * "GIF · Tumbleweed", "Poll: Ceremony start time Sat?"). Used by quotes, pins and bookmarks.
 */
export function messageSummary(m: ChatMessage, meId: string | null = null): string {
  if (m.deleted === 'removed') return 'Removed by admin';
  if (m.deleted) return 'Message deleted';
  const text = () => plainText(parseMessage(m.text)).replace(/\s+/g, ' ').trim();
  switch (m.kind) {
    case 'media':
      return mediaSummary(m);
    case 'voice':
      return `Voice note · ${formatClock(m.voice?.durationMs ?? 0)}`;
    case 'gif':
      return m.gif?.title ? `GIF · ${m.gif.title}` : 'GIF';
    case 'sticker':
      return m.sticker?.name ? `Sticker · ${m.sticker.name}` : 'Sticker';
    case 'poll':
      return `Poll: ${m.poll?.question ?? ''}`;
    case 'location':
      return m.location?.active ? 'Sharing live location' : 'Shared live location';
    case 'system':
      return m.system ? systemText(m.system, meId) : text();
    default:
      // A Media item shared to the chat, with no words of its own.
      if (m.media && !text()) {
        const kind = m.media.type === 'video' ? 'Video' : 'Photo';
        return m.media.caption.trim() ? `${kind} · ${m.media.caption.trim()}` : kind;
      }
      return text();
  }
}

/** "Rattler, 11:40 AM": each message's name for screen readers. */
export function messageLabel(m: ChatMessage, meId: string): string {
  const who = m.author ? (m.author.id === meId ? 'You' : m.author.nickname) : 'Automatic post';
  return `${who}, ${timeText(m.writtenAt)}`;
}
