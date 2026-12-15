// The phone's Media upload queue (requirements §7; design/briefs/MEDIA-BUILD.md, "Uploading"):
// one file at a time, photos first, then videos, each resumable (lib/upload.ts). Before sending,
// files up to MEDIA_HASH_MAX_BYTES are hashed and checked against the trip, so a file someone
// already uploaded is skipped ("Already uploaded by Sandy"). Entries, and files up to
// MEDIA_QUEUE_KEEP_MAX_BYTES, are kept in IndexedDB (lib/mediaQueueStore.ts), so the queue
// survives the app closing; bigger files keep their upload id and ask to be picked again. It
// keeps going while the app is open, waits while there's no signal and tries again by itself.
//
// The decisions are pure functions (tested in mediaQueue.test.ts); MediaQueueEngine runs them
// against a store, an upload transport and the Media API, all passed in so tests use fakes.
//
// With the app open in several tabs, one tab runs the queue (it holds a Web Lock); the others
// show what it's doing (it broadcasts its entries) and pass what's added or tapped to it, files
// included. When it closes, the next tab takes over from the store.

import { useEffect, useSyncExternalStore } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  MEDIA_HASH_MAX_BYTES,
  MEDIA_MAX_BYTES,
  MEDIA_QUEUE_KEEP_MAX_BYTES,
  isRawPhoto,
  mediaKindOf,
  type Bootstrap,
  type MediaCheckResult,
  type MediaItem,
} from '@dg/shared/client';
import { api, ApiError } from '../api/client';
import { keys, signedOut } from '../api/queries';
import { fetchMediaItem, itemChanged, mediaApi } from '../api/media';
import { sha256Hex } from './hash';
import {
  memoryQueueStore,
  openQueueStore,
  type MediaQueueStore,
  type StoredEntry,
} from './mediaQueueStore';
import { failureKind, newClientId, retryDelay, RETRY_EVERY_MS } from './outbox';
import { httpTransport, runUpload, type UploadTransport } from './upload';

export type { StoredEntry } from './mediaQueueStore';

/** Where one file is in the queue. */
export type QueueStatus =
  | 'waiting'
  /** Working out its SHA-256 to skip duplicates before uploading. */
  | 'checking'
  | 'uploading'
  /** Uploaded; turning it into a Media item. */
  | 'saving'
  | 'done'
  /** Skipped: already in the trip ("Already uploaded by Sandy"). */
  | 'duplicate'
  /** Refused or failed for good: Retry or Remove. */
  | 'failed'
  /** After a restart, a big file has to be picked again to finish. */
  | 'needs-file';

export interface QueueEntry {
  id: string;
  tripId: string;
  tripName: string;
  name: string;
  size: number;
  kind: 'photo' | 'video';
  status: QueueStatus;
  /** 0–1 while uploading. */
  progress: number;
  error: string | null;
  /** Nickname of whoever uploaded it first (status 'duplicate'). */
  duplicateOf: string | null;
  /** The Media item, once saved. */
  mediaId: string | null;
  /** A local preview (object URL) while the file is on this phone, else null. */
  previewUrl: string | null;
  /** The file's own time (File.lastModified). */
  lastModified: number;
  addedAt: number;
  /** Waiting because the last try had no signal. */
  offline: boolean;
}

/** "Add details to all": copied to each item in the batch. */
export interface BatchDetails {
  caption: string;
  tags: string[];
  hashtags: string[];
}

export interface MediaQueue {
  entries: QueueEntry[];
  /** Entries not yet done, duplicate or failed (for "3 waiting to upload"). */
  waiting: number;
  /** Adds files (refusing types Media doesn't take); returns the new entries' ids and the names refused. */
  add(
    files: File[],
    trip: { id: string; name: string },
    details?: BatchDetails | readonly BatchDetails[],
    /** Don't start them for this long (a drop's "Change trip" can still move them). */
    opts?: { holdMs?: number },
  ): { ids: string[]; refused: string[] };
  /**
   * Moves entries that haven't started uploading to another trip ("Change trip"); returns the
   * ids it moved (the others had already started).
   */
  moveTo(ids: string[], trip: { id: string; name: string }): string[];
  /** Keeps entries that haven't started from starting for `ms` more (0: they may go now). */
  hold(ids: string[], ms: number): void;
  /** Details for entries not yet saved (and the batch being added). */
  setDetails(ids: string[], details: BatchDetails): void;
  retry(id: string): void;
  remove(id: string): void;
  /** Gives a 'needs-file' entry its file again. */
  repick(id: string, file: File): void;
  clearFinished(): void;
}

// ---- Pure rules ----

export const NO_DETAILS: BatchDetails = { caption: '', tags: [], hashtags: [] };

const RAW = 'RAW photos aren’t supported. Export them as JPEG or HEIC first.';

/** Why Media won't take a file, or null when it will. */
export function refusalOf(file: { name: string; type: string; size: number }): string | null {
  if (isRawPhoto(file.name)) return RAW;
  if (!mediaKindOf(file)) return 'That isn’t a photo or video Media takes.';
  if (file.size <= 0) return 'That file is empty.';
  if (file.size > MEDIA_MAX_BYTES) return 'That’s over the 10 GB limit for one file.';
  return null;
}

/** One line for the files add() refused: the RAW note, or how many weren't taken. */
export function refusedNote(files: Array<{ name: string; type: string; size: number }>): string {
  const reasons = files.map((f) => refusalOf(f)).filter((r): r is string => r !== null);
  if (!reasons.length) return '';
  if (reasons.every((r) => r === RAW)) return RAW;
  if (reasons.length === 1) return `${files.find((f) => refusalOf(f))!.name}: ${reasons[0]}`;
  return `${reasons.length} files weren’t added. Media takes photos and videos (no RAW files).`;
}

const FINISHED: ReadonlySet<QueueStatus> = new Set(['done', 'duplicate']);
const STOPPED: ReadonlySet<QueueStatus> = new Set(['done', 'duplicate', 'failed']);

/** Entries not yet done, duplicate or failed. */
export function waitingCount(entries: ReadonlyArray<{ status: QueueStatus }>): number {
  return entries.filter((e) => !STOPPED.has(e.status)).length;
}

/** Photos first, then videos; within each, in the order they were added. */
export function queueOrder<T extends Pick<StoredEntry, 'kind' | 'addedAt' | 'id'>>(
  entries: readonly T[],
): T[] {
  return [...entries].sort(
    (a, b) =>
      (a.kind === 'photo' ? 0 : 1) - (b.kind === 'photo' ? 0 : 1) ||
      a.addedAt - b.addedAt ||
      a.id.localeCompare(b.id),
  );
}

/** Whether an entry can run now: still to do, due, and its file is here (or it's uploaded). */
export function isRunnable(e: StoredEntry, now: number, hasFile: (id: string) => boolean) {
  if (e.status !== 'waiting' && e.status !== 'checking' && e.status !== 'uploading') {
    if (e.status !== 'saving') return false;
  }
  if (e.nextAt > now) return false;
  return e.uploaded || hasFile(e.id);
}

/** The entry to work on next: photos before videos, oldest first. */
export function nextToRun(
  entries: readonly StoredEntry[],
  now: number,
  hasFile: (id: string) => boolean,
): StoredEntry | null {
  return queueOrder(entries.filter((e) => isRunnable(e, now, hasFile)))[0] ?? null;
}

/** Hash at most this many files (or bytes) before asking the server about them in one go. */
export const CHECK_GROUP_MAX = 50;
export const CHECK_GROUP_BYTES = 512 * 1024 * 1024;

