// The bubbles for each kind of message besides text (design/mockups/Chat.dc.html): photos and
// videos, voice notes, GIFs, stickers, polls, live locations, link previews and automatic posts.
// The CSP allows no style attributes, so sizes worked out from data (bar widths and heights,
// picture shapes) are set through refs.

import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Link } from 'react-router';
import {
  Calendar,
  ChartColumn,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleCheck,
  HandCoins,
  Images,
  ImageOff,
  MapPin,
  Pause,
  PiggyBank,
  Play,
  ShoppingCart,
  Trophy,
  UserPen,
  Check,
} from 'lucide-react';
import {
  formatClock,
  type ChatAttachment,
  type ChatGif,
  type ChatMediaRef,
  type ChatMessage,
  type ChatSticker,
  type LinkPreview,
} from '@dg/shared/client';
import { cx } from '../../components/ui';
import { plural } from '../../lib/format';
import { useNow } from '../../session';
import { systemLink, systemText } from './system';
import { useChatUi } from './ui';

// ---- Sizes from data, through refs ----

/** Gives an element the shape of a picture (its width over its height). */
export function useAspect<T extends HTMLElement>(
  width: number | null | undefined,
  height: number | null | undefined,
): RefObject<T | null> {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    if (ref.current && width && height) ref.current.style.aspectRatio = `${width} / ${height}`;
  }, [width, height]);
  return ref;
}

/**
 * A looping GIF video that downloads and plays only while it's on screen (House GIFs can be
 * up to 100 MB, so a picker or a long chat mustn't fetch them all at once). Phones only
 * autoplay muted videos, and React doesn't set the muted attribute itself.
 */
export function useVisiblePlay(key: unknown): RefObject<HTMLVideoElement | null> {
  const ref = useRef<HTMLVideoElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.muted = true;
    el.defaultMuted = true;
    const play = () => void el.play().catch(() => undefined);
    if (typeof IntersectionObserver === 'undefined') {
      play();
      return;
    }
    const seen = new IntersectionObserver(([e]) => (e?.isIntersecting ? play() : el.pause()), {
      rootMargin: '200px',
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [key]);
  return ref;
}

/** A bar's width as a share of its track (poll results). */
function Fill({ pct, className }: { pct: number; className: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (ref.current) ref.current.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  }, [pct]);
  return <span ref={ref} className={className} aria-hidden="true" />;
}

// ---- Photos and videos ----

function MediaTile({ a, single }: { a: ChatAttachment; single: boolean }) {
  const ui = useChatUi();
  const shape = useAspect<HTMLDivElement>(single ? a.width : null, single ? a.height : null);
  const isVideo = a.type === 'video';
  const what = a.caption
    ? `${isVideo ? 'Video' : 'Photo'}: ${a.caption}`
    : isVideo
      ? 'Video'
      : 'Photo';
  if (a.status === 'failed') {
    return (
      <div ref={shape} className="media-tile media-note">
        <span>This video couldn’t be converted</span>
      </div>
    );
  }
  if (a.status === 'processing' || !a.file) {
    return (
      <div ref={shape} className="media-tile media-note" role="status">
        {a.poster ? <img src={a.poster.url} alt="" /> : null}
        <span className="media-badge">Processing…</span>
      </div>
    );
  }
  const picture = isVideo ? (a.poster?.url ?? null) : a.file.url;
  return (
    <div ref={shape} className="media-tile">
      <button
        type="button"
        className="media-open"
        aria-label={
          isVideo
            ? `Play ${what.toLowerCase()}${a.durationMs ? `, ${formatClock(a.durationMs)}` : ''}`
            : `Open ${what.toLowerCase()}`
        }
        onClick={() => ui.openViewer(a)}
      >
        {picture ? <img src={picture} alt={a.caption} loading="lazy" /> : null}
        {isVideo ? (
          <>
            <span className="media-play" aria-hidden="true">
              <Play size={18} fill="currentColor" />
            </span>
            {a.durationMs ? (
              <span className="media-badge" aria-hidden="true">
                {formatClock(a.durationMs)}
              </span>
            ) : null}
          </>
        ) : null}
      </button>
    </div>
  );
}

