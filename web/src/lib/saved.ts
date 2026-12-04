// What stays readable with no signal on the drive: trip info, the last-loaded weather and the
// directions (design/briefs/BRIEF.md, "Signal & offline"). Each is the last answer the server
// gave, kept on this device and used only when the server can't be reached.

import { useSyncExternalStore } from 'react';
import { isApiError } from '../api/client';

const PREFIX = 'dg-saved:';

interface Saved<T> {
  at: number;
  data: T;
}

function read<T>(key: string): Saved<T> | null {
  try {
    const text = localStorage.getItem(PREFIX + key);
    return text ? (JSON.parse(text) as Saved<T>) : null;
  } catch {
    return null;
  }
}

function write(key: string, data: unknown): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify({ at: Date.now(), data }));
  } catch {
    // Storage full or blocked: the app still works online.
  }
}

/** Forgets everything saved for offline (signing out, or another person signing in). */
export function forgetSaved(): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(PREFIX)) localStorage.removeItem(key);
    }
  } catch {
    // Nothing to forget.
  }
  setOffline(null);
}

// ---- "Showing what was saved" state, for the offline note ----

let offlineSince: number | null = null;
const listeners = new Set<() => void>();

function setOffline(at: number | null): void {
  if (offlineSince === at) return;
  offlineSince = at;
  listeners.forEach((l) => l());
}

/** When the saved copy being shown was loaded, or null when the app is online. */
export function useOfflineSince(): number | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => offlineSince,
  );
}

/**
 * Loads from the server and saves the answer; with no connection, returns the saved copy
 * instead (and the app says it's showing saved info).
 */
export async function withSaved<T>(key: string, load: () => Promise<T>): Promise<T> {
  try {
    const data = await load();
    write(key, data);
    setOffline(null);
    return data;
  } catch (err) {
    if (!isApiError(err, 'network')) throw err;
    const saved = read<T>(key);
    if (!saved) throw err;
    setOffline(Math.min(offlineSince ?? saved.at, saved.at));
    return saved.data;
  }
}

/** The saved copy of something, if there is one (e.g. the last route, shown on Home). */
export function readSaved<T>(key: string): { at: number; data: T } | null {
  return read<T>(key);
}

/** Saves something for the drive without loading it (e.g. a route worked out on Directions). */
export function save(key: string, data: unknown): void {
  write(key, data);
}
