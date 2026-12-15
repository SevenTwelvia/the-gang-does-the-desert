// Chat (requirements §8): the shapes the server sends, the limits both sides check, and the
// text rules (formatting, mentions, links) as pure functions, so the app and the server agree.
// No zod here: the web app imports this through @dg/shared/client.

import type { PersonLite } from './trips';
import type { ChatMediaRef, MediaSearchHit } from './media';
import type { PrizeSearchHit, Reign } from './prizes';
import { FORBIDDEN_CHARS, charCount, cleanLine } from './text';

// ---- Limits ----

/** Characters in one message (emoji count once). */
export const MESSAGE_MAX = 4000;
/** Characters in a thread, pin, or bookmark title. */
export const TITLE_MAX = 80;
/** Photos and videos in one message. */
export const ATTACHMENTS_MAX = 10;
/** Chat photos are resized on the phone to this many pixels on the long side. */
export const CHAT_PHOTO_MAX_PX = 2000;
export const CHAT_PHOTO_MAX_BYTES = 8 * 1024 * 1024;
/** Chat videos (bigger ones belong in Media). */
export const CHAT_VIDEO_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** Voice notes: up to 5 minutes (requirements §8). */
export const VOICE_MAX_MS = 5 * 60_000;
export const VOICE_MAX_BYTES = 20 * 1024 * 1024;
/** Waveform bars stored with a voice note (each 0–1). */
export const VOICE_PEAKS = 48;
/** Resumable uploads arrive in pieces of this size (a multiple of the file store's 64 KiB). */
export const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;
/** An unfinished upload is thrown away after this long without a new piece. */
export const UPLOAD_IDLE_HOURS = 48;

export const POLL_QUESTION_MAX = 200;
export const POLL_OPTION_MAX = 80;
export const POLL_OPTIONS_MIN = 2;
export const POLL_OPTIONS_MAX = 10;

/** Custom emoji shortcodes, e.g. :tumbleweed:. */
export const EMOJI_NAME_PATTERN = /^[a-z0-9_]{2,32}$/;
export const ASSET_NAME_MAX = 40;
export const EMOJI_MAX_PX = 128;
export const STICKER_MAX_PX = 512;
export const EMOJI_MAX_BYTES = 256 * 1024;
export const STICKER_MAX_BYTES = 1024 * 1024;
/** House GIFs as MP4, which phones stream. */
export const HOUSE_GIF_MAX_BYTES = 100 * 1024 * 1024;
/** House GIFs as GIF or WebP: phones unpack every frame into memory, so these stay smaller. */
export const HOUSE_GIF_IMAGE_MAX_BYTES = 25 * 1024 * 1024;

/** A message that reached the server this long after it was written shows "arrived …". */
export const LATE_MS = 2 * 60_000;
/** How far back a late message may claim it was written; older claims count as now. */
export const LATE_MAX_MS = 7 * 24 * 3_600_000;
/** Messages per page when scrolling. */
export const MESSAGES_PAGE = 50;
/** The pin banner shows the newest this many pins, one at a time. */
export const PIN_BANNER_COUNT = 3;
/** "Typing…" disappears this long after the last keystroke signal. */
export const TYPING_MS = 6000;
/** Guests see the chat until this many days after their trip ends, unless an admin moves it. */
export const GUEST_CHAT_DAYS_AFTER = 7;
/** Unsent and removed messages are erased this long after (the 30-day trash). */
export const CHAT_TRASH_DAYS = 30;

/** Live location: 15 minutes, an hour, or until stopped (null). */
export const LIVE_LOCATION_MINUTES = [15, 60, null] as const;
export type LiveLocationMinutes = (typeof LIVE_LOCATION_MINUTES)[number];
/** "Until stopped" still ends after this long without an update from the sharer. */
export const LIVE_LOCATION_IDLE_HOURS = 12;

/** The quick reactions, in the order the mockups show them. */
export const QUICK_REACTIONS = ['👍', '❤️', '😂', '🔥', '😮', '😢'] as const;
/** Reactions are one emoji (a short grapheme run) or a custom :shortcode:. */
export const REACTION_MAX_CHARS = 16;