export function MediaGrid({ m }: { m: ChatMessage }) {
  const n = m.attachments.length;
  if (!n) return null;
  // Photos and videos also in Media: the first opens there (Media's viewer goes on to the rest).
  const inMedia = m.attachments.find((a) => a.mediaId)?.mediaId ?? null;
  const all = m.attachments.every((a) => a.mediaId);
  const grid = (
    <div className={cx('media-grid', n === 1 ? 'media-one' : n === 2 ? 'media-two' : 'media-many')}>
      {m.attachments.map((a) => (
        <MediaTile key={a.id} a={a} single={n === 1} />
      ))}
    </div>
  );
  if (!inMedia) return grid;
  // The mockup's "Also in Media" pill sits on the grid's top corner.
  return (
    <div className="media-grid-wrap">
      {grid}
      <Link
        className="media-also"
        to={`/media/item/${encodeURIComponent(inMedia)}`}
        aria-label={
          n === 1
            ? `Also in Media: open this ${m.attachments[0]!.type} in Media`
            : all
              ? 'Also in Media: open these in Media'
              : 'Some are also in Media: open them in Media'
        }
      >
        <span className="media-also-pill">
          <Images size={14} aria-hidden="true" />
          Also in Media
        </span>
      </Link>
    </div>
  );
}

/** A Media item shared with "Share to chat": opens it in Media, or says it's unavailable. */
export function MediaShareCard({ media }: { media: ChatMediaRef }) {
  const kind = media.type === 'video' ? 'Video' : 'Photo';
  if (!media.available) {
    return (
      <div className="media-share media-share-gone">
        <span className="media-share-thumb" aria-hidden="true">
          <ImageOff size={20} />
        </span>
        <span className="media-share-text">
          <span className="media-share-title">{kind} unavailable</span>
          <span className="media-share-sub">It was hidden, deleted or is in another trip.</span>
        </span>
      </div>
    );
  }
  const caption = media.caption.trim();
  const length = media.durationMs ? `, ${formatClock(media.durationMs)}` : '';
  return (
    <Link
      className="media-share"
      to={`/media/item/${encodeURIComponent(media.id)}`}
      aria-label={`Open ${kind.toLowerCase()} in Media${length}: ${caption || kind}, ${media.tripName}`}
    >
      <span className="media-share-thumb">
        {media.thumb ? <img src={media.thumb} alt="" loading="lazy" /> : null}
        {media.type === 'video' ? (
          <span className="media-badge" aria-hidden="true">
            <Play size={10} fill="currentColor" />
            {media.durationMs ? formatClock(media.durationMs) : null}
          </span>
        ) : null}
      </span>
      <span className="media-share-text">
        <span className="media-share-title">{caption || kind}</span>
        <span className="media-share-sub">
          <Images size={12} aria-hidden="true" /> {media.tripName} · Media
        </span>
      </span>
      <ChevronRight size={18} aria-hidden="true" className="media-share-chevron" />
    </Link>
  );
}

// ---- Voice notes ----

/** The waveform: one bar per stored peak, filled in up to where it's played. */
function Waveform({ peaks, played }: { peaks: number[]; played: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const bars = ref.current?.children;
    if (!bars) return;
    for (let i = 0; i < bars.length; i++) {
      const h = Math.max(0.12, Math.min(1, peaks[i] ?? 0));
      (bars[i] as HTMLElement).style.height = `${Math.round(h * 100)}%`;
    }
  }, [peaks]);
  const bars = peaks.length ? peaks : Array.from({ length: 30 }, () => 0.2);
  const upTo = Math.round(played * bars.length);
  return (
    <span ref={ref} className="wave" aria-hidden="true">
      {bars.map((_, i) => (
        <span key={i} className={i < upTo ? 'is-played' : undefined} />
      ))}
    </span>
  );
}

