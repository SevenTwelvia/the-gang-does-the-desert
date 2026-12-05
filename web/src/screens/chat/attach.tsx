// Photos and videos picked for a message (design/mockups/Chat.dc.html's + menu,
// Desktop-Chat.dc.html's drop zone): each photo is resized on the phone (CHAT_PHOTO_MAX_PX, as
// JPEG, which drops its location), each video is kept as it is with its size, length and a
// first frame. The tray above the message box shows them with captions and remove buttons until
// they're sent.

import { useEffect, useRef, type ReactNode } from 'react';
import {
  ATTACHMENTS_MAX,
  CHAT_PHOTO_MAX_BYTES,
  CHAT_PHOTO_MAX_PX,
  CHAT_VIDEO_MAX_BYTES,
  formatClock,
} from '@dg/shared/client';
import { Paperclip, Play, X } from 'lucide-react';
import { cx } from '../../components/ui';
import type { MediaFile } from '../../lib/chatPrepare';
import { isPhotoFile, isVideoFile, resizeImage, videoInfo, videoMime } from '../../lib/images';
import { plural } from '../../lib/format';

export interface Picked {
  key: string;
  type: 'photo' | 'video';
  blob: Blob;
  mime: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  poster: Blob | null;
  /** The thumbnail shown in the tray (revoked when it goes). */
  thumb: string | null;
  caption: string;
}

let keys = 0;

/** Gets one file ready to send, or says why it can't go. */
export async function pickFile(file: File): Promise<Picked | string> {
  if (isVideoFile(file)) {
    if (file.size > CHAT_VIDEO_MAX_BYTES) {
      return `${file.name || 'That video'} is over 2 GB. Bigger videos belong in Media.`;
    }
    const info = await videoInfo(file);
    return {
      key: `f${++keys}`,
      type: 'video',
      blob: file,
      mime: videoMime(file),
      width: info.width,
      height: info.height,
      durationMs: info.durationMs,
      poster: info.poster,
      thumb: info.poster ? URL.createObjectURL(info.poster) : null,
      caption: '',
    };
  }
  if (isPhotoFile(file)) {
    try {
      const photo = await resizeImage(file, CHAT_PHOTO_MAX_PX, 'image/jpeg', 0.85);
      if (photo.blob.size > CHAT_PHOTO_MAX_BYTES) {
        return `${file.name || 'That photo'} is too big to send, even made smaller.`;
      }
      return {
        key: `f${++keys}`,
        type: 'photo',
        blob: photo.blob,
        mime: 'image/jpeg',
        width: photo.width,
        height: photo.height,
        durationMs: null,
        poster: null,
        thumb: URL.createObjectURL(photo.blob),
        caption: '',
      };
    } catch {
      return `${file.name || 'That photo'} couldn’t be read. Try a JPEG or PNG.`;
    }
  }
  return `${file.name || 'That file'} isn’t a photo or video.`;
}

/** Files picked or dropped, up to the message's limit, minus any that can't go. */
export async function pickFiles(
  files: readonly File[],
  room: number,
): Promise<{ picked: Picked[]; problems: string[] }> {
  const problems: string[] = [];
  const usable = files.filter((f) => isPhotoFile(f) || isVideoFile(f));
  if (usable.length < files.length) {
    const n = files.length - usable.length;
    problems.push(
      n === 1 ? 'One file isn’t a photo or video.' : `${n} files aren’t photos or videos.`,
    );
  }
  if (usable.length > room) {
    problems.push(`Up to ${ATTACHMENTS_MAX} photos and videos go in one message.`);
  }
  const picked: Picked[] = [];
  for (const f of usable.slice(0, Math.max(0, room))) {
    const p = await pickFile(f);
    if (typeof p === 'string') problems.push(p);
    else picked.push(p);
  }
  return { picked, problems };
}

export function releasePicked(list: readonly Picked[]): void {
  for (const p of list) if (p.thumb) URL.revokeObjectURL(p.thumb);
}