/**
 * Files to hash and check together, starting with `first`: due entries of the same trip, not yet
 * checked, small enough to hash, in queue order.
 */
export function checkGroup(
  entries: readonly StoredEntry[],
  first: StoredEntry,
  now: number,
  hasFile: (id: string) => boolean,
): StoredEntry[] {
  const group: StoredEntry[] = [first];
  let bytes = first.size;
  for (const e of queueOrder(entries)) {
    if (group.length >= CHECK_GROUP_MAX) break;
    if (e.id === first.id || e.tripId !== first.tripId || e.checked) continue;
    if (e.status !== 'waiting' || e.nextAt > now || !hasFile(e.id) || !needsHash(e)) continue;
    if (bytes + e.size > CHECK_GROUP_BYTES) continue;
    group.push(e);
    bytes += e.size;
  }
  return group;
}

/** Small enough to hash before uploading (bigger ones are checked by the server). */
export function needsHash(e: Pick<StoredEntry, 'size' | 'checked'>): boolean {
  return !e.checked && e.size <= MEDIA_HASH_MAX_BYTES;
}

/** After a try that didn't work: wait and try again, or stop at a refusal. */
export function afterFailure(e: StoredEntry, err: unknown, now: number): StoredEntry {
  if (failureKind(err) === 'stop') {
    const message =
      err instanceof ApiError && err.message ? err.message : 'The upload didn’t go through.';
    return { ...e, status: 'failed', error: message, offline: false };
  }
  const attempts = e.attempts + 1;
  const offline = err instanceof ApiError && (err.status === 0 || err.code === 'network');
  return { ...e, status: 'waiting', attempts, offline, nextAt: now + retryDelay(attempts) };
}

/**
 * "Too many uploads" (429) is about the person, not the file: the whole queue waits this long
 * (what the server asks for, at least the usual backoff), rather than trying each file in turn.
 * Null for any other failure.
 */
export function rateLimitPause(err: unknown, attempts: number): number | null {
  if (!(err instanceof ApiError) || err.status !== 429) return null;
  return Math.max((err.retryAfter ?? 0) * 1000, retryDelay(attempts));
}

/**
 * Saving answered "We couldn't find that upload" (a 404 on the `uploadId` field, not a missing
 * trip): the server threw the finished upload away (a day without being saved, as when signal
 * dropped right after the last piece). The file has to go up again.
 */
export function uploadGone(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404 && err.field === 'uploadId';
}

/** "Please sign in": the session ended (no try counts until the same person is back). */
export function signedOutError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401;
}

/** An entry whose upload the server lost: back to the start, or to "pick it again". */
export function reupload(e: StoredEntry, hasFile: boolean, now: number): StoredEntry {
  return {
    ...e,
    uploaded: false,
    uploadId: null,
    checked: false,
    status: hasFile ? 'waiting' : 'needs-file',
    error: null,
    attempts: 0,
    nextAt: now,
    offline: false,
  };
}

/** An entry as it comes back after the app restarted (`hasFile`: its file was kept). */
export function restored(e: StoredEntry, hasFile: boolean): StoredEntry {
  if (FINISHED.has(e.status)) return e;
  // A refusal stays until Retry or Remove (Retry asks for the file if it wasn't kept).
  if (e.status === 'failed') return { ...e, offline: false };
  const reset = { ...e, attempts: 0, nextAt: 0, offline: false };
  // An upload the server already has only needs saving, file or not.
  if (e.uploaded) return { ...reset, status: 'waiting' };
  if (!hasFile) return { ...reset, status: 'needs-file' };
  return { ...reset, status: 'waiting' };
}

/** The picked file is the one an entry lost (same name and size). */
export function fileMatches(e: Pick<QueueEntry, 'name' | 'size'>, file: File | Blob): boolean {
  return file instanceof File && file.name === e.name && file.size === e.size;
}

/** Can still go to another trip: the server hasn't been told about its upload yet. */
export function canMove(e: StoredEntry, activeUploadId: string | null): boolean {
  if (e.uploadId || e.uploaded || e.id === activeUploadId) return false;
  return e.status === 'waiting' || e.status === 'checking' || e.status === 'duplicate';
}

/** Can still take new details: not saved yet. */
export function takesDetails(e: StoredEntry): boolean {
  return !FINISHED.has(e.status) && e.status !== 'saving';
}

// ---- The running queue ----

export interface QueueDeps {
  store: MediaQueueStore;
  transport: UploadTransport;
  check: (tripId: string, hashes: string[]) => Promise<MediaCheckResult>;
  create: typeof mediaApi.create;
  fetchItem: (id: string) => Promise<MediaItem>;
  hash: (blob: Blob) => Promise<string>;
  now?: () => number;
  online?: () => boolean;
  /** Object URLs for previews (tests pass fakes). */
  previews?: { create: (blob: Blob) => string; revoke: (url: string) => void };
  /** The app's other tabs (none: this tab runs its queue on its own). */
  tabs?: QueueTabs;
}

/** What the tabs of one browser tell each other about the queue. */
export type TabMessage =
  /** The running tab's entries (and progress), after each change. */
  | {
      type: 'state';
      userId: string;
      entries: StoredEntry[];
      progress: Array<[string, number]>;
      /** Ids from 'add' messages handled since the last state (taken on, or already removed). */
      took: string[];
      /** Which tab sent it, and its turn running the queue (a new one after a takeover). */
      leader?: string;
    }
  /** A tab that doesn't run the queue added files: the running tab takes them on. */
  | {
      type: 'add';
      userId: string;
      entries: StoredEntry[];
      files: Array<[string, Blob]>;
      holdMs: number;
    }
  /** A change tapped in a tab that doesn't run the queue. */
  | { type: 'call'; userId: string; call: TabCall }
  /** A tab opened: the running tab sends its state. */
  | { type: 'hello'; userId: string }
  /** Signed out in one tab: every tab drops the queue. */
  | { type: 'cleared'; userId: string };

export type TabCall =
  | { name: 'moveTo'; ids: string[]; trip: { id: string; name: string } }
  | { name: 'hold'; ids: string[]; ms: number }
  | { name: 'setDetails'; ids: string[]; details: BatchDetails }
  | { name: 'retry'; id: string }
  | { name: 'remove'; id: string }
  | { name: 'repick'; id: string; file: File }
  | { name: 'clearFinished' }
  /** The person came back to a tab that doesn't run the queue: everything waiting goes now. */
  | { name: 'retryAll' };

/** One tab runs the queue; the others talk to it (lib's browserTabs, or a fake in tests). */
export interface QueueTabs {
  /** Waits to run the queue; `granted` once this tab may. The function returned lets go. */
  lead(name: string, granted: () => void): () => void;
  post(message: TabMessage): void;
  listen(handler: (message: TabMessage) => void): () => void;
}

/** Web Locks and BroadcastChannel, when the browser has both (else each tab runs its own). */
export function browserTabs(): QueueTabs | undefined {
  if (typeof navigator === 'undefined' || !navigator.locks) return undefined;
  if (typeof BroadcastChannel === 'undefined') return undefined;
  const channel = new BroadcastChannel('dg-media-queue');
  return {
    lead(name, granted) {
      const abort = new AbortController();
      const held: { release: (() => void) | null } = { release: null };
      navigator.locks
        .request(name, { signal: abort.signal }, () => {
          granted();
          return new Promise<void>((resolve) => {
            held.release = resolve;
          });
        })
        .catch(() => undefined);
      return () => {
        if (held.release) held.release();
        else abort.abort();
      };
    },
    post(message) {
      try {
        channel.postMessage(message);
      } catch {
        // A file the browser can't pass on: that tab keeps it until it runs the queue itself.
      }
    },
    listen(handler) {
      const on = (e: MessageEvent<TabMessage>) => handler(e.data);
      channel.addEventListener('message', on);
      return () => channel.removeEventListener('message', on);
    },
  };
}