export const GIPHY_RATING = 'r';

// ---- Shapes the server sends ----

export type MessageKind =
  'text' | 'media' | 'voice' | 'gif' | 'sticker' | 'poll' | 'location' | 'system';

export interface ChatFileRef {
  /** /api/files/<id> */
  url: string;
  mime: string;
}

export interface ChatAttachment {
  id: string;
  type: 'photo' | 'video';
  /** processing: a video still being converted; failed: it couldn't be. */
  status: 'ready' | 'processing' | 'failed';
  /** The picture, or the converted video (MP4, H.264). Null until ready. */
  file: ChatFileRef | null;
  /** A video's first frame. */
  poster: ChatFileRef | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  caption: string;
  /** "Also add to Media" was on. */
  addToMedia: boolean;
  /** Its Media item, once it's there ("Also in Media"; opens /media/item/<id>). */
  mediaId: string | null;
}

export interface VoiceNote {
  status: 'ready' | 'processing' | 'failed';
  /** AAC in MP4, which every browser plays. Null until converted. */
  file: ChatFileRef | null;
  durationMs: number;
  /** VOICE_PEAKS bars, 0–1. */
  peaks: number[];
  transcript:
    | { status: 'pending' }
    | { status: 'done'; text: string }
    /** No Whisper on this server, or it failed: no transcript. */
    | { status: 'unavailable' }
    | { status: 'deleted' };
}

export interface ChatGif {
  source: 'giphy' | 'house';
  /** GIPHY's id, or the house GIF's id. */
  id: string;
  title: string;
  /** House GIFs: /api/files/<id>. GIPHY: their address (phones load it straight from GIPHY). */
  url: string;
  /** A smaller MP4 where GIPHY has one. */
  mp4: string | null;
  width: number;
  height: number;
}

export interface ChatSticker {
  id: string;
  name: string;
  url: string;
  /** An admin removed it from the sticker list; messages keep showing it. */
  removed: boolean;
}

export interface PollOption {
  id: string;
  text: string;
  votes: number;
}

export interface ChatPoll {
  question: string;
  options: PollOption[];
  total: number;
  /** The viewer's pick. */
  myVote: string | null;
  closedAt: number | null;
  /** Only the poll's creator closes it. */
  canClose: boolean;
}

export interface LiveLocation {
  /** Still sharing (not stopped, not past its end). */
  active: boolean;
  /** null: until stopped. */
  endsAt: number | null;
  /** Only while active; erased when sharing ends. */
  lat: number | null;
  lon: number | null;
  accuracyM: number | null;
  updatedAt: number;
  /** Straight-line miles to the current trip's off-ramp, while active and known. */
  milesToOffRamp: number | null;
  /** The sharer (only they can stop it or send updates). */
  mine: boolean;
}

export interface LinkPreview {
  url: string;
  /** e.g. weather.gov */
  site: string;
  title: string;
  description: string;
  image: ChatFileRef | null;
}

