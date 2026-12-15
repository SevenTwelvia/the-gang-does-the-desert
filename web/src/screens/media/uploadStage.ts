// Staging helpers for the Upload screen: files wait here while the user adds batch or per-item
// details (caption, tagged people, hashtags) before clicking Upload, and files dropped onto Media
// are handed off here as the app navigates to /media/upload.

import { HASHTAGS_PER_ITEM_MAX, TAGS_PER_ITEM_MAX } from '@dg/shared/client';
import type { BatchDetails } from '../../lib/mediaQueue';

export interface StagedItem {
  id: string;
  file: File;
  kind: 'photo' | 'video';
  previewUrl: string | null;
  details: BatchDetails;
}

/** Files dropped on Media, waiting for Upload to pick them up on mount. */
let pendingDrop: File[] = [];

export function handoffDroppedFiles(files: File[]): void {
  pendingDrop = [...pendingDrop, ...files];
}

export function peekDroppedFiles(): File[] {
  return pendingDrop;
}

export function clearDroppedFiles(): void {
  pendingDrop = [];
}

export function takeDroppedFiles(): File[] {
  if (!pendingDrop.length) return [];
  const files = pendingDrop;
  pendingDrop = [];
  return files;
}

export function cloneDetails(d: BatchDetails): BatchDetails {
  return {
    caption: d.caption,
    tags: [...d.tags],
    hashtags: [...d.hashtags],
  };
}

/**
 * Applies a change in the batch details bar to each staged item without clobbering per-item
 * customizations:
 * - Caption: updates items whose caption still matches the previous batch caption.
 * - People / hashtags: adds newly selected ones (up to the per-item limit) and removes ones
 *   that were just toggled off in the batch bar.
 */
export function applyBatchChange(
  items: readonly StagedItem[],
  prev: BatchDetails,
  next: BatchDetails,
): StagedItem[] {
  const captionChanged = prev.caption !== next.caption;
  const addedTags = next.tags.filter((t) => !prev.tags.includes(t));
  const removedTags = new Set(prev.tags.filter((t) => !next.tags.includes(t)));
  const addedHashes = next.hashtags.filter((h) => !prev.hashtags.includes(h));
  const removedHashes = new Set(prev.hashtags.filter((h) => !next.hashtags.includes(h)));

  return items.map((item) => {
    const d = item.details;
    const caption = captionChanged && d.caption === prev.caption ? next.caption : d.caption;

    let tags = d.tags.filter((t) => !removedTags.has(t));
    for (const t of addedTags) {
      if (!tags.includes(t) && tags.length < TAGS_PER_ITEM_MAX) tags = [...tags, t];
    }

    let hashtags = d.hashtags.filter((h) => !removedHashes.has(h));
    for (const h of addedHashes) {
      if (!hashtags.includes(h) && hashtags.length < HASHTAGS_PER_ITEM_MAX) {
        hashtags = [...hashtags, h];
      }
    }

    if (
      caption === d.caption &&
      tags.length === d.tags.length &&
      tags.every((t, i) => t === d.tags[i]) &&
      hashtags.length === d.hashtags.length &&
      hashtags.every((h, i) => h === d.hashtags[i])
    ) {
      return item;
    }
    return { ...item, details: { caption, tags, hashtags } };
  });
}

/** "Upload 1 photo", "Upload 3 photos", "Upload 1 video", "Upload 4 photos & videos". */
export function uploadButtonLabel(items: ReadonlyArray<{ kind: 'photo' | 'video' }>): string {
  const n = items.length;
  if (!n) return 'Upload';
  const photos = items.filter((i) => i.kind === 'photo').length;
  const videos = n - photos;
  if (photos && videos) return `Upload ${n} photos & videos`;
  if (videos) return videos === 1 ? 'Upload 1 video' : `Upload ${videos} videos`;
  return photos === 1 ? 'Upload 1 photo' : `Upload ${photos} photos`;
}
