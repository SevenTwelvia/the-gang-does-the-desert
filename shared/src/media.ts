// Media (requirements §7; design/briefs/MEDIA-BUILD.md): the shapes the server sends, the
// limits both sides check, and pure rules (hashtags, file types, the timeline's days), so the
// app and the server agree. No zod here: the web app imports this through @dg/shared/client.

import { dayLabel, daysBetween, todayIn, zonedParts } from './dates';
import { FORBIDDEN_CHARS, charCount } from './text';
import type { PersonLite } from './trips';
import type { Reaction } from './chat';

// ---- Limits ----

/** Per file: "a generous per-file cap (~10 GB)" (requirements §7). No quota per person. */
export const MEDIA_MAX_BYTES = 10 * 1024 * 1024 * 1024;
export const MEDIA_CAPTION_MAX = 500;
export const MEDIA_COMMENT_MAX = 1000;
export const TAKEDOWN_REASON_MAX = 500;
/** Hashtags: letters, digits and _, up to 30 characters, up to 10 on one item. */
export const HASHTAG_MAX = 30;
export const HASHTAGS_PER_ITEM_MAX = 10;
/** People tagged in one photo or video. */
export const TAGS_PER_ITEM_MAX = 40;
/** Best of: the top 24 by favorites, each with at least 2 (requirements §14a). */
export const BEST_OF_MAX = 24;
export const BEST_OF_MIN_FAVORITES = 2;
/** Deleted items wait this long in the trash (restorable), then are erased. */
export const MEDIA_TRASH_DAYS = 30;
/** Grid thumbnails fit in this many pixels (long side); the viewer's copy of a photo in 2048. */
export const MEDIA_THUMB_PX = 640;
export const MEDIA_DISPLAY_PX = 2048;
/** Video streams (HLS), by their short side; only sizes up to the original's are made. */
export const HLS_LABELS = [360, 720, 1080] as const;
/** The phone checks files up to this size for duplicates before uploading (SHA-256). */
export const MEDIA_HASH_MAX_BYTES = 256 * 1024 * 1024;
/**
 * The upload queue keeps its own copy of files up to this size on the phone (IndexedDB), so
 * they survive the app closing. Bigger ones are picked again after a restart (the upload
 * resumes from where it stopped).
 */
export const MEDIA_QUEUE_KEEP_MAX_BYTES = 512 * 1024 * 1024;
/** One zip download holds at most this many chosen items (a whole trip has no limit). */
export const MEDIA_ZIP_PICK_MAX = 500;
/** The daily digest goes out at this hour, camp time. */
export const MEDIA_DIGEST_HOUR = 19;

/**
 * Photo types Media accepts (checked again by the server from the file's first bytes). RAW
 * camera files aren't accepted (requirements §12).
 */
export const MEDIA_PHOTO_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/avif',
  'image/gif',
] as const;
/** What the file pickers offer. */
export const MEDIA_ACCEPT = 'image/*,video/*,.heic,.heif';

const RAW_EXT =
  /\.(dng|cr2|cr3|crw|nef|nrw|arw|srf|sr2|orf|rw2|raf|pef|srw|raw|rwl|3fr|erf|kdc|mrw|x3f|iiq|mos)$/i;
const PHOTO_EXT = /\.(jpe?g|png|webp|heic|heif|avif|gif)$/i;
const VIDEO_EXT = /\.(mov|mp4|m4v|3gp|3g2|mkv|webm|avi|mts|m2ts|ts|mpg|mpeg|insv|lrv)$/i;

/** A RAW camera file, by its name (not accepted: requirements §12). */
export function isRawPhoto(name: string): boolean {
  return RAW_EXT.test(name);
}

/**
 * Whether a picked file is a photo or a video Media takes, from its type and name (phones
 * sometimes send no type for HEIC or camera video). Null: not accepted (RAW, documents…).
 */
export function mediaKindOf(file: { type: string; name: string }): 'photo' | 'video' | null {
  const type = file.type.toLowerCase();
  if (RAW_EXT.test(file.name)) return null;
  if ((MEDIA_PHOTO_MIMES as readonly string[]).includes(type)) return 'photo';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('image/')) return null;
  if (PHOTO_EXT.test(file.name)) return 'photo';
  if (VIDEO_EXT.test(file.name)) return 'video';
  return null;
}

// ---- Text rules ----

/**
 * A hashtag as stored: no #, lower case, letters (any language), digits and _. Null when
 * nothing usable is left or it's too long.
 */
