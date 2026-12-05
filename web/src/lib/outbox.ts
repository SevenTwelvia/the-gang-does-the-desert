// Messages written with no signal (requirements §4, §8): each send goes into an outbox on this
// device first, shows at once as "Sending…", and retries by itself until the server answers.
// The queue's decisions are pure functions (tested in outbox.test.ts); the Outbox class runs
// them against a small storage interface: IndexedDB, so photos and voice notes (wave 2) survive
// an app restart, with localStorage (text only) or memory as fallbacks.

import type {
  ChatMessage,
  MessageKind,
  QuotedMessage,
  LiveLocationMinutes,
} from '@dg/shared/client';
import { ApiError } from '../api/client';

/** What goes to POST /api/chat/messages (sendMessageSchema), minus clientId and writtenAt. */
export interface SendBody {
  text?: string;
  mentions?: string[];
  replyTo?: string;
  threadId?: string;
  alsoInChat?: boolean;
  uploads?: Array<{ id: string; caption: string }>;
  addToMedia?: boolean;
  voice?: { upload: string; durationMs: number; peaks: number[] };
  gif?:
    | {
        source: 'giphy';
        id: string;
        title: string;
        url: string;
        mp4: string | null;
        width: number;
        height: number;
      }
    | { source: 'house'; id: string };
  sticker?: string;
  poll?: { question: string; options: string[] };
  location?: { minutes: LiveLocationMinutes; lat: number; lon: number; accuracyM: number | null };
}

export interface OutboxItem {
  /** The phone's own id for the message, so a retried send never doubles. */
  clientId: string;
  /** Whose outbox it's in (each signed-in person has their own). */
  userId: string;
  /** Stamped at the tap: a message sent late goes back to where it was written. */
  writtenAt: number;
  body: SendBody;
  /** How it shows in the chat before the server has it. */
  show: {
    kind: MessageKind;
    text: string;
    replyTo: QuotedMessage | null;
    threadId: string | null;
    alsoInChat: boolean;
    /** A line for kinds without text ("Photo", "Voice note · 0:18"). */
    summary: string;
  };
  /**
   * A step that runs before the POST, named so a preparer can be registered for it
   * (registerPrepare). Wave 2's uploads use it: `data` holds the files (Blobs survive in
   * IndexedDB) and the upload ids, so an upload picks up where it stopped.
   */
  prepare: { kind: string; data: unknown } | null;
  /** Tries so far that didn't reach the server. */
  attempts: number;
  /** Don't try again before this. */
  nextAt: number;
  /** The last try didn't reach the server (no signal). */
  offline: boolean;
  /** The server refused it: it stays until the person taps Retry or Delete. */
  failed: { message: string } | null;
}

// ---- Pure rules ----