/** Automatic posts (requirements §8): money, the countdown and reminders, nickname notes. */
export type SystemPost =
  | {
      type: 'nickname';
      person: PersonLite;
      by: PersonLite | null;
      oldNickname: string | null;
      newNickname: string;
    }
  | {
      type: 'pool_created';
      tripId: string;
      poolId: string;
      poolName: string;
      by: PersonLite;
      collector: PersonLite;
      mode: 'pledge' | 'even' | 'optin';
      /** Old posts only: pools can no longer start out bought. */
      bought?: boolean;
      goalCents: number;
      /** An even split's share when it was posted ("$25 each"). */
      eachCents?: number | null;
      payBy: string | null;
    }
  | {
      type: 'pool_bought';
      tripId: string;
      poolId: string;
      poolName: string;
      by: PersonLite;
      finalCents: number;
    }
  | {
      type: 'collector_changed';
      tripId: string;
      poolId: string;
      poolName: string;
      by: PersonLite;
      collector: PersonLite;
    }
  | {
      type: 'payment_confirmed';
      tripId: string;
      /** Who tapped Received. */
      recipient: PersonLite;
      payer: PersonLite;
      /** Paid for someone else. */
      forPerson: PersonLite | null;
      kind: 'pay' | 'refund';
      cents: number;
    }
  | {
      type: 'countdown';
      tripId: string;
      tripName: string;
      daysToGo: number;
      /** The real forecast now covers every day of the trip. */
      forecastCoversTrip: boolean;
      tripDays: number;
    }
  | { type: 'trip_created'; tripId: string; tripName: string; startDate: string; endDate: string }
  | {
      type: 'trip_changed';
      tripId: string;
      tripName: string;
      /** What changed: name, dates or the off-ramp. */
      fields: Array<'name' | 'dates' | 'offRamp'>;
      by: PersonLite | null;
    }
  | { type: 'trip_starts_soon'; tripId: string; tripName: string; startDate: string }
  /**
   * Prizes (spoiler-free, requirements §8: winners are never named before the ceremony). The
   * close time is stored already worded in camp time ("Sat at 10 PM"). Each opens /prizes.
   */
  | {
      type: 'prizes_open';
      tripId: string;
      year: number;
      categories: number;
      closesLabel: string;
    }
  | {
      type: 'prizes_closing';
      tripId: string;
      year: number;
      closesLabel: string;
      voted: number;
      going: number;
    }
  | { type: 'prizes_closed'; tripId: string; year: number }
  | { type: 'prizes_ceremony'; tripId: string; year: number; host: PersonLite }
  | { type: 'prizes_done'; tripId: string; year: number; awards: number };

export interface QuotedMessage {
  id: string;
  author: PersonLite | null;
  kind: MessageKind;
  /** A one-line summary: the text, "Photo", "Voice note · 0:18", "GIF · title"… */
  summary: string;
  /** A small picture to show with the quote (photo, video poster, GIF). */
  thumb: string | null;
  deleted: boolean;
}

export interface Reaction {
  /** A unicode emoji, or :shortcode: for a custom one. */
  emoji: string;
  count: number;
  mine: boolean;
  /** Nicknames of who reacted, for the long-press list (up to 20). */
  names: string[];
}

export interface ThreadSummary {
  count: number;
  lastAt: number;
  /** The newest few people who replied (for the avatar stack). */
  people: PersonLite[];
}

export interface ChatMessage {
  id: string;
  /** Arrival order on the server (unread counts and catching up use this). */
  seq: number;
  /** The phone's own id for it, so a retried send never doubles. */
  clientId: string | null;
  /** Null for automatic posts. */
  author: PersonLite | null;
  kind: MessageKind;
  /** The text (with formatting marks); '' when unsent or removed. */
  text: string;
  /** Where it sits in the chat: when it was written (late messages go back there). */
  writtenAt: number;
  /** When the server got it. */
  createdAt: number;
  /** createdAt − writtenAt ≥ LATE_MS: shows "Written offline at … · arrived …". */
  late: boolean;
  editedAt: number | null;
  /** Unsent by its writer, or removed by an admin; shows the trace only. */
  deleted: null | 'unsent' | 'removed';
  replyTo: QuotedMessage | null;
  /** Set on thread replies: the thread's first message. */
  threadId: string | null;
  /** A thread reply that also shows in the main chat ("Also send to chat"). */
  alsoInChat: boolean;
  /** On a thread's first message. */
  thread: ThreadSummary | null;
  mentions: { everyone: boolean; people: PersonLite[] };
  /** @everyone, or the viewer by name. */
  mentionsMe: boolean;
  reactions: Reaction[];
  attachments: ChatAttachment[];
  voice: VoiceNote | null;
  gif: ChatGif | null;
  sticker: ChatSticker | null;
  poll: ChatPoll | null;
  location: LiveLocation | null;
  preview: LinkPreview | null;
  system: SystemPost | null;
  /** A Media item shared with "Share to chat" (text, if any, is the message's text). */
  media: ChatMediaRef | null;
  pinned: { by: PersonLite | null; at: number } | null;
  /** Optional shared title when pinned or a thread root. */
  title: string | null;
  bookmarked: boolean;
  /** Optional private title for the viewer's own bookmark. */
  bookmarkTitle: string | null;
  /** On the viewer's own messages: how many others have read this far. */
  seenCount: number | null;
  /** The writer edits and unsends; admins remove; the sender or an admin restores. */
  canEdit: boolean;
  canUnsend: boolean;
  canRemove: boolean;
  canRestore: boolean;
}

