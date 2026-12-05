// How a message still in the outbox shows what it carries before the server has it: thumbnails
// of its photos and videos with how far the upload has got, the voice note's waveform, the GIF,
// sticker, poll or live location.

import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { formatClock } from '@dg/shared/client';
import { ChartColumn, MapPin, Mic, Play } from 'lucide-react';
import { useChatAssets } from '../../api/chat';
import { cx } from '../../components/ui';
import {
  MEDIA_PREPARE,
  VOICE_PREPARE,
  type MediaPrepareData,
  type VoicePrepareData,
} from '../../lib/chatPrepare';
import type { OutboxItem } from '../../lib/outbox';
import { subscribeUploadProgress, uploadProgress } from '../../lib/upload';
import { houseGif } from './GifPicker';
import { GifView, StickerView, useAspect } from './parts';

function useProgress(clientId: string): number | null {
  return useSyncExternalStore(subscribeUploadProgress, () => uploadProgress(clientId));
}

/** A picture kept on the phone (a Blob), shown through a short-lived address. */
function BlobImg({ blob }: { blob: Blob | null }) {
  const img = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const el = img.current;
    if (!(blob instanceof Blob) || !el) return;
    const u = URL.createObjectURL(blob);
    el.src = u;
    return () => {
      el.removeAttribute('src');
      URL.revokeObjectURL(u);
    };
  }, [blob]);
  return blob instanceof Blob ? <img ref={img} alt="" /> : null;
}

function PendingTile({ f, single }: { f: MediaPrepareData['files'][number]; single: boolean }) {
  const shape = useAspect<HTMLDivElement>(single ? f.width : null, single ? f.height : null);
  return (
    <div ref={shape} className="media-tile media-pending">
      <BlobImg blob={f.type === 'photo' ? f.blob : f.poster} />
      {f.type === 'video' ? (
        <span className="media-play" aria-hidden="true">
          <Play size={18} fill="currentColor" />
        </span>
      ) : null}
    </div>
  );
}

function UploadBar({ clientId }: { clientId: string }) {
  const p = useProgress(clientId);
  const fill = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (fill.current) fill.current.style.width = `${Math.round((p ?? 0) * 100)}%`;
  }, [p]);
  if (p === null) return null;
  const pct = Math.round(p * 100);
  return (
    <span
      className="upload-progress"
      role="progressbar"
      aria-label="Uploading"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
    >
      <span className="upload-track" aria-hidden="true">
        <span ref={fill} className="upload-fill" />
      </span>
      <span className="upload-text">Uploading {pct}%</span>
    </span>
  );
}

function PendingMedia({ item, data }: { item: OutboxItem; data: MediaPrepareData }) {
  const n = data.files.length;
  return (
    <div className="pending-media">
      <div
        className={cx('media-grid', n === 1 ? 'media-one' : n === 2 ? 'media-two' : 'media-many')}
      >
        {data.files.map((f, i) => (
          <PendingTile key={i} f={f} single={n === 1} />
        ))}
      </div>
      <UploadBar clientId={item.clientId} />
    </div>
  );
}

function PendingVoice({ item, data }: { item: OutboxItem; data: VoicePrepareData }) {
  const wave = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const bars = wave.current?.children;
    if (!bars) return;
    for (let i = 0; i < bars.length; i++) {
      const h = Math.max(0.12, Math.min(1, data.peaks[i] ?? 0));
      (bars[i] as HTMLElement).style.height = `${Math.round(h * 100)}%`;
    }
  }, [data.peaks]);
  return (
    <div className="bubble bubble-voice">
      <div className="voice-row">
        <span className="voice-play" aria-hidden="true">
          <Mic size={16} />
        </span>
        <span className="voice-track">
          <span ref={wave} className="wave" aria-hidden="true">
            {(data.peaks.length ? data.peaks : Array.from({ length: 30 }, () => 0.2)).map(
              (_, i) => (
                <span key={i} />
              ),
            )}
          </span>
        </span>
        <span className="voice-time">{formatClock(data.durationMs)}</span>
      </div>
      <UploadBar clientId={item.clientId} />
    </div>
  );
}

function PendingAsset({ item }: { item: OutboxItem }) {
  const assets = useChatAssets();
  const b = item.body;
  if (b.gif?.source === 'giphy') return <GifView gif={b.gif} />;
  if (b.gif?.source === 'house') {
    const id = b.gif.id;
    const a = assets.data?.gifs.find((g) => g.id === id);
    return a ? <GifView gif={houseGif(a)} /> : <p className="bubble">GIF</p>;
  }
  if (b.sticker) {
    const a = assets.data?.stickers.find((s) => s.id === b.sticker);
    return a ? (
      <StickerView sticker={{ id: a.id, name: a.name, url: a.url, removed: false }} />
    ) : (
      <p className="bubble">Sticker</p>
    );
  }
  return null;
}

/** What a pending message carries, above its "Sending…" line. */
export function PendingPreview({ item }: { item: OutboxItem }) {
  const p = item.prepare;
  if (p?.kind === MEDIA_PREPARE && p.data) {
    return <PendingMedia item={item} data={p.data as MediaPrepareData} />;
  }
  if (p?.kind === VOICE_PREPARE && p.data) {
    return <PendingVoice item={item} data={p.data as VoicePrepareData} />;
  }
  const b = item.body;
  if (b.gif || b.sticker) return <PendingAsset item={item} />;
  if (b.poll) {
    return (
      <div className="bubble bubble-poll">
        <div className="poll-head">
          <span className="poll-status">
            <ChartColumn size={14} aria-hidden="true" />
            Poll
          </span>
          <span className="poll-question">{b.poll.question}</span>
        </div>
        <ul className="pending-poll">
          {b.poll.options.map((o, i) => (
            <li key={i}>{o}</li>
          ))}
        </ul>
      </div>
    );
  }
  if (b.location) {
    return (
      <div className="bubble location">
        <span className="location-map">
          <MapPin size={28} aria-hidden="true" />
        </span>
        <span className="location-text">
          <span className="location-title">Sharing live location</span>
        </span>
      </div>
    );
  }
  return null;
}
