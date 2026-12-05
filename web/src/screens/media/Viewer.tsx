// The viewer (/media/item/:id; Media-Viewer mockup): one photo or video, full screen on black,
// with its details below on phones and in a panel beside it on wide screens. Swipe or the arrow
// keys step through the list it was opened from (the timeline's order, Best of, the trash).
// `?trash=1` opens an item in the trash, to restore it.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import {
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  ImageOff,
  LoaderCircle,
  Play,
  SearchX,
  X,
} from 'lucide-react';
import type { MediaItem, MediaTile } from '@dg/shared/client';
import { errorMessage, isApiError } from '../../api/client';
import { useMediaItem, useMediaTimeline } from '../../api/media';
import { Button, ButtonLink, Spinner, cx } from '../../components/ui';
import { useWide } from '../chat/ui';
import {
  DarkDetails,
  ItemSheets,
  PanelDetails,
  PanelFooter,
  manageEntries,
  useItemControls,
  type ItemControls,
} from './ItemDetails';
import { formatDuration } from './Tile';
import { STOPPED, startVideo } from './video';
import {
  dayShortName,
  isViewerList,
  neighbours,
  positionLabel,
  swipeDirection,
  type ViewerList,
} from './timeline';

const itemPath = (id: string, trash: boolean) =>
  `/media/item/${encodeURIComponent(id)}${trash ? '?trash=1' : ''}`;

/**
 * On a phone the stage is as tall as the picture needs at full width (up to 62% of the screen),
 * so the details and actions start right under it, as in the mockup.
 */
function fitStage(item: MediaItem) {
  const ratio = item.width && item.height ? item.height / item.width : 0.75;
  return (el: HTMLDivElement | null) => {
    el?.style.setProperty('--media-ratio', String(ratio));
  };
}

/** The picture, or the video behind a Play button (the stream starts only when asked). */
export function MediaStage(props: { item: MediaItem; className?: string }) {
  // A new item starts paused.
  return <Stage key={props.item.id} {...props} />;
}