/** A guest's view of the chat: the time from their RSVP until after their trip. */
export interface GuestWindow {
  person: PersonLite;
  tripId: string;
  tripName: string;
  /**
   * False: a guest on the trip who hasn't RSVP'd going yet ("Hasn't RSVP'd going yet"); `from`
   * is 0 then, and `to` and `lastDay` say where the window would end.
   */
  going: boolean;
  /** When they RSVP'd going. */
  from: number;
  /** The end of the window's last day, camp time. */
  to: number;
  /** The window's last day (YYYY-MM-DD, camp time). */
  lastDay: string;
}

export interface ChatMute {
  /** Muted until then (ms), or for good ('forever'), or not (null). */
  until: number | 'forever' | null;
  /** Only @mentions of you (and @everyone) notify you. */
  mentionsOnly: boolean;
}

/** GET /api/chat: everything the chat screen needs besides the messages. */
export interface ChatState {
  /** Messages after this one are unread. */
  lastReadSeq: number;
  unread: number;
  /** The first unread message, where opening the chat jumps to ("New messages"). */
  firstUnreadId: string | null;
  /** Newest first; the banner shows the first PIN_BANNER_COUNT. */
  pins: ChatMessage[];
  pinCount: number;
  bookmarkCount: number;
  /** Number of threads with at least one visible reply. */
  threadCount?: number;
  mute: ChatMute;
  /** Members plus guests whose window is open now ("16 members + 1 guest"). */
  memberCount: number;
  guestCount: number;
  /** Members: guests who can see the chat now (the banner). Guests: their own windows. */
  guestWindows: GuestWindow[];
  /** Guests outside every window read what they saw but can't post. */
  canPost: boolean;
  isGuest: boolean;
  /** GIF search straight from the phone (requirements §4). Null when no key is set. */
  giphy: { apiKey: string; base: string; rating: string } | null;
  /** Whisper is set up, so voice notes get transcripts. */
  transcripts: boolean;
  /** "Also add to Media" starts on during the current trip's dates. */
  addToMediaDefault: boolean;
  /** The newest change number; GET /api/chat/changes?since= catches up from it. */
  rev: number;
  /** Crown wearers from the last ceremony: their emoji shows after their name (requirements §3). */
  reigning: Reign[];
  /** Currently online user IDs visible to this viewer in chat. */
  online?: string[];
}

export interface ChatMembers {
  members: PersonLite[];
  guests: GuestWindow[];
  online?: string[];
}

export interface MessagePage {
  messages: ChatMessage[];
  /** There are older (before) or newer (after) messages to load. */
  hasBefore: boolean;
  hasAfter: boolean;
}

export interface ChatChanges {
  /** New or changed messages the viewer can see, in chat order. */
  messages: ChatMessage[];
  rev: number;
  /** Too far behind: reload instead. */
  reset: boolean;
}

export interface ThreadListItem {
  root: ChatMessage;
  /** Guest whose window began after the thread started (root is a stand-in). */
  rootHidden?: boolean;
  count: number;
  lastAt: number;
  people: PersonLite[];
}

export interface ThreadView {
  root: ChatMessage;
  replies: ChatMessage[];
  /**
   * A guest whose window began after the thread started: they see the replies written in it,
   * and `root` is only a stand-in (no author, text or extras; show "Started before your chat
   * window").
   */
  rootHidden?: boolean;
}

export interface SeenBy {
  people: PersonLite[];
}

export interface ChatAsset {
  id: string;
  kind: 'emoji' | 'sticker' | 'gif';
  /** Emoji: the shortcode without colons. Stickers and GIFs: a title. */
  name: string;
  url: string;
  mime: string;
  width: number;
  height: number;
  addedBy: PersonLite | null;
  /** Admins remove any; the person who added one can remove it too. */
  canRemove: boolean;
}