export function VoiceNoteView({ m }: { m: ChatMessage }) {
  const ui = useChatUi();
  const v = m.voice!;
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState(false);
  const who = m.author ? (m.author.id === ui.meId ? 'your' : `${m.author.nickname}’s`) : 'the';
  const ready = v.status === 'ready' && v.file;
  const duration = v.durationMs;

  const toggle = () => {
    const el = audio.current;
    if (!el) return;
    if (el.paused) {
      // One voice note at a time.
      document.querySelectorAll('audio').forEach((other) => other !== el && other.pause());
      void el.play().catch(() => setPlaying(false));
    } else el.pause();
  };

  const t = v.transcript;
  return (
    <div className="bubble bubble-voice">
      <div className="voice-row">
        <button
          type="button"
          className="voice-play"
          disabled={!ready}
          aria-label={`${playing ? 'Pause' : 'Play'} ${who} voice note, ${formatClock(duration)}`}
          onClick={toggle}
        >
          <span aria-hidden="true">
            {playing ? (
              <Pause size={16} fill="currentColor" />
            ) : (
              <Play size={16} fill="currentColor" />
            )}
          </span>
        </button>
        <span className="voice-track">
          <Waveform peaks={v.peaks} played={duration ? at / duration : 0} />
          {ready ? (
            <input
              className="voice-seek"
              type="range"
              min={0}
              max={duration}
              step={100}
              value={Math.min(at, duration)}
              aria-label="Position in the voice note"
              aria-valuetext={formatClock(at)}
              onChange={(e) => {
                const ms = Number(e.target.value);
                setAt(ms);
                if (audio.current) audio.current.currentTime = ms / 1000;
              }}
            />
          ) : null}
        </span>
        <span className="voice-time">
          {v.status === 'processing'
            ? 'Processing…'
            : formatClock(playing || at > 0 ? at : duration)}
        </span>
        {ready ? (
          <audio
            ref={audio}
            src={v.file!.url}
            preload="none"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => {
              setPlaying(false);
              setAt(0);
            }}
            onTimeUpdate={(e) => setAt(e.currentTarget.currentTime * 1000)}
          />
        ) : null}
      </div>
      {v.status === 'failed' ? (
        <p className="voice-note-line">This voice note couldn’t be converted</p>
      ) : null}
      {t.status === 'done' ? (
        <div className="transcript">
          <button
            type="button"
            className="transcript-toggle"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            <span>{open ? 'Hide transcript' : 'Show transcript'}</span>
            {open ? (
              <ChevronUp size={14} aria-hidden="true" />
            ) : (
              <ChevronDown size={14} aria-hidden="true" />
            )}
          </button>
          {open ? (
            <div className="transcript-body">
              <span className="transcript-note">Transcript · made privately on our server</span>
              <p>{t.text}</p>
            </div>
          ) : null}
        </div>
      ) : t.status === 'pending' && ui.state?.transcripts && v.status !== 'failed' ? (
        <p className="voice-note-line">Transcript on its way…</p>
      ) : null}
    </div>
  );
}

// ---- GIFs and stickers ----

/** A GIF loops quietly by itself; a GIPHY one says so. "GIF no longer available" if it's gone. */
export function GifView({ gif }: { gif: ChatGif }) {
  const [broken, setBroken] = useState(false);
  const shape = useAspect<HTMLDivElement>(gif.width, gif.height);
  const label = `GIF${gif.title ? `: ${gif.title}` : ''}`;
  const video = useVisiblePlay(gif.mp4);
  if (broken) {
    return (
      <div className="bubble gif gif-gone" role="img" aria-label="GIF no longer available">
        GIF no longer available
      </div>
    );
  }
  return (
    <div ref={shape} className="gif">
      {gif.mp4 ? (
        <video
          ref={video}
          src={gif.mp4}
          preload="none"
          loop
          muted
          playsInline
          aria-label={label}
          onError={() => setBroken(true)}
        />
      ) : (
        <img src={gif.url} alt={label} loading="lazy" onError={() => setBroken(true)} />
      )}
      <span className="media-badge" aria-hidden="true">
        {gif.source === 'giphy' ? 'GIF · via GIPHY' : 'GIF'}
      </span>
    </div>
  );
}

export function StickerView({ sticker }: { sticker: ChatSticker }) {
  return (
    <img
      className="sticker"
      src={sticker.url}
      alt={`Sticker${sticker.name ? `: ${sticker.name}` : ''}`}
    />
  );
}

// ---- Polls ----