/** A random id for a new message: 22 URL-safe characters (sendMessageSchema allows 8–64). */
export function newClientId(
  random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array = (b) => crypto.getRandomValues(b),
): string {
  const bytes = random(new Uint8Array(new ArrayBuffer(16)));
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Whether a failed send is worth trying again. No signal, a server hiccup, "slow down" (429)
 * and timeouts (408) retry; any other refusal (400, 403, 413…) won't change by retrying.
 */
export function failureKind(err: unknown): 'retry' | 'stop' {
  if (!(err instanceof ApiError)) return 'retry';
  if (err.status === 0 || err.code === 'network') return 'retry';
  if (err.status === 408 || err.status === 429) return 'retry';
  if (err.status === 401) return 'retry';
  if (err.status >= 400 && err.status < 500) return 'stop';
  return 'retry';
}

const RETRY_MS = [2000, 5000, 10_000, 15_000];
/** The longest wait between tries: the app checks every 15 s while anything is waiting. */
export const RETRY_EVERY_MS = 15_000;

/** How long to wait after the nth failed try: a little longer each time, at most 15 s. */
export function retryDelay(attempts: number): number {
  return RETRY_MS[Math.min(Math.max(attempts, 1), RETRY_MS.length) - 1] ?? RETRY_EVERY_MS;
}

/** Items ready to send now, oldest first (so the chat gets them in the order they were written). */
export function dueItems(items: readonly OutboxItem[], now: number): OutboxItem[] {
  return items
    .filter((i) => !i.failed && i.nextAt <= now)
    .sort((a, b) => a.writtenAt - b.writtenAt || a.clientId.localeCompare(b.clientId));
}

/** The item after a try that failed: waits and tries again, or stops at a refusal. */
export function afterError(item: OutboxItem, err: unknown, now: number): OutboxItem {
  if (failureKind(err) === 'stop') {
    const message =
      err instanceof ApiError && err.message ? err.message : 'The server didn’t take it.';
    return { ...item, failed: { message }, offline: false };
  }
  const attempts = item.attempts + 1;
  const offline = err instanceof ApiError && (err.status === 0 || err.code === 'network');
  return { ...item, attempts, offline, nextAt: now + retryDelay(attempts) };
}

/** Signal is back, or the app came to the front: everything waiting goes now. */
export function retryAll(items: readonly OutboxItem[], now: number): OutboxItem[] {
  return items.map((i) => (i.failed || i.nextAt <= now ? i : { ...i, nextAt: now }));
}

/** The person tapped Retry on one that the server refused. */
export function retryOne(item: OutboxItem, now: number): OutboxItem {
  return { ...item, failed: null, attempts: 0, offline: false, nextAt: now };
}

export type PendingState = 'sending' | 'waiting' | 'failed';

/** "Sending…", "Waiting for signal" or "Couldn't send". */
export function pendingState(item: OutboxItem, online: boolean): PendingState {
  if (item.failed) return 'failed';
  if (!online || item.offline) return 'waiting';
  return 'sending';
}

// ---- Storage ----

export interface OutboxStorage {
  all(userId: string): Promise<OutboxItem[]>;
  put(item: OutboxItem): Promise<void>;
  remove(clientId: string): Promise<void>;
  /** Everyone's items (signing out). */
  clear(): Promise<void>;
}

/** Keeps items only while the app is open (tests, or a browser that blocks storage). */
export function memoryStorage(): OutboxStorage {
  const items = new Map<string, OutboxItem>();
  return {
    all: async (userId) => [...items.values()].filter((i) => i.userId === userId),
    put: async (item) => void items.set(item.clientId, item),
    remove: async (clientId) => void items.delete(clientId),
    clear: async () => items.clear(),
  };
}

const LS_KEY = 'dg-outbox';

/** Text messages in localStorage, for browsers without IndexedDB (files can't be kept there). */
function localStorageStorage(): OutboxStorage {
  const read = (): OutboxItem[] => {
    try {
      return JSON.parse(localStorage.getItem(LS_KEY) ?? '[]') as OutboxItem[];
    } catch {
      return [];
    }
  };
  const write = (items: OutboxItem[]) => {
    try {
      if (items.length) localStorage.setItem(LS_KEY, JSON.stringify(items));
      else localStorage.removeItem(LS_KEY);
    } catch {
      // Storage full or blocked: the item still sends while the app stays open.
    }
  };
  return {
    all: async (userId) => read().filter((i) => i.userId === userId),
    put: async (item) => write([...read().filter((i) => i.clientId !== item.clientId), item]),
    remove: async (clientId) => write(read().filter((i) => i.clientId !== clientId)),
    clear: async () => write([]),
  };
}

const DB_NAME = 'dg-outbox';
const STORE = 'items';

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB failed'));
  });
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore(STORE, { keyPath: 'clientId' });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error ?? new Error('IndexedDB failed'));
    open.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
}

function indexedDbStorage(db: IDBDatabase): OutboxStorage {
  const store = (mode: IDBTransactionMode) => db.transaction(STORE, mode).objectStore(STORE);
  return {
    all: async (userId) =>
      ((await request(store('readonly').getAll())) as OutboxItem[]).filter(
        (i) => i.userId === userId,
      ),
    put: async (item) => void (await request(store('readwrite').put(item))),
    remove: async (clientId) => void (await request(store('readwrite').delete(clientId))),
    clear: async () => void (await request(store('readwrite').clear())),
  };
}

/** IndexedDB where it works; otherwise localStorage, otherwise memory. */
export async function openStorage(): Promise<OutboxStorage> {
  try {
    if (typeof indexedDB !== 'undefined') return indexedDbStorage(await openDb());
  } catch {
    // Private browsing on some browsers: fall back below.
  }
  try {
    localStorage.setItem(`${LS_KEY}-check`, '1');
    localStorage.removeItem(`${LS_KEY}-check`);
    return localStorageStorage();
  } catch {
    return memoryStorage();
  }
}