export function normalizeHashtag(input: string): string | null {
  const tag = input.trim().replace(/^#+/, '').toLowerCase().normalize('NFC');
  if (!tag || !/^[\p{L}\p{N}_]+$/u.test(tag) || [...tag].length > HASHTAG_MAX) return null;
  return tag;
}

/** Hashtags from a list as typed: normalized, without repeats, in order. */
export function cleanHashtags(list: string[]): string[] {
  const out: string[] = [];
  for (const raw of list) {
    const t = normalizeHashtag(raw);
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

export type CheckedText = { ok: true; value: string } | { ok: false; error: string };

function checkText(what: string, max: number, input: string, required: boolean): CheckedText {
  const value = input.replace(/\r\n?/g, '\n').trim();
  if (required && !value) return { ok: false, error: `Write a ${what}.` };
  // New lines are fine in captions and comments; other control characters aren't.
  if (FORBIDDEN_CHARS.test(value.replace(/\n/g, '')))
    return { ok: false, error: `That ${what} has odd characters.` };
  if (charCount(value) > max) {
    return { ok: false, error: `Keep the ${what} to ${max.toLocaleString('en-US')} characters.` };
  }
  return { ok: true, value };
}

export const checkCaption = (s: string) => checkText('caption', MEDIA_CAPTION_MAX, s, false);
export const checkMediaComment = (s: string) => checkText('comment', MEDIA_COMMENT_MAX, s, true);
export const checkTakedownReason = (s: string) =>
  checkText('reason', TAKEDOWN_REASON_MAX, s, false);

// ---- Shapes the server sends ----

export type MediaType = 'photo' | 'video';
/**
 * processing: thumbnails (and a video's streams) are being made; only the uploader sees it.
 * failed: it couldn't be read (only the uploader sees it, to delete). duplicate: the same file
 * was already in the trip, so it was dropped (only the uploader's queue asks about it).
 */
export type MediaStatus = 'processing' | 'ready' | 'failed' | 'duplicate';

/** One tile in a grid: everything the timeline, Best of and filters need. */
export interface MediaTile {
  id: string;
  tripId: string;
  type: MediaType;
  status: MediaStatus;
  /** /api/files/<id>: a small WebP or JPEG (fits in 640 px). Null until ready. */
  thumb: string | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  /** Capture time (ms), and its calendar day in camp time (YYYY-MM-DD). */
  takenAt: number;
  day: string;
  caption: string;
  uploader: PersonLite;
  hashtags: string[];
  /** Ids of the people tagged. */
  tagged: string[];
  favorites: number;
  favorited: boolean;
  comments: number;
  /** Hidden from the group (only the uploader and admins see it). */
  hidden: boolean;
  /** A chat photo or video sent with "Also add to Media". */
  fromChat: boolean;
  mine: boolean;
  /** When it went to the trash (trash tiles; erased MEDIA_TRASH_DAYS later), else null. */
  deletedAt?: number | null;
}

export interface MediaComment {
  id: string;
  author: PersonLite;
  body: string;
  createdAt: number;
  /** The writer, the uploader and admins. */
  canDelete: boolean;
}

export interface MediaTakedown {
  id: string;
  /** Seen by the uploader and admins (and the requester, who sees their own). */
  requester: PersonLite;
  reason: string;
  createdAt: number;
}

/** One photo or video, for the viewer. */
export interface MediaItem extends MediaTile {
  /** A photo's 2048 px copy, or a video's poster. Null until ready. */
  display: string | null;
  /** Videos: HLS (uploads) or an MP4 (from chat). */
  video: {
    /** /api/media/items/<id>/hls/master.m3u8, or null for a chat video. */
    hls: string | null;
    /** A plain MP4 (chat videos; also a fallback). */
    mp4: string | null;
  } | null;
  /** The original as uploaded (/api/media/items/<id>/original); chat items: the chat's file. */
  original: { url: string; name: string; size: number; mime: string } | null;
  reactions: Reaction[];
  taggedPeople: PersonLite[];
  /** Oldest first. */
  commentList: MediaComment[];
  /** How the capture time was found ('camera': from the photo or video itself). */
  takenSource: 'camera' | 'file' | 'upload' | 'chat';
  /** The chat message it came from, if the viewer can see it (opens /chat?m=<id>). */
  chatMessageId: string | null;
  /** Places it's used, so it can't be deleted until removed there ("Trip cover"). */
  inUse: string[];
  deletedAt: number | null;
  /** Set on items with status 'duplicate': who uploaded it first. */
  duplicateOf: { id: string; uploader: PersonLite } | null;
  takedowns: {
    /** The viewer's own open request. */
    mine: { requestedAt: number } | null;
    /** Open requests: only for the uploader and admins (else empty). */
    open: MediaTakedown[];
  };
  can: {
    /** Caption, hashtags, hide, delete, restore: the uploader or an admin. */
    manage: boolean;
    tag: boolean;
    comment: boolean;
    react: boolean;
    /** Anyone but the uploader, once. */
    requestTakedown: boolean;
    /** Post it in the chat (the viewer can post there now). */
    share: boolean;
    /** Set it as the trip's cover (organizers and admins; photos only). */
    setCover: boolean;
  };
}

/** A trip in the Media trip picker. */
export interface MediaTripChoice {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  count: number;
}

/** GET /api/media?trip=: one trip's Media. */
export interface MediaTimeline {
  trip: { id: string; name: string; startDate: string; endDate: string; timeZone: string };
  /** Trips the viewer can see, newest first (the picker). */
  trips: MediaTripChoice[];
  /**
   * Ready items everyone sees, plus the viewer's own processing and failed ones, and hidden
   * ones for the uploader and admins. Timeline order: takenAt, then id.
   */
  items: MediaTile[];
  bestOf: { count: number; preview: MediaTile[] };
  /** Hashtags used in the trip, most used first (filters and suggestions). */
  hashtags: Array<{ tag: string; count: number }>;
  /** For the filters: who uploaded, and who's tagged, nickname order. */
  uploaders: PersonLite[];
  tagged: PersonLite[];
  /** People who can be tagged: everyone who can see the trip, nickname order. */
  taggable: PersonLite[];
  canUpload: boolean;
  totals: { photos: number; videos: number; originalBytes: number };
  /** Items in the trash (Recently deleted): admins only, 0 for everyone else. */
  trashCount: number;
}

export interface MediaBadge {
  /** Ready items others added since the viewer last opened Media, on trips they can see. */
  count: number;
}

/** POST /api/media/check: which of these file hashes are already in the trip. */
export interface MediaCheckResult {
  duplicates: Array<{ sha256: string; mediaId: string; uploader: PersonLite }>;
}

/** Home's Media summary for the current trip. */
export interface HomeMedia {
  tripId: string;
  /** Ready photos and videos the viewer can see. */
  count: number;
  /** The top of Best of (up to 4). */
  bestOf: MediaTile[];
}

/** A search result in Media. */
export interface MediaSearchHit {
  item: MediaTile;
  tripName: string;
  /** caption, hashtag or person */
  matchedIn: 'caption' | 'hashtag' | 'person';
}

/** A Media item shared in the chat ("Share to chat"), as the chat shows it. */
export interface ChatMediaRef {
  id: string;
  type: MediaType;
  /** Null when the viewer can't see it (another trip, or it was hidden or deleted). */
  thumb: string | null;
  caption: string;
  tripName: string;
  durationMs: number | null;
  available: boolean;
}

// ---- The timeline's days ----

export interface MediaDay {
  /** YYYY-MM-DD in camp time. */
  date: string;
  /** "Day 1 · Thu, Jan 27", "Wed, Jan 26 · before the trip", "Sun, Jan 31 · after". */
  label: string;
  today: boolean;
  /** "9 photos", "2 videos", "7 photos & videos", or "7 so far" today. */
  countLabel: string;
  items: MediaTile[];
}

/** The calendar day (camp time) of an instant. */
export function campDay(ms: number, timeZone: string): string {
  return zonedParts(ms, timeZone).date;
}

export function mediaCountLabel(items: Pick<MediaTile, 'type'>[], today: boolean): string {
  const n = items.length;
  if (today) return `${n} so far`;
  const videos = items.filter((i) => i.type === 'video').length;
  if (videos === 0) return n === 1 ? '1 photo' : `${n} photos`;
  if (videos === n) return n === 1 ? '1 video' : `${n} videos`;
  return `${n} photos & videos`;
}

/**
 * Groups timeline items (already in order) by their camp day, labelled against the trip:
 * "Day 1 · Thu, Jan 27" inside the trip's dates, otherwise the date with "before the trip" or
 * "after". Days run in time order.
 */
export function mediaDays(
  items: MediaTile[],
  trip: { startDate: string; endDate: string; timeZone: string },
  now: number,
): MediaDay[] {
  const today = todayIn(trip.timeZone, now);
  const byDay = new Map<string, MediaTile[]>();
  for (const item of items) {
    const list = byDay.get(item.day);
    if (list) list.push(item);
    else byDay.set(item.day, [item]);
  }
  return [...byDay.keys()].sort().map((date) => {
    const list = byDay.get(date)!;
    const isToday = date === today;
    let label: string;
    if (date < trip.startDate) label = `${dayLabel(date)} · before the trip`;
    else if (date > trip.endDate) label = `${dayLabel(date)} · after`;
    else label = `Day ${daysBetween(trip.startDate, date) + 1} · ${dayLabel(date)}`;
    if (isToday) label += ' · today';
    return { date, label, today: isToday, countLabel: mediaCountLabel(list, isToday), items: list };
  });
}

/** The trip's days as YYYY-MM-DD, for "Day N" checks in tests and the server. */
export function tripDayNumber(startDate: string, date: string): number {
  return daysBetween(startDate, date) + 1;
}
