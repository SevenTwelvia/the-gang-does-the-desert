// Words for the Upload screen and the drop zone (Media-Upload mockup): sizes, each file's status,
// the queue's heading and the "Add details to all" summary. Pure, so they're tested
// (uploadText.test.ts).

import { listNames, plural } from '../../lib/format';
import type { BatchDetails, QueueEntry } from '../../lib/mediaQueue';

/** "640 KB", "2.8 MB", "486 MB", "1.2 GB". */
export function fileSize(bytes: number): string {
  const units = ['KB', 'MB', 'GB', 'TB'];
  let n = bytes / 1024;
  let unit = 0;
  while (n >= 1000 && unit < units.length - 1) {
    n /= 1024;
    unit++;
  }
  if (bytes < 1024) return `${bytes} bytes`;
  const shown = n >= 100 || unit === 0 ? Math.round(n) : Math.round(n * 10) / 10;
  return `${shown} ${units[unit]}`;
}

const dayFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short' });
const timeFmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

/**
 * "Fri, 9:58 AM": the file's own time, in the viewer's time zone. (Built from two parts: newer
 * ICU versions drop the comma when weekday and time are formatted together.)
 */
export function fileTime(ms: number): string {
  return `${dayFmt.format(ms)}, ${timeFmt.format(ms)}`;
}

export type StatusTone = 'done' | 'active' | 'muted' | 'danger';

/** Not finished and not stopped: still on its way up. */
const PENDING = new Set(['waiting', 'checking', 'uploading', 'saving', 'needs-file']);

/** The line under a file in the queue ("Uploading 64%", "Video waits for photos first"…). */
export function statusLine(
  e: QueueEntry,
  all: readonly QueueEntry[],
): { text: string; tone: StatusTone } {
  switch (e.status) {
    case 'done':
      return { text: 'Uploaded', tone: 'done' };
    case 'uploading':
      return { text: `Uploading ${Math.floor(e.progress * 100)}%`, tone: 'active' };
    case 'checking':
      return { text: 'Checking for duplicates…', tone: 'active' };
    case 'saving':
      return { text: 'Finishing…', tone: 'active' };
    case 'duplicate':
      return {
        text: e.duplicateOf ? `Already uploaded by ${e.duplicateOf}` : 'Already uploaded',
        tone: 'muted',
      };
    case 'failed':
      return { text: e.error ?? 'This one didn’t upload.', tone: 'danger' };
    case 'needs-file':
      return { text: `Pick ${e.name} again to finish`, tone: 'danger' };
    case 'waiting':
      if (e.offline) return { text: 'Waiting for signal', tone: 'muted' };
      if (e.kind === 'video' && all.some((o) => o.kind === 'photo' && PENDING.has(o.status))) {
        return { text: 'Video waits for photos first', tone: 'muted' };
      }
      return { text: 'Waiting', tone: 'muted' };
  }
}

/** The queue's heading: "Waiting to upload", "1 didn’t upload", "All uploaded". */
export function queueHeading(entries: readonly QueueEntry[], waiting: number): string {
  if (waiting) return 'Waiting to upload';
  const failed = entries.filter((e) => e.status === 'failed').length;
  if (failed) return `${failed} didn’t upload`;
  return 'All uploaded';
}

/** "Skipped 2 duplicates" with "Already uploaded by Sandy and Chef". */
export function duplicatesNote(dups: readonly QueueEntry[]): { title: string; sub: string } {
  const names = [...new Set(dups.map((d) => d.duplicateOf).filter((n): n is string => !!n))];
  const sub = names.length
    ? `Already uploaded by ${names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} others` : listNames(names)}`
    : 'Already in this trip’s Media';
  return { title: `Skipped ${plural(dups.length, 'duplicate')}`, sub };
}

/** Compact summary of one item's details, or null when nothing is set. */
export function itemDetailsSummary(d: BatchDetails, names: (id: string) => string): string | null {
  const parts: string[] = [];
  if (d.caption.trim()) parts.push(`“${d.caption.trim()}”`);
  if (d.tags.length) parts.push(d.tags.map(names).join(', '));
  if (d.hashtags.length) parts.push(d.hashtags.map((h) => `#${h}`).join(' '));
  return parts.length ? parts.join(' · ') : null;
}

/**
 * Under "Add details to all": "“Sunset” · You, Rattler · #dust", or what it's for when nothing is
 * set.
 */
export function detailsSummary(
  d: BatchDetails,
  names: (id: string) => string,
  count: number,
): string {
  const summary = itemDetailsSummary(d, names);
  if (summary) return summary;
  if (count > 1) return `Caption, people and hashtags for all ${count}`;
  return 'Caption, people and hashtags';
}

/** "Applies to all 5 in this upload. You can also edit any item below." */
export function copiedNote(count: number): string {
  if (count > 1) return `Applies to all ${count} in this upload. You can also edit any item below.`;
  return 'Applies to this upload. You can also edit it later.';
}