// ---- Preparers (wave 2: uploads before the message is sent) ----

export interface PrepareContext {
  /** Saves new progress (an upload id, bytes sent) so a restart picks up from there. */
  save: (data: unknown) => Promise<void>;
  /** Aborted when the outbox stops (signing out): uploads end at once. */
  signal?: AbortSignal;
}

/** Runs before the POST and returns what it adds to the message (e.g. the finished uploads). */
export type Preparer = (item: OutboxItem, ctx: PrepareContext) => Promise<Partial<SendBody>>;

const preparers = new Map<string, Preparer>();

/** Registers the step for items whose `prepare.kind` is `kind`. */
export function registerPrepare(kind: string, run: Preparer): void {
  preparers.set(kind, run);
}

// ---- The running queue ----

export interface OutboxDeps {
  storage: OutboxStorage;
  /** Posts the message (idempotent on clientId) and returns what the server saved. */
  send: (body: SendBody & { clientId: string; writtenAt: number }) => Promise<ChatMessage>;
  /** The server has it: show its copy in place of the pending one. */
  onSent: (message: ChatMessage, item: OutboxItem) => void;
  now?: () => number;
  online?: () => boolean;
}

/** One person's outbox: what's waiting, sending each in turn, retrying on its own. */
export class Outbox {
  private items: readonly OutboxItem[] = [];
  private readonly listeners = new Set<() => void>();
  private inFlight: string | null = null;
  private flushing: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  private readonly abort = new AbortController();
  readonly ready: Promise<void>;
  private readonly now: () => number;
  private readonly online: () => boolean;