/**
 * A tab hands files added in it to each running tab this many times at most (then keeps them, and
 * hands them over again only if another tab takes over).
 */
const HAND_OVER_TRIES = 5;

/**
 * How long the note that an entry was removed stays on the device (a tab that added it and missed
 * the removal can't bring it back meanwhile).
 */
export const REMOVED_NOTE_MS = 7 * 24 * 60 * 60 * 1000;

/** Looks again this long after saving for a duplicate the server found while processing. */
export const FOLLOW_UP_MS = [15_000, 60_000];

/** The longest a file is held before it starts (while the trip list is open, in DropZone). */
export const MEDIA_HOLD_MAX_MS = 10 * 60_000;

interface Active {
  id: string;
  phase: 'hash' | 'upload' | 'save';
  abort: AbortController;
  /** Why it was stopped from here: the entry was removed, or a photo goes first. */
  cancelled: 'removed' | 'preempted' | null;
}

export class MediaQueueEngine {
  private items: StoredEntry[] = [];
  private readonly files = new Map<string, Blob>();
  private readonly previews = new Map<string, string>();
  private readonly progress = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private view: MediaQueue;
  private active: Active | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerAt = 0;
  /** After a 429, nothing starts before this (any entry). */
  private pausedUntil = 0;
  /** Whether this tab runs the queue (with other tabs, only the one holding the lock does). */
  private leading: boolean;
  private letGo: (() => void) | null = null;
  /**
   * The lead() call waiting for (or holding) the lock: a takeover runs on only for its own call,
   * so one that let go and asked again meanwhile doesn't run the queue without the lock.
   */
  private leadTurn: object | null = null;
  /**
   * Granted the lock and reading the queue back (for this lead() call): what other tabs send
   * waits for it.
   */
  private taking: object | null = null;
  private held: TabMessage[] = [];
  /**
   * Entries added here and handed to the running tab, until a 'state' shows them finished or
   * removed: kept (with their files) through states that lack them, and handed over again to a
   * running tab that hasn't shown them yet (the tab that had them closed before writing them
   * down, or none ran the queue just then). `entry` is as the last state showed it.
   */
  private readonly own = new Map<
    string,
    { entry: StoredEntry; shownBy: Set<string>; to: string | null; sent: number }
  >();
  /** This tab's turn running the queue (sent with each state), and the last one heard from. */
  private readonly tabId = newClientId();
  private turns = 0;
  private turn = '';
  private lastLeader: string | null = null;
  /** 'needs-file' entries whose file this tab sent to the running tab (`lastLeader`). */
  private readonly repicked = new Set<string>();
  /** Removed here: a late hand-over from another tab doesn't bring them back. */
  private readonly removed = new Set<string>();
  /** Ids handed over by other tabs since the last state (the next state says so). */
  private took: string[] = [];
  private readonly unlisten: () => void;
  private broadcastTimer: ReturnType<typeof setTimeout> | null = null;
  /** Another tab signed out: this queue has stopped (the app drops it). */
  onCleared: () => void = () => undefined;
  /**
   * Bumped each time the queue learns the browser may no longer be signed in as this person (a
   * 401, or another tab started for someone else); nothing is sent until resume() with the
   * latest. 0: not paused.
   */
  private lost = 0;
  private lostCount = 0;
  /**
   * The browser may no longer be signed in as this person: the app asks the server who is, and
   * calls resume() if it's still them (with `lostAt`, read before asking).
   */
  onSessionLost: () => void = () => undefined;
  private readonly now: () => number;
  private readonly online: () => boolean;
  readonly ready: Promise<void>;
  /** Called with each item the server saved (the app refreshes Media). */
  onSaved: (item: MediaItem) => void = () => undefined;

  constructor(
    readonly userId: string,
    private readonly deps: QueueDeps,
  ) {
    this.now = deps.now ?? (() => Date.now());
    this.online = deps.online ?? (() => typeof navigator === 'undefined' || navigator.onLine);
    this.leading = !deps.tabs;
    this.view = this.makeView();
    this.unlisten = deps.tabs?.listen((m) => this.fromTab(m)) ?? (() => undefined);
    this.ready = this.load();
  }

  /** Whether this tab runs the queue (tests). */
  get isLeading(): boolean {
    return this.leading;
  }

  /** Whether the queue waits to hear it's still this person signed in (0: it doesn't). */
  get lostAt(): number {
    return this.lost;
  }