export interface ChatAssets {
  emoji: ChatAsset[];
  stickers: ChatAsset[];
  gifs: ChatAsset[];
}

export interface ChatBadge {
  unread: number;
  /** A live location shared now (Home during the trip shows it). */
  live: Array<{
    messageId: string;
    person: PersonLite;
    milesToOffRamp: number | null;
    updatedAt: number;
  }>;
}

export interface UploadStatus {
  id: string;
  size: number;
  /** Bytes the server has. The next piece starts here. */
  received: number;
  chunkBytes: number;
  done: boolean;
}

export interface SearchResults {
  query: string;
  chat: Array<{ message: ChatMessage; /** text, transcript, gif title… */ matchedIn: string }>;
  pools: Array<{
    tripId: string;
    poolId: string;
    name: string;
    collector: PersonLite;
    mode: 'pledge' | 'even' | 'optin';
    goalCents: number;
    tripName: string;
  }>;
  people: PersonLite[];
  /** Photos and videos: captions, hashtags and people tagged (requirements §4). */
  media: MediaSearchHit[];
  /** Prize nominees and evidence: write-in names, "for" lines and reasons (requirements §4). */
  prizes: PrizeSearchHit[];
}

// ---- Live channel ----

/** What an open app may send over the live channel. */
export type LiveClientMessage =
  | { type: 'typing'; threadId: string | null }
  /** The chat (or a thread) is on screen, so chat pushes aren't needed on this person's phone. */
  | { type: 'viewing'; chat: boolean };

// ---- Text rules ----

/** Pieces of a message's text, for showing it. */
export type TextPiece =
  | { t: 'text'; s: string }
  | { t: 'bold' | 'italic' | 'strike' | 'spoiler'; kids: TextPiece[] }
  | { t: 'link'; href: string; s: string }
  | { t: 'mention'; s: string; personId: string | null; everyone: boolean }
  | { t: 'emoji'; name: string };

const MARKS: Array<{ open: string; close: string; t: 'bold' | 'italic' | 'strike' | 'spoiler' }> = [
  { open: '||', close: '||', t: 'spoiler' },
  { open: '*', close: '*', t: 'bold' },
  { open: '_', close: '_', t: 'italic' },
  { open: '~', close: '~', t: 'strike' },
];