  constructor(
    readonly userId: string,
    private readonly deps: OutboxDeps,
  ) {
    this.now = deps.now ?? (() => Date.now());
    this.online = deps.online ?? (() => typeof navigator === 'undefined' || navigator.onLine);
    this.ready = deps.storage
      .all(userId)
      .then((stored) => {
        // Anything queued before a restart (kept by clientId, so nothing doubles).
        const known = new Set(this.items.map((i) => i.clientId));
        this.set([...this.items, ...stored.filter((i) => !known.has(i.clientId))]);
      })
      .catch(() => undefined);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The items, as one array that changes identity when anything changes. */
  snapshot = (): readonly OutboxItem[] => this.items;

  /** The clientId being sent right now. */
  sending(): string | null {
    return this.inFlight;
  }

  isOnline(): boolean {
    return this.online();
  }

  private set(items: readonly OutboxItem[]): void {
    this.items = items;
    this.listeners.forEach((l) => l());
  }

  /**
   * Saves an item. A stopped outbox (its person signed out) writes nothing more: a send still
   * finishing would otherwise put the message, files and all, back on the device.
   */
  private persist(item: OutboxItem): Promise<void> {
    if (this.stopped) return Promise.resolve();
    return this.deps.storage.put(item).catch(() => undefined);
  }

  private replace(item: OutboxItem): void {
    this.set(this.items.map((i) => (i.clientId === item.clientId ? item : i)));
    void this.persist(item);
  }

  /** Queues a message (writtenAt is now, the tap) and starts sending it. */
  add(input: Pick<OutboxItem, 'body' | 'show'> & { prepare?: OutboxItem['prepare'] }): OutboxItem {
    const now = this.now();
    const item: OutboxItem = {
      clientId: newClientId(),
      userId: this.userId,
      writtenAt: now,
      body: input.body,
      show: input.show,
      prepare: input.prepare ?? null,
      attempts: 0,
      nextAt: now,
      offline: false,
      failed: null,
    };
    this.set([...this.items, item]);
    // Saved first, so closing the app straight after doesn't lose it.
    void this.persist(item).then(() => this.flush());
    return item;
  }

  retry(clientId: string): void {
    const item = this.items.find((i) => i.clientId === clientId);
    if (!item) return;
    this.replace(retryOne(item, this.now()));
    void this.flush();
  }

  /** Signal came back or the app is on screen again: try everything waiting now. */
  retryAll(): void {
    this.set(retryAll(this.items, this.now()));
    void this.flush();
  }

  remove(clientId: string): void {
    this.set(this.items.filter((i) => i.clientId !== clientId));
    void this.deps.storage.remove(clientId).catch(() => undefined);
  }

  /** Sends what's due, one at a time. Calls while it runs make it look again when done. */
  flush(): Promise<void> {
    if (this.flushing) {
      this.again = true;
      return this.flushing;
    }
    this.flushing = (async () => {
      await this.ready;
      do {
        this.again = false;
        await this.sendDue();
      } while (this.again && !this.stopped);
    })().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async sendDue(): Promise<void> {
    for (const due of dueItems(this.items, this.now())) {
      if (this.stopped) return;
      // It may have been deleted meanwhile.
      const item = this.items.find((i) => i.clientId === due.clientId);
      if (!item || item.failed) continue;
      this.inFlight = item.clientId;
      this.set([...this.items]);
      try {
        let extra: Partial<SendBody> = {};
        if (item.prepare) {
          const run = preparers.get(item.prepare.kind);
          if (!run) throw new Error('This message can’t be sent from this version of the app.');
          extra = await run(item, {
            save: async (data) => {
              const current = this.items.find((i) => i.clientId === item.clientId);
              if (current)
                this.replace({ ...current, prepare: { kind: item.prepare!.kind, data } });
            },
            signal: this.abort.signal,
          });
        }
        const message = await this.deps.send({
          ...item.body,
          ...extra,
          clientId: item.clientId,
          writtenAt: item.writtenAt,
        });
        this.inFlight = null;
        this.remove(item.clientId);
        this.deps.onSent(message, item);
      } catch (err) {
        this.inFlight = null;
        const current = this.items.find((i) => i.clientId === item.clientId);
        if (current) this.replace(afterError(current, err, this.now()));
        // No signal: the rest would fail the same way, so wait for the next try.
        if (failureKind(err) === 'retry') return;
      }
    }
  }

  /** Retries on the online event, when the app comes back to the front, and every 15 s. */
  start(): () => void {
    const kick = () => {
      if (document.visibilityState === 'visible') this.retryAll();
    };
    const tick = () => {
      if (this.items.some((i) => !i.failed)) void this.flush();
    };
    window.addEventListener('online', kick);
    document.addEventListener('visibilitychange', kick);
    const timer = window.setInterval(tick, RETRY_EVERY_MS);
    void this.flush();
    return () => {
      window.removeEventListener('online', kick);
      document.removeEventListener('visibilitychange', kick);
      window.clearInterval(timer);
    };
  }

  /** Stops sending and saving (signing out, or someone else signing in), and ends uploads. */
  stop(): void {
    this.stopped = true;
    this.abort.abort();
  }

  /** Resolves once a send that was running has finished (or given up). */
  settled(): Promise<void> {
    return (this.flushing ?? Promise.resolve()).catch(() => undefined);
  }
}

// ---- The signed-in person's outbox ----

let current: Outbox | null = null;
let storage: Promise<OutboxStorage> | null = null;

function sharedStorage(): Promise<OutboxStorage> {
  storage ??= openStorage();
  return storage;
}

/** A storage that waits for the real one to open. */
function lazyStorage(): OutboxStorage {
  return {
    all: async (userId) => (await sharedStorage()).all(userId),
    put: async (item) => (await sharedStorage()).put(item),
    remove: async (id) => (await sharedStorage()).remove(id),
    clear: async () => (await sharedStorage()).clear(),
  };
}

/** The outbox of whoever is signed in (a new one when someone else signs in). */
export function outboxFor(
  userId: string,
  deps: Omit<OutboxDeps, 'storage'> & { storage?: OutboxStorage },
): Outbox {
  if (current?.userId === userId) return current;
  current?.stop();
  current = new Outbox(userId, { ...deps, storage: deps.storage ?? lazyStorage() });
  return current;
}

/** The current outbox, if one is open. */
export function currentOutbox(): Outbox | null {
  return current;
}

/** Signing out: forget everything waiting on this device. */
export function clearOutbox(): void {
  const prev = current;
  prev?.stop();
  current = null;
  void sharedStorage()
    .then((s) => s.clear())
    .catch(() => undefined);
  // A save already on its way when the outbox stopped could land after the clear: once the
  // send that was running settles, drop that outbox's items again (by id, so anything a new
  // sign-in has queued since stays).
  if (prev) {
    const ids = prev.snapshot().map((i) => i.clientId);
    void prev
      .settled()
      .then(async () => {
        const s = await sharedStorage();
        await Promise.all(ids.map((id) => s.remove(id)));
      })
      .catch(() => undefined);
  }
}