  /**
   * The browser's sign-in may not be this person's any more (an expired session's tab, then
   * someone else signing in, would send their files as that person): nothing goes until the app
   * has checked.
   */
  private sessionLost(): void {
    if (this.stopped) return;
    this.lost = ++this.lostCount;
    if (this.active) {
      this.active.cancelled = 'preempted';
      this.active.abort.abort();
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.onSessionLost();
  }

  /** The server says it's still this person (asked after `since`): the queue carries on. */
  resume(since: number): void {
    if (!this.lost || since !== this.lost) return;
    this.lost = 0;
    this.kick();
  }

  // ---- Other tabs ----

  private fromTab(m: TabMessage): void {
    if (this.stopped) return;
    if (m.userId !== this.userId) {
      // Another tab started for someone else: the browser's sign-in is theirs now.
      if (m.type === 'hello') this.sessionLost();
      return;
    }
    if (m.type === 'cleared') {
      this.stop();
      this.onCleared();
      return;
    }
    if (this.leading) {
      if (m.type === 'hello') this.broadcast();
      else if (m.type === 'add') this.takeOn(m.entries, new Map(m.files), m.holdMs);
      else if (m.type === 'call') this.run(m.call);
      return;
    }
    if (this.taking) {
      // Taking over: runs once this tab has the queue (dropping it would lose the files).
      if (m.type !== 'state') this.held.push(m);
      return;
    }
    if (m.type === 'state') this.mirror(m.entries, m.progress, m.took, m.leader ?? '?');
  }

  /** What other tabs sent while this one was taking over, now that it runs the queue. */
  private catchUp(): void {
    const held = this.held;
    this.held = [];
    for (const m of held) this.fromTab(m);
    this.broadcast();
  }

  /** Runs a change here (this tab runs the queue) or passes it on (another tab does). */
  private pass(call: TabCall): boolean {
    if (this.leading || !this.deps.tabs) return false;
    // Taking over: no other tab runs the queue, so it runs here once this tab does.
    if (this.taking) this.held.push({ type: 'call', userId: this.userId, call });
    else this.deps.tabs.post({ type: 'call', userId: this.userId, call });
    return true;
  }

  private run(c: TabCall): void {
    if (c.name === 'moveTo') this.moveTo(c.ids, c.trip);
    else if (c.name === 'hold') this.hold(c.ids, c.ms);
    else if (c.name === 'setDetails') this.setDetails(c.ids, c.details);
    else if (c.name === 'retry') this.retry(c.id);
    else if (c.name === 'remove') this.remove(c.id);
    else if (c.name === 'repick') this.repick(c.id, c.file);
    else if (c.name === 'retryAll') this.retryAll();
    else this.clearFinished();
  }

  /**
   * Tells the other tabs what the queue looks like now (a few times a second at most; `now`: at
   * once, as after a removal, so a tab closed right after it can't leave the others behind).
   */
  private broadcast(now = false): void {
    const tabs = this.deps.tabs;
    if (!tabs || !this.leading || this.stopped) return;
    const post = () => {
      this.broadcastTimer = null;
      if (!this.leading || this.stopped) return;
      tabs.post({
        type: 'state',
        userId: this.userId,
        entries: this.items,
        progress: [...this.progress],
        took: this.took,
        leader: this.turn,
      });
      this.took = [];
    };
    if (now) {
      if (this.broadcastTimer) clearTimeout(this.broadcastTimer);
      post();
    } else if (!this.broadcastTimer) {
      this.broadcastTimer = setTimeout(post, 200);
    }
  }

  /**
   * The running tab's entries, shown here. Entries added here stay (with their files) until a
   * state shows them finished, or lacks them after showing them (removed); a running tab that
   * lacks them, or asks for a file this tab has, gets it.
   */
  private mirror(
    entries: StoredEntry[],
    progress: Array<[string, number]>,
    took: string[],
    leader: string,
  ): void {
    if (leader !== this.lastLeader) this.repicked.clear();
    this.lastLeader = leader;
    const listed = new Map(entries.map((e) => [e.id, e]));
    const lacking: StoredEntry[] = [];
    for (const [id, u] of [...this.own]) {
      const e = listed.get(id);
      if (e) {
        if (FINISHED.has(e.status)) this.own.delete(id);
        else {
          u.shownBy.add(leader);
          // As a tab taking over would read it back (this tab has its file).
          u.entry = restored(e, true);
        }
      } else if (u.shownBy.has(leader) || took.includes(id)) {
        // That tab had it and doesn't now: removed (there or in another tab).
        this.own.delete(id);
      } else {
        lacking.push(u.entry);
      }
    }
    this.items = [...entries, ...lacking];
    this.progress.clear();
    for (const [id, p] of progress) this.progress.set(id, p);
    for (const id of [...this.files.keys()]) {
      const e = this.find(id);
      if (!e || FINISHED.has(e.status)) {
        this.files.delete(id);
        this.dropPreview(id);
      }
    }
    this.changed();
    this.handOver(lacking, leader);
    this.giveFiles(entries);
  }

  /** Hands entries added here to the running tab (again, a few times at most per running tab). */
  private handOver(entries: StoredEntry[], leader: string): void {
    const tabs = this.deps.tabs;
    const send = entries.filter((e) => {
      const u = this.own.get(e.id);
      if (!u || !this.files.has(e.id)) return false;
      if (u.to !== leader) {
        u.to = leader;
        u.sent = 0;
      }
      if (u.sent >= HAND_OVER_TRIES) return false;
      u.sent++;
      return true;
    });
    if (!tabs || !send.length) return;
    tabs.post({
      type: 'add',
      userId: this.userId,
      entries: send,
      files: send.map((e) => [e.id, this.files.get(e.id)!]),
      holdMs: 0,
    });
  }

  /** The running tab lost a file this tab has (it couldn't keep it): this tab picks it again. */
  private giveFiles(entries: StoredEntry[]): void {
    const tabs = this.deps.tabs;
    if (!tabs) return;
    for (const e of entries) {
      const file = this.files.get(e.id);
      if (e.status !== 'needs-file' || !file || this.repicked.has(e.id)) continue;
      if (!(file instanceof File) || !fileMatches(e, file)) continue;
      this.repicked.add(e.id);
      tabs.post({ type: 'call', userId: this.userId, call: { name: 'repick', id: e.id, file } });
    }
  }

  /** Becomes the tab that runs the queue: picks it up from the store, plus files added here. */
  private async takeOver(turn: object): Promise<void> {
    this.taking = turn;
    try {
      await this.takeOverNow(turn);
    } finally {
      // (A later lead() call's takeover, if one started meanwhile, finishes on its own.)
      if (this.taking === turn) {
        this.taking = null;
        if (this.leading) this.catchUp();
        else this.held = [];
      }
    }
  }

  private async takeOverNow(turn: object): Promise<void> {
    await this.ready;
    // Nothing runs here until the queue is read back (what this tab shows may be a moment old).
    try {
      const stored = await this.deps.store.entries(this.userId);
      // Removed in a tab that closed before the others heard: they don't come back.
      const now = this.now();
      for (const n of await this.deps.store.buried(this.userId)) {
        if (n.at < now - REMOVED_NOTE_MS) void this.deps.store.remove(n.id).catch(() => undefined);
        else this.removed.add(n.id);
      }
      const back: StoredEntry[] = [];
      for (const e of stored) {
        let file = this.files.get(e.id) ?? null;
        if (!file && e.kept && !FINISHED.has(e.status)) file = await this.deps.store.getFile(e.id);
        if (file) this.setFile(e.id, file, e.kind);
        back.push(this.stillHeld(e, restored(e, !!file), now));
      }
      // Added here just as the other tab closed, before it wrote them down.
      const known = new Set(stored.map((e) => e.id));
      const mine = this.items.filter(
        (e) =>
          !known.has(e.id) &&
          !this.removed.has(e.id) &&
          this.files.has(e.id) &&
          !FINISHED.has(e.status),
      );
      // Let go meanwhile (signed out, the app closed, or let go and asked again).
      if (this.stopped || this.leadTurn !== turn) return;
      this.becomeLeader();
      // (Still as added: nothing ran them here.)
      this.items = [...back, ...mine];
      for (const id of [...this.files.keys()]) {
        if (!this.find(id)) {
          this.files.delete(id);
          this.dropPreview(id);
        }
      }
      for (const e of mine) this.persist(e);
      void this.keep(mine).then(() => this.kick());
      this.changed();
    } catch {
      // Storage unreadable: carry on with what this tab has.
      if (this.stopped || this.leadTurn !== turn) return;
      this.becomeLeader();
    }
    this.kick();
  }

  /**
   * A file held before it started (dropped, or while a trip is being chosen in some tab) stays
   * held when another tab takes over: the hold as stored, or as the running tab last showed it.
   * (After a restart nothing is held: no trip list is open then.)
   */
  private stillHeld(e: StoredEntry, back: StoredEntry, now: number): StoredEntry {
    if (back.status !== 'waiting' || e.attempts > 0 || e.uploaded || e.uploadId) return back;
    const until = Math.min(
      Math.max(e.nextAt, this.find(e.id)?.nextAt ?? 0),
      now + MEDIA_HOLD_MAX_MS,
    );
    return until > now ? { ...back, nextAt: until } : back;
  }

  private becomeLeader(): void {
    this.leading = true;
    this.turn = `${this.tabId}:${++this.turns}`;
    this.own.clear();
    this.repicked.clear();
  }

  private async load(): Promise<void> {
    try {
      const stored = await this.deps.store.entries(this.userId);
      const back: StoredEntry[] = [];
      for (const e of stored) {
        if (this.items.some((i) => i.id === e.id)) continue;
        const file = e.kept && !FINISHED.has(e.status) ? await this.deps.store.getFile(e.id) : null;
        if (file) this.setFile(e.id, file, e.kind);
        back.push(restored(e, !!file));
      }
      if (this.stopped) return;
      this.items = [...back, ...this.items];
      this.changed();
    } catch {
      // Storage unreadable: start empty.
    }
  }

  // ---- Reading ----

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getView = (): MediaQueue => this.view;

  /** The stored form of every entry (tests). */
  stored(): readonly StoredEntry[] {
    return this.items;
  }

  private changed(): void {
    this.view = this.makeView();
    this.listeners.forEach((l) => l());
    this.broadcast();
  }

  private makeView(): MediaQueue {
    // No signal at all: everything still to send says it's waiting for it.
    const noSignal = !this.online();
    const entries = queueOrder(this.items).map((e): QueueEntry => ({
      id: e.id,
      tripId: e.tripId,
      tripName: e.tripName,
      name: e.name,
      size: e.size,
      kind: e.kind,
      status: e.status,
      progress: this.progress.get(e.id) ?? (FINISHED.has(e.status) ? 1 : 0),
      error: e.error,
      duplicateOf: e.duplicateOf,
      mediaId: e.mediaId,
      previewUrl: this.previews.get(e.id) ?? null,
      lastModified: e.lastModified,
      addedAt: e.addedAt,
      offline: e.offline || (noSignal && e.status === 'waiting'),
    }));
    return {
      entries,
      waiting: waitingCount(entries),
      add: this.add,
      moveTo: this.moveTo,
      hold: this.hold,
      setDetails: this.setDetails,
      retry: this.retry,
      remove: this.remove,
      repick: this.repick,
      clearFinished: this.clearFinished,
    };
  }

  // ---- Files and previews ----

  private setFile(id: string, file: Blob, kind: 'photo' | 'video'): void {
    this.files.set(id, file);
    if (kind === 'photo' && !this.previews.has(id)) {
      const create = this.deps.previews?.create ?? ((b: Blob) => URL.createObjectURL(b));
      try {
        this.previews.set(id, create(file));
      } catch {
        // No preview (old browser): the list shows an icon.
      }
    }
  }

  private dropPreview(id: string): void {
    const url = this.previews.get(id);
    if (!url) return;
    this.previews.delete(id);
    (this.deps.previews?.revoke ?? ((u: string) => URL.revokeObjectURL(u)))(url);
  }

  private hasFile = (id: string) => this.files.has(id);

  /** Who uploaded it first: their nickname, or "you". */
  private nameOf(p: { id: string; nickname: string }): string {
    return p.id === this.userId ? 'you' : p.nickname;
  }

  // ---- Saving ----

  private persist(e: StoredEntry): void {
    // Only the tab running the queue writes it down (the others show its entries).
    if (this.stopped || !this.leading) return;
    void this.deps.store.putEntry(e).catch(() => undefined);
  }

  private find(id: string): StoredEntry | undefined {
    return this.items.find((i) => i.id === id);
  }

  /** Updates an entry (if it's still there); `save` writes it to the store too. */
  private update(id: string, change: Partial<StoredEntry>, save = true): StoredEntry | null {
    const e = this.find(id);
    if (!e) return null;
    const next = { ...e, ...change };
    this.items = this.items.map((i) => (i.id === id ? next : i));
    if (save) this.persist(next);
    this.changed();
    return next;
  }

  // ---- Changes from the screens ----

  add = (
    files: File[],
    trip: { id: string; name: string },
    details: BatchDetails | readonly BatchDetails[] = NO_DETAILS,
    opts: { holdMs?: number } = {},
  ): { ids: string[]; refused: string[] } => {
    const now = this.now();
    const ids: string[] = [];
    const refused: string[] = [];
    const added: StoredEntry[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i]!;
      const fileDetails = Array.isArray(details) ? (details[i] ?? NO_DETAILS) : details;
      if (refusalOf(file)) {
        refused.push(file.name);
        continue;
      }
      // A file the queue lost after a restart, picked again from the usual picker: it finishes.
      const lost = this.items.find(
        (e) => e.tripId === trip.id && e.status === 'needs-file' && fileMatches(e, file),
      );
      if (lost) {
        this.repick(lost.id, file);
        ids.push(lost.id);
        continue;
      }
      // The same file picked twice for the same trip goes once.
      const again = [...this.items, ...added].some(
        (e) =>
          e.tripId === trip.id &&
          e.name === file.name &&
          e.size === file.size &&
          e.lastModified === file.lastModified &&
          e.status !== 'failed',
      );
      if (again) continue;
      const kind = mediaKindOf(file)!;
      const entry: StoredEntry = {
        id: newClientId(),
        userId: this.userId,
        tripId: trip.id,
        tripName: trip.name,
        name: file.name,
        size: file.size,
        mime: file.type || 'application/octet-stream',
        kind,
        status: 'waiting',
        error: null,
        duplicateOf: null,
        mediaId: null,
        lastModified: file.lastModified,
        // Keeps the picked order even when several arrive in the same millisecond.
        addedAt: now + added.length / 1000,
        details: {
          caption: fileDetails.caption,
          tags: [...fileDetails.tags],
          hashtags: [...fileDetails.hashtags],
        },
        uploadId: null,
        uploaded: false,
        sha256: null,
        checked: false,
        kept: false,
        attempts: 0,
        nextAt: now + (opts.holdMs ?? 0),
        offline: false,
        followUpAt: null,
        followUps: 0,
      };
      this.setFile(entry.id, file, kind);
      added.push(entry);
      ids.push(entry.id);
    }
    if (!added.length) return { ids, refused };
    if (!this.leading && this.deps.tabs) {
      // Another tab runs the queue: it gets the entries and their files (this tab keeps the
      // files too, in case it has to take over).
      this.items = [...this.items, ...added];
      for (const e of added) {
        this.own.set(e.id, { entry: e, shownBy: new Set(), to: this.lastLeader, sent: 1 });
      }
      this.changed();
      this.deps.tabs.post({
        type: 'add',
        userId: this.userId,
        entries: added,
        files: added.map((e) => [e.id, this.files.get(e.id)!]),
        holdMs: opts.holdMs ?? 0,
      });
      return { ids, refused };
    }
    this.adopt(added, opts.holdMs ?? 0);
    return { ids, refused };
  };