export function PollView({ m }: { m: ChatMessage }) {
  const ui = useChatUi();
  const p = m.poll!;
  const closed = p.closedAt !== null;
  const votes = plural(p.total, 'vote');
  const status = closed
    ? `Poll · closed · ${votes}`
    : `Poll · ${votes} · ${p.myVote ? 'you can change yours' : 'tap to vote'}`;
  return (
    <div className="bubble bubble-poll">
      <div className="poll-head">
        <span className="poll-status">
          <ChartColumn size={14} aria-hidden="true" />
          {status}
        </span>
        <span className="poll-question">{p.question}</span>
      </div>
      <div className="poll-options">
        {p.options.map((o) => {
          const mine = p.myVote === o.id;
          const pct = p.total ? (o.votes / p.total) * 100 : 0;
          return (
            <button
              key={o.id}
              type="button"
              className={cx('poll-option', mine && 'is-mine')}
              aria-pressed={mine}
              disabled={closed || !ui.canPost}
              onClick={() => void ui.actions.vote(m, mine ? null : o.id)}
            >
              <Fill pct={pct} className="poll-fill" />
              <span className="poll-label">
                {mine ? <Check size={16} aria-hidden="true" /> : null}
                <span>{o.text}</span>
              </span>
              <span className="poll-votes">{plural(o.votes, 'vote')}</span>
            </button>
          );
        })}
      </div>
      {p.canClose && !closed ? (
        <button type="button" className="link-button" onClick={() => void ui.actions.closePoll(m)}>
          Close poll
        </button>
      ) : null}
    </div>
  );
}

// ---- Live location ----

/** "just now", "2 min ago", "1 h ago". */
function agoShort(ms: number, now: number): string {
  const min = Math.floor(Math.max(0, now - ms) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  return `${Math.floor(min / 60)} h ago`;
}

export function LocationCard({ m }: { m: ChatMessage }) {
  const ui = useChatUi();
  const now = useNow(30_000);
  const loc = m.location!;
  const name = m.author?.nickname ?? 'Someone';
  const map = loc.active ? ui.extras.locationMap?.(m) : null;
  if (!loc.active) {
    return (
      <div className="bubble location location-ended">
        <MapPin size={18} aria-hidden="true" />
        <span>Shared live location · ended</span>
      </div>
    );
  }
  const where = [
    loc.milesToOffRamp !== null ? `${Math.round(loc.milesToOffRamp)} mi out` : null,
    `updated ${agoShort(loc.updatedAt, now)}`,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="bubble location">
      <span className="location-map">
        {map ?? <MapPin size={28} aria-hidden="true" />}
        <span className="live-badge">
          <span className="live-dot" aria-hidden="true" />
          Live
        </span>
      </span>
      <span className="location-text">
        <span className="location-title">Sharing live location</span>
        <span className="location-sub">{where}</span>
        <span className="location-sub">Updates while {name}’s app is open</span>
        {loc.mine ? (
          <button
            type="button"
            className="link-button"
            onClick={() => void ui.actions.stopLocation(m)}
          >
            Stop sharing
          </button>
        ) : null}
      </span>
    </div>
  );
}

// ---- Link previews ----

export function LinkCard({ preview }: { preview: LinkPreview }) {
  return (
    <a
      className="link-preview"
      href={preview.url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Open link: ${preview.title || preview.url}, on ${preview.site}`}
    >
      {preview.image ? <img src={preview.image.url} alt="" loading="lazy" /> : null}
      <span className="link-site">{preview.site} · fetched by our server</span>
      {preview.title ? <span className="link-title">{preview.title}</span> : null}
      {preview.description ? <span className="link-desc">{preview.description}</span> : null}
    </a>
  );
}

// ---- Automatic posts ----

const SYSTEM_ICONS = {
  nickname: UserPen,
  pool_created: PiggyBank,
  pool_bought: ShoppingCart,
  collector_changed: HandCoins,
  payment_confirmed: CircleCheck,
  countdown: Calendar,
  trip_created: Calendar,
  trip_changed: Calendar,
  trip_starts_soon: Calendar,
  prizes_open: Trophy,
  prizes_closing: Trophy,
  prizes_closed: Trophy,
  prizes_ceremony: Trophy,
  prizes_done: Trophy,
} as const;

export function SystemPostRow({ m }: { m: ChatMessage }) {
  const ui = useChatUi();
  const post = m.system!;
  const Icon = SYSTEM_ICONS[post.type] ?? Calendar;
  return (
    <Link
      className={cx('system-post', post.type === 'payment_confirmed' && 'is-paid')}
      to={systemLink(post, ui.currentTripId)}
    >
      <Icon size={16} aria-hidden="true" />
      <span>{systemText(post, ui.meId) || m.text}</span>
      <ChevronRight size={16} aria-hidden="true" />
    </Link>
  );
}