function Stage({ item, className }: { item: MediaItem; className?: string }) {
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const el = video.current;
    if (!playing || !el) return;
    let stop: (() => void) | null = null;
    let gone = false;
    // It couldn't play, or stopped for good: back to the Play button, so playing again starts
    // afresh (the error stays until then).
    const failed = (message: string) => {
      if (gone) return;
      setError(message);
      setPlaying(false);
    };
    void startVideo(el, item, failed)
      .then((s) => {
        if (gone) s();
        else stop = s;
      })
      .catch(() => failed(STOPPED));
    return () => {
      gone = true;
      stop?.();
      el.removeAttribute('src');
      el.load();
    };
  }, [playing, item.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const picture = item.display ?? item.thumb;
  const what = item.type === 'video' ? 'Video' : 'Photo';
  const alt = item.caption ? `${what}: ${item.caption}` : `${what} by ${item.uploader.nickname}`;

  let body;
  if (item.status === 'processing') {
    body = (
      <span className="media-stage-state">
        <LoaderCircle size={28} className="media-spin" aria-hidden="true" />
        Processing…
      </span>
    );
  } else if (!picture && item.status !== 'ready') {
    body = (
      <span className="media-stage-state">
        <ImageOff size={28} aria-hidden="true" />
        {item.status === 'failed' ? 'Couldn’t read this file' : 'Already in this trip'}
      </span>
    );
  } else if (item.type === 'video' && playing) {
    body = (
      <video
        ref={video}
        className="media-stage-media"
        poster={picture ?? undefined}
        controls
        playsInline
        aria-label={alt}
      />
    );
  } else {
    body = (
      <>
        {picture ? (
          <img className="media-stage-media" src={picture} alt={alt} draggable={false} />
        ) : null}
        {item.type === 'video' && item.video ? (
          <button
            type="button"
            className="mplay"
            aria-label={`Play video${item.durationMs ? `, ${formatDuration(item.durationMs)}` : ''}`}
            onClick={() => {
              setError(null);
              setPlaying(true);
            }}
          >
            <Play size={26} fill="currentColor" aria-hidden="true" />
          </button>
        ) : null}
      </>
    );
  }
  return (
    <div className={cx('media-stage', className)}>
      {body}
      {error ? (
        <p className="media-stage-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** The ⋯ menu (phone): the uploader's, organizers' and everyone else's actions. */
export function MoreMenu({ item, controls }: { item: MediaItem; controls: ItemControls }) {
  const [open, setOpen] = useState(false);
  // The menu's buttons go when it closes: focus goes back to "More options" first, so it isn't
  // lost to the page, and a sheet an action opens returns it there when it closes.
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    trigger.current?.focus();
    setOpen(false);
  };
  const { own, others, organizers } = manageEntries(item, controls);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      trigger.current?.focus();
      setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  if (!own.length && !others.length && !organizers.length) return <span />;
  const groups = [
    { id: 'own', title: `${item.uploader.nickname} (uploader) or an admin`, entries: own },
    { id: 'org', title: 'Organizers and admins', entries: organizers },
    { id: 'else', title: 'Everyone else · sent privately', entries: others },
  ].filter((g) => g.entries.length);
  return (
    <div className="media-more">
      <button
        ref={trigger}
        type="button"
        className={cx('media-round', open && 'is-open')}
        aria-label="More options"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Ellipsis size={22} aria-hidden="true" />
      </button>
      {open ? (
        <>
          <button
            type="button"
            className="media-menu-scrim"
            aria-label="Close the menu"
            tabIndex={-1}
            onClick={close}
          />
          <div className="media-menu" role="group" aria-label="More options">
            {groups.map((g) => (
              <div
                key={g.id}
                className="media-menu-group"
                role="group"
                aria-labelledby={`vm-${g.id}`}
              >
                <p id={`vm-${g.id}`} className="media-menu-title">
                  {g.title}
                </p>
                {g.entries.map((e) => (
                  <button
                    key={e.key}
                    type="button"
                    className={cx('media-menu-item', e.danger && 'is-danger')}
                    disabled={e.disabled}
                    onClick={() => {
                      close();
                      e.run();
                    }}
                  >
                    {e.icon}
                    <span className="media-menu-text">
                      <span>{e.label}</span>
                      {e.note ? <span className="media-menu-note">{e.note}</span> : null}
                    </span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

/**
 * Close: back to where the viewer was opened from (Media with its filters, Best of, Search, the
 * chat…; stepping replaces the entry, so one step back is always the way out). Opened directly,
 * with nothing to go back to, it goes to `to`.
 */
function CloseLink({ to, className, size }: { to: string; className: string; size: number }) {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <Link
      className={className}
      to={to}
      aria-label="Close"
      onClick={(e) => {
        if (location.key === 'default' || e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        void navigate(-1);
      }}
    >
      <X size={size} aria-hidden="true" />
    </Link>
  );
}

function ItemNotFound({ back }: { back: string }) {
  return (
    <div className="page page-top">
      <div className="card empty">
        <span className="empty-icon">
          <SearchX size={30} aria-hidden="true" />
        </span>
        <h1 className="section-title">We couldn’t find that photo or video</h1>
        <p className="lede">It may have been deleted, hidden, or it’s on a trip you can’t see.</p>
        <ButtonLink to={back} variant="secondary" small>
          Back to Media
        </ButtonLink>
      </div>
    </div>
  );
}

export function MediaViewer() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const trash = params.get('trash') === '1';
  const location = useLocation();
  const navigate = useNavigate();
  const wide = useWide();
  const passed = isViewerList(location.state) ? location.state : null;
  const query = useMediaItem(id, { trash });
  const item = query.data;
  // The trip's timeline (usually cached already): who can be tagged, hashtag suggestions, the
  // days for "Day 1 · 6 of 9", and the list to step through when none was passed in.
  const timeline = useMediaTimeline(item?.tripId, { enabled: !!item });
  const tl = timeline.data;

  // The list to step through: the one passed in, else the trip's timeline (when it holds this).
  const list: ViewerList | null = useMemo(() => {
    if (passed) return passed;
    if (!tl || !tl.items.some((t) => t.id === id)) return null;
    return {
      ids: tl.items.filter((t) => t.status !== 'failed' || t.id === id).map((t) => t.id),
      kind: 'timeline',
      from: `/media?trip=${encodeURIComponent(tl.trip.id)}`,
    };
  }, [passed, tl, id]);

  const tilesById = useMemo(() => {
    const m = new Map<string, Pick<MediaTile, 'day'>>();
    for (const t of tl?.items ?? []) m.set(t.id, t);
    if (item) m.set(item.id, item);
    return m;
  }, [tl, item]);
  const trip = tl?.trip;
  const dayName = useCallback((day: string) => dayShortName(day, trip), [trip]);

  const nav = list ? neighbours(list.ids, id) : { index: -1, prev: null, next: null };
  const back =
    list?.from ??
    (item
      ? `/media${trash ? '/trash' : ''}?trip=${encodeURIComponent(item.tripId)}`
      : trash
        ? '/media/trash'
        : '/media');
  const position = list ? positionLabel(list, id, tilesById, dayName) : null;

  const go = useCallback(
    (to: string | null, ids?: string[]) => {
      if (!to) return;
      void navigate(itemPath(to, trash), {
        replace: true,
        state: list ? { ...list, ids: ids ?? list.ids } : undefined,
      });
    },
    [navigate, trash, list],
  );

  const onGone = useCallback(
    (gone: MediaItem) => {
      const ids = list?.ids.filter((x) => x !== gone.id);
      const to = nav.next ?? nav.prev;
      if (to) go(to, ids);
      else void navigate(back, { replace: true });
    },
    [list, nav.next, nav.prev, go, navigate, back],
  );
  const onRestored = useCallback(
    (back2: MediaItem) => void navigate(itemPath(back2.id, false), { replace: true }),
    [navigate],
  );
  const controls = useItemControls(item, { onGone, onRestored });

  // Arrow keys step through the list (not while typing or in a sheet).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [contenteditable], dialog, video')) return;
      if (e.key === 'ArrowLeft' && nav.prev) go(nav.prev);
      else if (e.key === 'ArrowRight' && nav.next) go(nav.next);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [nav.prev, nav.next, go]);

  // Swipes on the picture step too.
  const start = useRef<{ x: number; y: number } | null>(null);
  const swipe = {
    onPointerDown: (e: ReactPointerEvent) => {
      // Not on a playing video (dragging its timeline) or a button.
      const on = e.target as Element;
      if (e.pointerType === 'mouse' || on.closest('video, button, a')) return;
      start.current = { x: e.clientX, y: e.clientY };
    },
    onPointerUp: (e: ReactPointerEvent) => {
      const s = start.current;
      start.current = null;
      if (!s) return;
      const dir = swipeDirection(e.clientX - s.x, e.clientY - s.y);
      if (dir === 'prev') go(nav.prev);
      if (dir === 'next') go(nav.next);
    },
    onPointerCancel: () => {
      start.current = null;
    },
  };

  if (query.isError && isApiError(query.error, 'not_found')) return <ItemNotFound back={back} />;
  if (!item) {
    return query.isError ? (
      <div className="page page-top">
        <div className="card empty">
          <p className="lede">{errorMessage(query.error)}</p>
          <Button variant="secondary" small onClick={() => void query.refetch()}>
            Try again
          </Button>
        </div>
      </div>
    ) : (
      <div className="media-viewer is-loading">
        <Spinner />
      </div>
    );
  }

  const arrows = (
    <>
      <button
        type="button"
        className="media-step media-step-prev"
        aria-label="Previous photo or video"
        disabled={!nav.prev}
        onClick={() => go(nav.prev)}
      >
        <ChevronLeft size={22} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="media-step media-step-next"
        aria-label="Next photo or video"
        disabled={!nav.next}
        onClick={() => go(nav.next)}
      >
        <ChevronRight size={22} aria-hidden="true" />
      </button>
    </>
  );

  const sheets = (
    <ItemSheets
      item={item}
      controls={controls}
      taggable={tl?.taggable ?? item.taggedPeople}
      tripHashtags={tl?.hashtags ?? []}
    />
  );

  if (wide) {
    return (
      <div className="media-viewer is-wide">
        <div className="media-viewer-stage" {...swipe}>
          <MediaStage item={item} />
          {list ? arrows : null}
        </div>
        <aside className="media-panel" aria-label={`About this ${item.type}`}>
          <div className="media-panel-head">
            <CloseLink className="media-panel-close" to={back} size={20} />
            <span className="media-panel-pos" aria-live="polite">
              {position ?? (trash ? 'Recently deleted' : '')}
            </span>
          </div>
          <div className="media-panel-body">
            <PanelDetails key={item.id} item={item} controls={controls} heading="h1" />
          </div>
          <PanelFooter key={item.id} item={item} />
        </aside>
        {sheets}
      </div>
    );
  }

  return (
    <div className="media-viewer">
      <header className="media-viewer-head">
        <CloseLink className="media-round" to={back} size={22} />
        <span className="media-viewer-pos" aria-live="polite">
          {position ?? (trash ? 'Recently deleted' : '')}
        </span>
        {item.deletedAt ? <span /> : <MoreMenu item={item} controls={controls} />}
      </header>
      <div className="media-viewer-stage" ref={fitStage(item)} {...swipe}>
        <MediaStage item={item} />
        {list && list.ids.length > 1 ? arrows : null}
      </div>
      <DarkDetails key={item.id} item={item} controls={controls} />
      {sheets}
    </div>
  );
}