  /** New entries join the queue: written down, files kept, and started (or held). */
  private adopt(added: StoredEntry[], holdMs: number): void {
    this.items = [...this.items, ...added];
    this.changed();
    // The entries are written first (cheap), then the files one by one; uploading starts at once
    // rather than after every file has been copied.
    for (const e of added) this.persist(e);
    void this.keep(added).then(() => this.kick());
    if (holdMs) this.wakeAt(this.now() + holdMs);
    else this.kick();
  }

  /** Entries another tab added, with their files. */
  private takeOn(entries: StoredEntry[], files: Map<string, Blob>, holdMs: number): void {
    if (this.deps.tabs) {
      this.took.push(...entries.map((e) => e.id));
      this.broadcast();
    }
    const fresh = entries.filter(
      (e) => e.userId === this.userId && !this.find(e.id) && !this.removed.has(e.id),
    );
    for (const e of fresh) {
      const file = files.get(e.id);
      if (file) this.setFile(e.id, file, e.kind);
    }
    if (fresh.length) this.adopt(fresh, holdMs);
  }

  /** Writes files small enough to keep, so their uploads survive a restart. */
  private async keep(added: StoredEntry[]): Promise<void> {
    const done = (id: string) => {
      const e = this.find(id);
      return !e || e.uploaded || FINISHED.has(e.status);
    };
    for (const e of added) {
      if (this.stopped) return;
      const file = this.files.get(e.id);
      if (!file || e.size > MEDIA_QUEUE_KEEP_MAX_BYTES || done(e.id)) continue;
      try {
        await this.deps.store.putFile(e.id, file);
      } catch {
        // Storage full: it still uploads while the app stays open.
        continue;
      }
      // Sent (or removed) while its file was being written: the copy isn't needed.
      if (this.stopped || done(e.id)) {
        void this.deps.store.removeFile(e.id).catch(() => undefined);
        continue;
      }
      this.update(e.id, { kept: true });
    }
  }