/** What the outbox keeps for each file (lib/chatPrepare.ts uploads them). */
export function toMediaFiles(list: readonly Picked[]): MediaFile[] {
  return list.map((p) => ({
    blob: p.blob,
    type: p.type,
    mime: p.mime,
    width: p.width,
    height: p.height,
    durationMs: p.durationMs,
    caption: p.caption.trim().slice(0, 500),
    poster: p.poster,
    uploadId: null,
    done: false,
  }));
}

/** "Photo", "3 photos", "2 photos and a video" (the pending bubble's line). */
export function pickedSummary(list: ReadonlyArray<Pick<Picked, 'type'>>): string {
  const photos = list.filter((p) => p.type === 'photo').length;
  const videos = list.length - photos;
  const some = (n: number, one: string, a: string) => (n === 1 ? a : `${n} ${one}s`);
  if (photos && videos) {
    return `${some(photos, 'photo', 'A photo')} and ${some(videos, 'video', 'a video')}`;
  }
  if (videos) return some(videos, 'video', 'Video');
  return some(Math.max(1, photos), 'photo', 'Photo');
}

/** "3 files ready to send". */
export function readyText(n: number): string {
  return `${plural(n, 'file')} ready to send`;
}

function Thumb({
  p,
  index,
  onRemove,
  onCaption,
}: {
  p: Picked;
  index: number;
  onRemove: () => void;
  onCaption: (caption: string) => void;
}) {
  const what = `${p.type === 'photo' ? 'photo' : 'video'} ${index + 1}`;
  return (
    <li className="tray-item">
      <span className="tray-thumb">
        {p.thumb ? <img src={p.thumb} alt="" /> : <Play size={20} aria-hidden="true" />}
        {p.type === 'video' ? (
          <span className="media-badge" aria-hidden="true">
            {p.durationMs ? formatClock(p.durationMs) : 'Video'}
          </span>
        ) : null}
        <button
          type="button"
          className="tray-remove"
          aria-label={`Remove ${what}`}
          onClick={onRemove}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </span>
      <input
        className="tray-caption"
        type="text"
        maxLength={500}
        placeholder="Caption"
        aria-label={`Caption for ${what} (optional)`}
        value={p.caption}
        onChange={(e) => onCaption(e.target.value)}
      />
    </li>
  );
}

/** The tray above the message box: picked files, their captions, and why any were left out. */
export function AttachTray({
  files,
  preparing,
  problems,
  addToMedia,
  onRemove,
  onCaption,
  onClear,
  onDismiss,
}: {
  files: readonly Picked[];
  preparing: number;
  problems: readonly string[];
  addToMedia: boolean;
  onRemove: (key: string) => void;
  onCaption: (key: string, caption: string) => void;
  onClear: () => void;
  onDismiss: () => void;
}): ReactNode {
  const strip = useRef<HTMLUListElement>(null);
  const count = files.length;
  // New files show at the end of the strip.
  useEffect(() => {
    const el = strip.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [count]);
  if (!count && !preparing && !problems.length) return null;
  return (
    <section className="attach-tray" aria-label="Attached photos and videos">
      {count || preparing ? (
        <div className="tray-head">
          <Paperclip size={16} aria-hidden="true" />
          <span className="tray-head-text">
            <span className="tray-title" role="status">
              {preparing ? `Getting ${plural(preparing, 'file')} ready…` : readyText(count)}
            </span>
            <span className="tray-sub">
              {addToMedia ? 'Photos and videos also go to Media' : 'Chat only · not added to Media'}
            </span>
          </span>
          {count ? (
            <button
              type="button"
              className="icon-button"
              aria-label="Remove the attached files"
              onClick={onClear}
            >
              <X size={18} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}
      {count ? (
        <ul ref={strip} className={cx('tray-strip', count === 1 && 'is-one')}>
          {files.map((p, i) => (
            <Thumb
              key={p.key}
              p={p}
              index={i}
              onRemove={() => onRemove(p.key)}
              onCaption={(c) => onCaption(p.key, c)}
            />
          ))}
        </ul>
      ) : null}
      {problems.length ? (
        <div className="tray-problems" role="alert">
          <span>{problems.join(' ')}</span>
          <button type="button" className="link-button" onClick={onDismiss}>
            OK
          </button>
        </div>
      ) : null}
    </section>
  );
}
