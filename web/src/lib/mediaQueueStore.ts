// Where the Media upload queue keeps its entries and files on this device (lib/mediaQueue.ts):
// IndexedDB, so uploads survive the app closing; memory when IndexedDB isn't there (some private
// browsing) and in tests. Entries and files are kept apart, so saving an entry's progress never
// rewrites its file.

import type { BatchDetails, QueueStatus } from './mediaQueue';

/** One file in the queue as it's kept (QueueEntry plus what the queue needs to carry on). */
export interface StoredEntry {
  id: string;
  /** Whose queue it's in (each signed-in person has their own). */
  userId: string;
  tripId: string;
  tripName: string;
  name: string;
  size: number;
  mime: string;
  kind: 'photo' | 'video';
  status: QueueStatus;
  error: string | null;
  duplicateOf: string | null;
  mediaId: string | null;
  lastModified: number;
  addedAt: number;
  details: BatchDetails;
  /** The resumable upload, once started (a restart picks up from what the server has). */
  uploadId: string | null;
  /** The server has the whole file: only saving it as a Media item is left. */
  uploaded: boolean;
  /** Its SHA-256, when worked out (files up to MEDIA_HASH_MAX_BYTES). */
  sha256: string | null;
  /** Already asked the server about duplicates for this trip (or too big to hash). */
  checked: boolean;
  /** Its file is kept on this device, so it can finish after a restart. */
  kept: boolean;
  /** Tries in a row that didn't get through (no signal, server hiccups). */
  attempts: number;
  /** Don't try again before this. */
  nextAt: number;
  /** The last try had no signal. */
  offline: boolean;
  /** Saved while the server was still processing it: when to look once more for a duplicate. */
  followUpAt: number | null;
  followUps: number;
}

export interface MediaQueueStore {
  entries(userId: string): Promise<StoredEntry[]>;
  putEntry(entry: StoredEntry): Promise<void>;
  putFile(id: string, file: Blob): Promise<void>;
  getFile(id: string): Promise<Blob | null>;
  removeFile(id: string): Promise<void>;
  /** The entry and its file (or a note left by bury). */
  remove(id: string): Promise<void>;
  /**
   * Removed by the person: the entry and its file go, and a note that it was removed stays (until
   * `remove`), so a tab that added it and missed the removal can't bring it back.
   */
  bury(id: string, userId: string, at: number): Promise<void>;
  /** The notes `bury` left: which entries were removed, and when. */
  buried(userId: string): Promise<Array<{ id: string; at: number }>>;
  /** Everyone's entries and files (signing out). */
  clear(): Promise<void>;
}

/** Keeps everything only while the app is open (tests, or a browser that blocks storage). */
export function memoryQueueStore(): MediaQueueStore {
  const entries = new Map<string, StoredEntry>();
  const files = new Map<string, Blob>();
  const notes = new Map<string, Buried>();
  return {
    entries: async (userId) => [...entries.values()].filter((e) => e.userId === userId),
    putEntry: async (e) => void entries.set(e.id, structuredClone(e)),
    putFile: async (id, file) => void files.set(id, file),
    getFile: async (id) => files.get(id) ?? null,
    removeFile: async (id) => void files.delete(id),
    remove: async (id) => {
      entries.delete(id);
      files.delete(id);
      notes.delete(id);
    },
    bury: async (id, userId, at) => {
      entries.delete(id);
      files.delete(id);
      notes.set(id, { id, userId, removedAt: at });
    },
    buried: async (userId) =>
      [...notes.values()]
        .filter((n) => n.userId === userId)
        .map((n) => ({ id: n.id, at: n.removedAt })),
    clear: async () => {
      entries.clear();
      files.clear();
      notes.clear();
    },
  };
}

/** A removed entry's note: kept in place of the entry (same id), told apart by `removedAt`. */
interface Buried {
  id: string;
  userId: string;
  removedAt: number;
}

const isBuried = (row: StoredEntry | Buried): row is Buried => 'removedAt' in row;

const DB_NAME = 'dg-media-queue';
const ENTRIES = 'entries';
const FILES = 'files';

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB failed'));
  });
}

function done(t: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error ?? new Error('IndexedDB failed'));
    t.onabort = () => reject(t.error ?? new Error('IndexedDB aborted'));
  });
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore(ENTRIES, { keyPath: 'id' });
      // Files by entry id ({ id, file }), written once when the file is added.
      open.result.createObjectStore(FILES, { keyPath: 'id' });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error ?? new Error('IndexedDB failed'));
    open.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
}

function indexedDbStore(db: IDBDatabase): MediaQueueStore {
  const store = (name: string, mode: IDBTransactionMode) =>
    db.transaction(name, mode).objectStore(name);
  const both = async (run: (e: IDBObjectStore, f: IDBObjectStore) => void) => {
    const t = db.transaction([ENTRIES, FILES], 'readwrite');
    run(t.objectStore(ENTRIES), t.objectStore(FILES));
    await done(t);
  };
  return {
    entries: async (userId) =>
      ((await request(store(ENTRIES, 'readonly').getAll())) as Array<StoredEntry | Buried>).filter(
        (e): e is StoredEntry => !isBuried(e) && e.userId === userId,
      ),
    putEntry: async (e) => void (await request(store(ENTRIES, 'readwrite').put(e))),
    putFile: async (id, file) => void (await request(store(FILES, 'readwrite').put({ id, file }))),
    getFile: async (id) => {
      const row = (await request(store(FILES, 'readonly').get(id))) as
        { id: string; file: Blob } | undefined;
      return row?.file ?? null;
    },
    removeFile: async (id) => void (await request(store(FILES, 'readwrite').delete(id))),
    remove: (id) =>
      both((e, f) => {
        e.delete(id);
        f.delete(id);
      }),
    bury: (id, userId, at) =>
      both((e, f) => {
        e.put({ id, userId, removedAt: at } satisfies Buried);
        f.delete(id);
      }),
    buried: async (userId) =>
      ((await request(store(ENTRIES, 'readonly').getAll())) as Array<StoredEntry | Buried>)
        .filter((n): n is Buried => isBuried(n) && n.userId === userId)
        .map((n) => ({ id: n.id, at: n.removedAt })),
    clear: () =>
      both((e, f) => {
        e.clear();
        f.clear();
      }),
  };
}

/** IndexedDB where it works, otherwise memory (files then only last while the app is open). */
export async function openQueueStore(): Promise<MediaQueueStore> {
  try {
    if (typeof indexedDB !== 'undefined') return indexedDbStore(await openDb());
  } catch {
    // Private browsing on some browsers: keep going in memory.
  }
  return memoryQueueStore();
}