  moveTo = (ids: string[], trip: { id: string; name: string }): string[] => {
    if (this.pass({ name: 'moveTo', ids, trip })) {
      // What the running tab will move, as far as this one can tell.
      const busy = this.items.find((e) => e.status === 'uploading' || e.status === 'saving');
      return ids.filter((id) => {
        const e = this.find(id);
        return !!e && (e.tripId === trip.id || canMove(e, busy?.id ?? null));
      });
    }
    const activeUpload = this.active && this.active.phase !== 'hash' ? this.active.id : null;
    const moved: string[] = [];
    const again: StoredEntry[] = [];
    for (const id of ids) {
      const e = this.find(id);
      if (!e) continue;
      if (e.tripId === trip.id) {
        moved.push(id);
        continue;
      }
      if (!canMove(e, activeUpload)) continue;
      moved.push(id);
      this.update(id, {
        tripId: trip.id,
        tripName: trip.name,
        status: 'waiting',
        checked: false,
        duplicateOf: null,
        mediaId: null,
        error: null,
      });
      // A duplicate in one trip may not be in the other: its file is needed again.
      if (!this.files.has(id)) this.update(id, { status: 'needs-file' });
      // A duplicate's kept copy was let go: keep it again, so a restart doesn't lose it.
      else if (e.status === 'duplicate') again.push(this.find(id)!);
    }
    if (again.length) void this.keep(again).then(() => this.kick());
    this.kick();
    return moved;
  };

  hold = (ids: string[], ms: number): void => {
    if (this.pass({ name: 'hold', ids, ms })) return;
    const now = this.now();
    const activeUpload = this.active && this.active.phase !== 'hash' ? this.active.id : null;
    for (const id of ids) {
      const e = this.find(id);
      // Only files that haven't started, and aren't waiting to try again after a failure.
      if (!e || e.status !== 'waiting' || e.attempts > 0 || !canMove(e, activeUpload)) continue;
      // Written down, so a tab that takes over keeps holding it.
      this.update(id, { nextAt: now + ms });
    }
    if (ms > 0) this.wakeAt(now + ms);
    else this.kick();
  };

  setDetails = (ids: string[], details: BatchDetails): void => {
    if (this.pass({ name: 'setDetails', ids, details })) return;
    for (const id of ids) {
      const e = this.find(id);
      if (e && takesDetails(e)) this.update(id, { details: { ...details } });
    }
  };

  retry = (id: string): void => {
    if (this.pass({ name: 'retry', id })) return;
    const e = this.find(id);
    if (!e || e.status !== 'failed') return;
    const hasFile = e.uploaded || this.files.has(id);
    this.update(id, {
      status: hasFile ? 'waiting' : 'needs-file',
      error: null,
      attempts: 0,
      offline: false,
      nextAt: this.now(),
    });
    this.kick();
  };

  remove = (id: string): void => {
    if (this.pass({ name: 'remove', id })) {
      // Gone from the list at once; the running tab confirms.
      this.own.delete(id);
      this.items = this.items.filter((i) => i.id !== id);
      this.files.delete(id);
      this.dropPreview(id);
      this.changed();
      return;
    }
    this.drop(id);
    // The other tabs hear at once (this one may be closed right after).
    this.broadcast(true);
  };

  /** Removes an entry here (this tab runs the queue), leaving a note that it was removed. */
  private drop(id: string): void {
    if (this.active?.id === id) {
      this.active.cancelled = 'removed';
      this.active.abort.abort();
    }
    this.removed.add(id);
    this.items = this.items.filter((i) => i.id !== id);
    this.files.delete(id);
    this.progress.delete(id);
    this.dropPreview(id);
    void this.deps.store.bury(id, this.userId, this.now()).catch(() => undefined);
    this.changed();
  }

  repick = (id: string, file: File): void => {
    const e = this.find(id);
    if (!e || e.status !== 'needs-file' || !fileMatches(e, file)) return;
    if (this.pass({ name: 'repick', id, file })) {
      this.setFile(id, file, e.kind);
      return;
    }
    this.setFile(id, file, e.kind);
    this.update(id, { status: 'waiting', error: null, attempts: 0, nextAt: this.now() });
    void this.keep([this.find(id)!]).then(() => this.kick());
  };

  clearFinished = (): void => {
    if (this.pass({ name: 'clearFinished' })) return;
    for (const e of this.items.filter((i) => FINISHED.has(i.status))) this.drop(e.id);
    this.broadcast(true);
  };

  // ---- Running ----

  /** Signal came back, or the app is on screen again: everything waiting goes now. */
  retryAll(): void {
    if (this.pass({ name: 'retryAll' })) return;
    const now = this.now();
    this.items = this.items.map((e) =>
      e.status === 'waiting' && e.nextAt > now && e.attempts > 0 ? { ...e, nextAt: now } : e,
    );
    this.changed();
    this.kick();
  }

  /** Looks for work (and lets a photo go before a video that's uploading). */
  kick(): void {
    if (this.stopped) return;
    const a = this.active;
    if (a && a.phase === 'upload' && !a.cancelled) {
      const e = this.find(a.id);
      const now = this.now();
      if (
        e?.kind === 'video' &&
        this.items.some((i) => i.kind === 'photo' && isRunnable(i, now, this.hasFile))
      ) {
        // Resumable: the video carries on from where it stopped once the photos are up.
        a.cancelled = 'preempted';
        a.abort.abort();
      }
    }
    void this.pump();
  }

