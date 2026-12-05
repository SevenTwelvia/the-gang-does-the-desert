// STUB (wave 2, the queue agent replaces the implementation; keep this interface):
// the phone's Media upload queue (design/briefs/MEDIA-BUILD.md, "Uploading").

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
    details?: BatchDetails,
  ): { ids: string[]; refused: string[] };
  /** Moves entries that haven't started uploading to another trip ("Change trip"). */
  moveTo(ids: string[], trip: { id: string; name: string }): void;
  /** Details for entries not yet saved (and the batch being added). */
  setDetails(ids: string[], details: BatchDetails): void;
  retry(id: string): void;
  remove(id: string): void;
  /** Gives a 'needs-file' entry its file again. */
  repick(id: string, file: File): void;
  clearFinished(): void;
}

const EMPTY: MediaQueue = {
  entries: [],
  waiting: 0,
  add: () => ({ ids: [], refused: [] }),
  moveTo: () => undefined,
  setDetails: () => undefined,
  retry: () => undefined,
  remove: () => undefined,
  repick: () => undefined,
  clearFinished: () => undefined,
};

/** The signed-in person's queue, live. */
export function useMediaQueue(): MediaQueue {
  return EMPTY;
}

/** Runs the queue while someone is signed in, on any screen (App's SignedInEffects). */
export function useMediaQueueRunner(meId: string): void {
  void meId;
}

/** Signing out (or leaving) empties the queue on this device, files included. */
export function clearMediaQueue(): void {}