const URL_RE = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]}]/gi;
const BARE_DOMAIN_RE =
  /\b(?:[a-z0-9-]+\.)+(?:com|org|net|gov|edu|io|gg|co|us|app|dev)\b(?:\/[^\s<>"']*[^\s<>"'.,;:!?)\]}])?/gi;

/** Links in a message (http(s) addresses and bare domains like alerts.weather.gov). */
export function findLinks(text: string): Array<{ start: number; end: number; href: string }> {
  const out: Array<{ start: number; end: number; href: string }> = [];
  for (const m of text.matchAll(URL_RE)) {
    out.push({ start: m.index, end: m.index + m[0].length, href: m[0] });
  }
  for (const m of text.matchAll(BARE_DOMAIN_RE)) {
    const start = m.index;
    const end = start + m[0].length;
    if (out.some((l) => start < l.end && end > l.start)) continue;
    // Not part of an email address or a longer word.
    if (start > 0 && /[@\w.-]/.test(text[start - 1]!)) continue;
    out.push({ start, end, href: `https://${m[0]}` });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** The first link, which gets a preview (fetched by the server). */
export function firstLink(text: string): string | null {
  return findLinks(text)[0]?.href ?? null;
}

export interface MentionTarget {
  id: string;
  nickname: string;
}

/**
 * Mentions in a message: "@everyone", and "@Nickname" for the people given (longest nicknames
 * first, so "@Big Mike" isn't read as a "@Big" someone). Case-insensitive; must not run into
 * a following letter or number.
 */
export function findMentions(
  text: string,
  people: readonly MentionTarget[],
): Array<{ start: number; end: number; personId: string | null; everyone: boolean }> {
  const sorted = [...people].sort((a, b) => b.nickname.length - a.nickname.length);
  const out: Array<{ start: number; end: number; personId: string | null; everyone: boolean }> = [];
  const lower = text.toLocaleLowerCase();
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '@') continue;
    if (i > 0 && /[\p{L}\p{N}_]/u.test(text[i - 1]!)) continue;
    const rest = lower.slice(i + 1);
    const boundary = (len: number) => !/[\p{L}\p{N}_]/u.test(rest[len] ?? ' ');
    if (rest.startsWith('everyone') && boundary(8)) {
      out.push({ start: i, end: i + 9, personId: null, everyone: true });
      i += 8;
      continue;
    }
    const hit = sorted.find((p) => {
      const n = p.nickname.toLocaleLowerCase();
      return n && rest.startsWith(n) && boundary(n.length);
    });
    if (hit) {
      out.push({ start: i, end: i + 1 + hit.nickname.length, personId: hit.id, everyone: false });
      i += hit.nickname.length;
    }
  }
  return out;
}

/**
 * Splits a message into pieces: links and mentions first (formatting marks inside them are
 * left alone), then *bold*, _italic_, ~strike~ and ||spoiler|| (nestable), then :custom:
 * emoji from the names given. Never produces HTML.
 */
export function parseMessage(
  text: string,
  people: readonly MentionTarget[] = [],
  emojiNames: ReadonlySet<string> = new Set(),
): TextPiece[] {
  type Span = { start: number; end: number; piece: TextPiece };
  const spans: Span[] = [];
  for (const l of findLinks(text)) {
    spans.push({
      start: l.start,
      end: l.end,
      piece: { t: 'link', href: l.href, s: text.slice(l.start, l.end) },
    });
  }
  for (const m of findMentions(text, people)) {
    if (spans.some((s) => m.start < s.end && m.end > s.start)) continue;
    spans.push({
      start: m.start,
      end: m.end,
      piece: {
        t: 'mention',
        s: text.slice(m.start, m.end),
        personId: m.personId,
        everyone: m.everyone,
      },
    });
  }
  spans.sort((a, b) => a.start - b.start);
  // Placeholders keep links and mentions whole while marks are matched around them.
  const atoms: Array<string | TextPiece> = [];
  let at = 0;
  for (const s of spans) {
    if (s.start > at) atoms.push(...[...text.slice(at, s.start)]);
    atoms.push(s.piece);
    at = s.end;
  }
  atoms.push(...[...text.slice(at)]);
  return mergeText(formatAtoms(atoms, emojiNames));
}

function formatAtoms(
  atoms: Array<string | TextPiece>,
  emojiNames: ReadonlySet<string>,
): TextPiece[] {
  const out: TextPiece[] = [];
  let i = 0;
  const isChar = (x: string | TextPiece | undefined): x is string => typeof x === 'string';
  const startsAt = (k: number, mark: string) => [...mark].every((c, j) => atoms[k + j] === c);
  while (i < atoms.length) {
    const a = atoms[i]!;
    if (!isChar(a)) {
      out.push(a);
      i++;
      continue;
    }
    let matched = false;
    for (const m of MARKS) {
      if (!startsAt(i, m.open)) continue;
      const openLen = [...m.open].length;
      const inner = i + openLen;
      // The marked text can't start with a space (so "5 * 3 * 2" stays plain) or be empty.
      const first = atoms[inner];
      if (first === undefined) continue;
      if (isChar(first) && (/\s/.test(first) || first === m.open[0])) continue;
      let close = -1;
      for (let j = inner + 1; j < atoms.length; j++) {
        if (atoms[j] === '\n') break;
        const prev = atoms[j - 1];
        if (startsAt(j, m.close) && !(isChar(prev) && /\s/.test(prev))) {
          close = j;
          break;
        }
      }
      if (close < 0) continue;
      // Underscores inside words (snake_case) aren't italics.
      if (m.t === 'italic') {
        const before = atoms[i - 1];
        const after = atoms[close + 1];
        if (
          (isChar(before) && /[\p{L}\p{N}]/u.test(before)) ||
          (isChar(after) && /[\p{L}\p{N}]/u.test(after))
        )
          continue;
      }
      out.push({ t: m.t, kids: mergeText(formatAtoms(atoms.slice(inner, close), emojiNames)) });
      i = close + [...m.close].length;
      matched = true;
      break;
    }
    if (matched) continue;
    if (a === ':' && emojiNames.size) {
      let j = i + 1;
      let name = '';
      while (
        j < atoms.length &&
        isChar(atoms[j]) &&
        /[a-z0-9_]/.test(atoms[j] as string) &&
        name.length <= 32
      ) {
        name += atoms[j] as string;
        j++;
      }
      if (atoms[j] === ':' && emojiNames.has(name)) {
        out.push({ t: 'emoji', name });
        i = j + 1;
        continue;
      }
    }
    out.push({ t: 'text', s: a });
    i++;
  }
  return out;
}

function mergeText(pieces: TextPiece[]): TextPiece[] {
  const out: TextPiece[] = [];
  for (const p of pieces) {
    const last = out[out.length - 1];
    if (p.t === 'text' && last?.t === 'text') last.s += p.s;
    else out.push(p.t === 'text' ? { ...p } : p);
  }
  return out;
}

/** The text without formatting marks (for quotes, pushes and search). */
export function plainText(pieces: TextPiece[]): string {
  return pieces
    .map((p) => {
      switch (p.t) {
        case 'text':
        case 'link':
        case 'mention':
          return p.s;
        case 'emoji':
          return `:${p.name}:`;
        case 'spoiler':
          return '▒▒▒';
        default:
          return plainText(p.kids);
      }
    })
    .join('');
}

/** Checks a message's text: trims the ends, keeps line breaks, refuses control characters. */
export function checkMessageText(
  input: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const value = input
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/^\s+|\s+$/g, '')
    .replace(/\n{4,}/g, '\n\n\n');
  if (charCount(value) > MESSAGE_MAX)
    return { ok: false, error: `Keep messages under ${MESSAGE_MAX + 1} characters.` };
  // Line breaks and tabs are fine; other control characters and direction overrides aren't.
  if (FORBIDDEN_CHARS.test(value.replace(/[\n\t]/g, ''))) {
    return { ok: false, error: 'The message has characters we can’t use.' };
  }
  return { ok: true, value };
}

/** Checks a thread, pin, or bookmark title: one line, trimmed; empty clears it (null). */
export function checkTitle(
  input: string | null,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (input === null) return { ok: true, value: null };
  const value = cleanLine(input);
  if (!value) return { ok: true, value: null };
  if (charCount(value) > TITLE_MAX) {
    return { ok: false, error: `Keep titles under ${TITLE_MAX + 1} characters.` };
  }
  if (FORBIDDEN_CHARS.test(value)) {
    return { ok: false, error: 'That title has characters we can’t use.' };
  }
  return { ok: true, value };
}

/** A voice note or video length: "0:18", "4:05". */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** Where a late message claims it was written, kept between a week ago and now. */
export function clampWrittenAt(writtenAt: number | undefined, now: number): number {
  if (writtenAt === undefined || !Number.isFinite(writtenAt)) return now;
  return Math.min(now, Math.max(now - LATE_MAX_MS, Math.round(writtenAt)));
}

/** Chat order: by when written, then by arrival. */
export function compareMessages(
  a: Pick<ChatMessage, 'writtenAt' | 'seq'>,
  b: Pick<ChatMessage, 'writtenAt' | 'seq'>,
): number {
  return a.writtenAt - b.writtenAt || a.seq - b.seq;
}

/** A page cursor: a message's place in the chat ("<writtenAt>.<seq>"). */
export function messageCursor(m: Pick<ChatMessage, 'writtenAt' | 'seq'>): string {
  return `${m.writtenAt}.${m.seq}`;
}

export function parseCursor(s: string): { writtenAt: number; seq: number } | null {
  const m = /^(\d{1,15})\.(\d{1,15})$/.exec(s);
  return m ? { writtenAt: Number(m[1]), seq: Number(m[2]) } : null;
}