  /** Works through what's due, one at a time. Calls while it runs make it look again. */
  pump(): Promise<void> {
    // Another tab runs the queue.
    if (!this.leading) return this.running ?? Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      await this.ready;
      do {
        this.again = false;
        await this.work();
      } while (this.again && !this.stopped);
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** Resolves once the queue has nothing it can do right now (tests). */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  private async work(): Promise<void> {
    while (!this.stopped && this.leading && !this.lost) {
      if (!this.online()) return;
      await this.followUps();
      const now = this.now();
      // "Too many uploads": nothing goes until the server said it would take more.
      if (now < this.pausedUntil) break;
      const next = nextToRun(this.items, now, this.hasFile);
      if (!next) break;
      const ok = await this.runOne(next);
      // No signal: the rest would fail the same way, so wait for the next try.
      if (!ok) break;
    }
    this.scheduleWake();
  }

  /** Runs one entry through hashing, uploading and saving. False when it should wait. */
  private async runOne(first: StoredEntry): Promise<boolean> {
    let e = first;
    if (!e.uploaded && needsHash(e)) {
      const ok = await this.checkDuplicates(e);
      if (!ok) return false;
      const after = this.find(e.id);
      if (!after || after.status !== 'waiting' || !after.checked) return true;
      e = after;
    } else if (!e.checked) {
      e = this.update(e.id, { checked: true }) ?? e;
    }
    const active: Active = {
      id: e.id,
      phase: 'upload',
      abort: new AbortController(),
      cancelled: null,
    };
    this.active = active;
    // Uploaded on an earlier try: if saving finds the upload gone, it goes up again.
    const uploadedBefore = e.uploaded;
    try {
      if (!e.uploaded) {
        const blob = this.files.get(e.id);
        if (!blob) {
          this.update(e.id, { status: 'needs-file' });
          return true;
        }
        this.update(e.id, { status: 'uploading', offline: false }, false);
        const uploadId = await runUpload({
          transport: this.deps.transport,
          blob,
          meta: { purpose: 'media', mime: e.mime, tripId: e.tripId, name: e.name },
          id: e.uploadId,
          onStarted: (id) => void this.update(e.id, { uploadId: id }),
          onProgress: (received, size) => this.setProgress(e.id, size ? received / size : 1),
          signal: active.abort.signal,
        });
        e = this.update(e.id, { uploadId, uploaded: true }) ?? e;
      }
      if (active.cancelled) throw new DOMException('Stopped', 'AbortError');
      active.phase = 'save';
      const current = this.update(e.id, { status: 'saving' }, false) ?? e;
      const item = await this.deps.create({
        tripId: current.tripId,
        uploadId: current.uploadId!,
        caption: current.details.caption,
        tags: current.details.tags,
        hashtags: current.details.hashtags,
        lastModified: current.lastModified > 0 ? current.lastModified : undefined,
        sha256: current.sha256 ?? undefined,
      });
      this.saved(current.id, item);
      return true;
    } catch (err) {
      if (active.cancelled === 'removed' || this.stopped) return true;
      if (active.cancelled === 'preempted' || signedOutError(err)) {
        this.update(e.id, { status: 'waiting' }, false);
        if (!active.cancelled) this.sessionLost();
        return !this.lost;
      }
      const current = this.find(e.id);
      if (!current) return true;
      if (active.phase === 'save' && uploadedBefore && uploadGone(err)) {
        this.update(e.id, reupload(current, this.files.has(e.id), this.now()));
        return true;
      }
      this.update(e.id, this.paused(afterFailure(current, err, this.now()), err));
      return failureKind(err) !== 'retry';
    } finally {
      this.progress.delete(e.id);
      if (this.active === active) this.active = null;
    }
  }

  /** The server has it: done (or a duplicate it found), and the file isn't needed any more. */
  private saved(id: string, item: MediaItem): void {
    const now = this.now();
    if (item.status === 'duplicate') {
      this.update(id, {
        status: 'duplicate',
        duplicateOf: item.duplicateOf ? this.nameOf(item.duplicateOf.uploader) : null,
        mediaId: item.duplicateOf?.id ?? item.id,
        error: null,
        offline: false,
      });
    } else {
      this.update(id, {
        status: 'done',
        mediaId: item.id,
        error: null,
        offline: false,
        followUpAt: item.status === 'processing' ? now + FOLLOW_UP_MS[0]! : null,
        followUps: 0,
      });
    }
    this.files.delete(id);
    void this.deps.store.removeFile(id).catch(() => undefined);
    this.onSaved(item);
  }

  /** Hashes a group of files and asks the server which are already in the trip. */
  private async checkDuplicates(first: StoredEntry): Promise<boolean> {
    const group = checkGroup(this.items, first, this.now(), this.hasFile);
    const tripId = first.tripId;
    const active: Active = {
      id: first.id,
      phase: 'hash',
      abort: new AbortController(),
      cancelled: null,
    };
    this.active = active;
    try {
      const hashes = new Map<string, string>();
      for (const g of group) {
        const e = this.find(g.id);
        const blob = this.files.get(g.id);
        if (!e || !blob || e.tripId !== tripId) continue;
        if (e.sha256) {
          hashes.set(e.id, e.sha256);
          continue;
        }
        this.update(e.id, { status: 'checking' }, false);
        try {
          const sha = await this.deps.hash(blob);
          hashes.set(e.id, sha);
          this.update(e.id, { sha256: sha, status: 'waiting' });
        } catch {
          // Unreadable here (it may fail to upload too, with a clearer message): skip the check.
          this.update(e.id, { checked: true, status: 'waiting' });
        }
        if (this.stopped) return true;
      }
      if (!hashes.size) return true;
      const result = await this.deps.check(tripId, [...new Set(hashes.values())]);
      const found = new Map(result.duplicates.map((d) => [d.sha256, d]));
      for (const [id, sha] of hashes) {
        const e = this.find(id);
        // Moved to another trip meanwhile: that trip gets its own check.
        if (!e || e.tripId !== tripId || e.status !== 'waiting') continue;
        const dup = found.get(sha);
        if (dup) {
          this.update(id, {
            status: 'duplicate',
            duplicateOf: this.nameOf(dup.uploader),
            mediaId: dup.mediaId,
            checked: true,
            kept: false,
          });
          // The file stays in memory (Change trip may still move it), not on the device.
          void this.deps.store.removeFile(id).catch(() => undefined);
        } else {
          this.update(id, { checked: true });
        }
      }
      return true;
    } catch (err) {
      for (const g of group) {
        const e = this.find(g.id);
        if (e?.status === 'checking') this.update(e.id, { status: 'waiting' }, false);
      }
      if (signedOutError(err)) {
        this.sessionLost();
        return false;
      }
      // No signal: the first waits and tries again. A refusal (the trip is gone, or can't be
      // added to any more) is the same for every file of the group: each says so.
      const failing = failureKind(err) === 'stop' ? group.map((g) => g.id) : [first.id];
      for (const id of failing) {
        const current = this.find(id);
        if (current && current.tripId === tripId && current.status === 'waiting') {
          this.update(id, this.paused(afterFailure(current, err, this.now()), err));
        }
      }
      return failureKind(err) !== 'retry';
    } finally {
      if (this.active === active) this.active = null;
    }
  }

  /** Saved items the server was still processing: did it find a duplicate? Asked twice at most. */
  private async followUps(): Promise<void> {
    const now = this.now();
    for (const e of this.items) {
      if (this.stopped) return;
      if (e.status !== 'done' || e.followUpAt === null || e.followUpAt > now || !e.mediaId)
        continue;
      try {
        const item = await this.deps.fetchItem(e.mediaId);
        if (item.status === 'duplicate') {
          this.update(e.id, {
            status: 'duplicate',
            duplicateOf: item.duplicateOf ? this.nameOf(item.duplicateOf.uploader) : null,
            mediaId: item.duplicateOf?.id ?? e.mediaId,
            followUpAt: null,
          });
          this.onSaved(item);
        } else {
          const n = e.followUps + 1;
          const later = item.status === 'processing' ? FOLLOW_UP_MS[n] : undefined;
          this.update(e.id, { followUps: n, followUpAt: later ? now + later : null });
        }
      } catch (err) {
        if (signedOutError(err)) return this.sessionLost();
        this.update(e.id, { followUpAt: null });
      }
    }
  }

  /** After a 429: the whole queue waits, and the entry that got it waits at least as long. */
  private paused(next: StoredEntry, err: unknown): StoredEntry {
    const pause = rateLimitPause(err, next.attempts);
    if (pause === null) return next;
    this.pausedUntil = Math.max(this.pausedUntil, this.now() + pause);
    return { ...next, nextAt: Math.max(next.nextAt, this.pausedUntil) };
  }

  private setProgress(id: string, fraction: number): void {
    const before = Math.floor((this.progress.get(id) ?? -1) * 100);
    this.progress.set(id, Math.max(0, Math.min(1, fraction)));
    if (Math.floor(fraction * 100) !== before) this.changed();
  }

  // ---- Timers ----

  private wakeAt(at: number): void {
    if (this.stopped) return;
    const when = this.now() + Math.max(0, Math.min(at - this.now(), RETRY_EVERY_MS));
    // A wake-up already set for sooner stays (it looks again then).
    if (this.timer && this.timerAt <= when) return;
    if (this.timer) clearTimeout(this.timer);
    this.timerAt = when;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.kick();
    }, when - this.now());
  }

  /** Wakes up for the next retry or follow-up (checking every 15 s at most). */
  private scheduleWake(): void {
    if (this.lost) return;
    const times = this.items.flatMap((e) => {
      if (e.status === 'done' && e.followUpAt !== null) return [e.followUpAt];
      if (e.status === 'waiting' && (e.uploaded || this.files.has(e.id))) {
        return [Math.max(e.nextAt, this.pausedUntil)];
      }
      return [];
    });
    if (!times.length) return;
    this.wakeAt(Math.min(...times));
  }

  /** Runs while the app is open: on the online event, when the app is back on screen, and on timers. */
  start(): () => void {
    const kick = () => {
      // Waiting to hear who's signed in (no signal when it asked): asks again.
      if (this.lost) this.onSessionLost();
      if (document.visibilityState === 'visible') this.retryAll();
      else this.changed();
    };
    // Signal gone: the list says so at once (uploads stop by themselves).
    const offline = () => this.changed();
    window.addEventListener('online', kick);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', kick);
    const unlead = this.lead();
    this.kick();
    return () => {
      window.removeEventListener('online', kick);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', kick);
      unlead();
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
    };
  }

  /**
   * With other tabs: waits to run the queue (and asks the running tab for its state meanwhile).
   * The function returned lets go, so another tab can take over.
   */
  lead(): () => void {
    const tabs = this.deps.tabs;
    if (!tabs || this.stopped) return () => undefined;
    this.letGo?.();
    const turn = {};
    this.leadTurn = turn;
    const letGo = tabs.lead(`dg-media-queue:${this.userId}`, () => void this.takeOver(turn));
    this.letGo = letGo;
    tabs.post({ type: 'hello', userId: this.userId });
    return () => {
      if (this.letGo !== letGo) return;
      this.letGo = null;
      this.leadTurn = null;
      letGo();
      this.stepDown();
    };
  }

  /** Lets another tab run the queue: what was going here stops (it resumes there). */
  private stepDown(): void {
    if (!this.leading || !this.deps.tabs) return;
    this.leading = false;
    if (this.active) {
      this.active.cancelled = 'preempted';
      this.active.abort.abort();
    }
  }

  /** Stops for good (signing out): ends the upload running and lets go of the files. */
  stop(): void {
    this.stopped = true;
    this.unlisten();
    this.letGo?.();
    this.letGo = null;
    this.leadTurn = null;
    if (this.broadcastTimer) clearTimeout(this.broadcastTimer);
    this.broadcastTimer = null;
    if (this.active) {
      this.active.cancelled = 'removed';
      this.active.abort.abort();
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const id of [...this.previews.keys()]) this.dropPreview(id);
    this.files.clear();
    this.own.clear();
    this.repicked.clear();
    this.held = [];
  }

  /** Resolves once a run that was going has finished (or given up). */
  settled(): Promise<void> {
    return (this.running ?? Promise.resolve()).catch(() => undefined);
  }
}

// ---- The signed-in person's queue ----

const EMPTY: MediaQueue = {
  entries: [],
  waiting: 0,
  add: () => ({ ids: [], refused: [] }),
  moveTo: () => [],
  hold: () => undefined,
  setDetails: () => undefined,
  retry: () => undefined,
  remove: () => undefined,
  repick: () => undefined,
  clearFinished: () => undefined,
};

let current: MediaQueueEngine | null = null;
/** This tab's link to the app's other tabs (one channel per tab), if the browser has one. */
let tabs: QueueTabs | undefined | null = null;
function sharedTabs(): QueueTabs | undefined {
  if (tabs === null) tabs = browserTabs();
  return tabs;
}
let unsubscribe: (() => void) | null = null;
let storePromise: Promise<MediaQueueStore> | null = null;
const listeners = new Set<() => void>();

function sharedStore(): Promise<MediaQueueStore> {
  storePromise ??= openQueueStore().catch(() => memoryQueueStore());
  return storePromise;
}

/** A store that waits for the real one to open. */
function lazyStore(): MediaQueueStore {
  return {
    entries: async (userId) => (await sharedStore()).entries(userId),
    putEntry: async (e) => (await sharedStore()).putEntry(e),
    putFile: async (id, f) => (await sharedStore()).putFile(id, f),
    getFile: async (id) => (await sharedStore()).getFile(id),
    removeFile: async (id) => (await sharedStore()).removeFile(id),
    remove: async (id) => (await sharedStore()).remove(id),
    bury: async (id, userId, at) => (await sharedStore()).bury(id, userId, at),
    buried: async (userId) => (await sharedStore()).buried(userId),
    clear: async () => (await sharedStore()).clear(),
  };
}

function notify(): void {
  listeners.forEach((l) => l());
}

function setCurrent(q: MediaQueueEngine | null): void {
  unsubscribe?.();
  unsubscribe = null;
  current = q;
  if (q) unsubscribe = q.subscribe(notify);
  notify();
}

/** The queue of whoever is signed in (a new one when someone else signs in). */
export function mediaQueueFor(userId: string): MediaQueueEngine {
  if (current?.userId === userId) return current;
  current?.stop();
  setCurrent(
    new MediaQueueEngine(userId, {
      store: lazyStore(),
      // Sent for this person only: after someone else signs in here, the server refuses them.
      transport: httpTransport(undefined, userId),
      check: (tripId, hashes) => mediaApi.check(tripId, hashes, { as: userId }),
      create: (body) => mediaApi.create(body, { as: userId }),
      fetchItem: (id) => fetchMediaItem(id),
      hash: sha256Hex,
      tabs: sharedTabs(),
    }),
  );
  const q = current!;
  // Signed out in another tab: this one lets go of the queue too.
  q.onCleared = () => {
    if (current === q) setCurrent(null);
  };
  return q;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const getView = () => current?.getView() ?? EMPTY;

/** The queue as it is right now (for effects and handlers that run later). */
export function mediaQueueNow(): MediaQueue {
  return getView();
}

/** The signed-in person's queue, live. */
export function useMediaQueue(): MediaQueue {
  return useSyncExternalStore(subscribe, getView, () => EMPTY);
}

/**
 * The queue stopped because the browser may no longer be signed in as its person: asks the
 * server who is. Still them: it carries on. No one, or someone else: this tab catches up (sign-in,
 * or the other person), and the queue stays on the device for when they're back.
 */
export async function confirmSession(
  client: QueryClient,
  q: MediaQueueEngine,
  load: () => Promise<Bootstrap> = () => api.get<Bootstrap>('/api/bootstrap'),
): Promise<void> {
  const since = q.lostAt;
  if (!since) return;
  let b: Bootstrap;
  try {
    b = await load();
  } catch {
    // No signal: asked again when it's back, or when the app is on screen again.
    return;
  }
  if (b.me?.id === q.userId) return q.resume(since);
  // (Only while this tab still shows that person.)
  if (client.getQueryData<Bootstrap>(keys.bootstrap)?.me?.id !== q.userId) return;
  signedOut(client);
  client.setQueryData(keys.bootstrap, b);
}

/** Runs the queue while someone is signed in, on any screen (App's SignedInEffects). */
export function useMediaQueueRunner(meId: string): void {
  const client = useQueryClient();
  useEffect(() => {
    const q = mediaQueueFor(meId);
    q.onSaved = (item) => void itemChanged(client, item);
    q.onSessionLost = () => void confirmSession(client, q);
    // Signed in again after the queue stopped for it: it checks before going on.
    if (q.lostAt) q.onSessionLost();
    return q.start();
  }, [meId, client]);
}

/** Signing out (or leaving) empties the queue on this device, files included. */
export function clearMediaQueue(): void {
  const prev = current;
  if (prev) sharedTabs()?.post({ type: 'cleared', userId: prev.userId });
  prev?.stop();
  setCurrent(null);
  void sharedStore()
    .then((s) => s.clear())
    .catch(() => undefined);
  // A save already on its way when the queue stopped could land after the clear.
  if (prev) {
    const ids = prev.stored().map((e) => e.id);
    void prev
      .settled()
      .then(async () => {
        const s = await sharedStore();
        await Promise.all(ids.map((id) => s.remove(id)));
      })
      .catch(() => undefined);
  }
}
