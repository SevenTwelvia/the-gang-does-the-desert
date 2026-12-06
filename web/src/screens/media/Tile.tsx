// One photo or video as a square tile. Shared by Media's grids (the screens agent owns this file)
// and the Media parts of other screens (Home's and Past trip's Best of strips, Search, Profile),
// which use MediaTileLink({ tile, className }).

import type { ReactNode } from 'react';
import { Link } from 'react-router';
import {
  Check,
  EyeOff,
  LoaderCircle,
  MessageCircle,
  Play,
  Star,
  TriangleAlert,
  Trophy,
} from 'lucide-react';
import type { MediaTile as Tile } from '@dg/shared/client';
import { cx } from '../../components/ui';

/** "0:42", "12:05", "1:02:09". */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

/**
 * The tile's name for screen readers: "Golden hour from the ridge, by Sandy, 5:41 PM, one of your
 * favorites"; videos start "Video, 0:42: …". Times are the viewer's local time. Best of says
 * "12 favorites" instead of the time; the desktop grid adds "4 comments".
 */
export function tileLabel(
  tile: Tile,
  opts: { favoritesCount?: boolean; comments?: boolean; award?: string } = {},
): string {
  const what = tile.caption.trim() || (tile.type === 'video' ? 'Video' : 'Photo');
  // A Best of strip's winning photo: "Star trails, by Mojave Mo. Photo of the Trip, 12 favorites".
  const by = `${what}, by ${tile.uploader.nickname}`;
  const parts = [opts.award ? `${by}. ${opts.award}` : by];
  if (opts.favoritesCount) {
    parts.push(tile.favorites === 1 ? '1 favorite' : `${tile.favorites} favorites`);
  } else {
    parts.push(timeFmt.format(tile.takenAt));
    if (tile.favorited) parts.push('one of your favorites');
  }
  if (opts.comments && tile.comments) {
    parts.push(tile.comments === 1 ? '1 comment' : `${tile.comments} comments`);
  }
  if (tile.hidden) parts.push('hidden');
  if (tile.status === 'processing') parts.push('processing');
  if (tile.status === 'failed') parts.push('couldn’t be read');
  const label = parts.join(', ');
  if (tile.type !== 'video') return label;
  const length = tile.durationMs ? `, ${formatDuration(tile.durationMs)}` : '';
  return `Video${length}: ${label}`;
}

/** What's drawn on a tile: the picture, the marks in its corners and its state. */
function TileFace({
  tile,
  showFavorites,
  showComments,
  check,
  corner,
  award,
}: {
  tile: Tile;
  /** Best of: the favorites count instead of the viewer's own star. */
  showFavorites?: boolean;
  showComments?: boolean;
  /** Select mode: the check circle (true: picked). */
  check?: boolean;
  /** A note at the bottom left ("29 days left" in the trash). */
  corner?: string;
  /** Best of strips: the prize it won ("Photo of the Trip"), in a white chip at the bottom left. */
  award?: string;
}) {
  return (
    <>
      {tile.thumb ? (
        <img src={tile.thumb} alt="" loading="lazy" decoding="async" draggable={false} />
      ) : tile.status === 'failed' ? null : (
        <span className="mtile-state" aria-hidden="true">
          <LoaderCircle size={20} className="media-spin" />
          <span>Processing…</span>
        </span>
      )}
      {tile.hidden ? (
        <span className="mtile-hidden" aria-hidden="true">
          <EyeOff size={12} />
          Hidden
        </span>
      ) : null}
      <span className="mtile-marks" aria-hidden="true">
        {award ? (
          <span className="mtile-award">
            <Trophy size={12} />
            {award}
          </span>
        ) : null}
        {showFavorites ? (
          <span className="mtile-pill">
            <Star size={10} fill="currentColor" />
            {tile.favorites}
          </span>
        ) : tile.favorited ? (
          <span className="mtile-dot">
            <Star size={12} fill="currentColor" />
          </span>
        ) : null}
        {showComments && tile.comments ? (
          <span className="mtile-pill">
            <MessageCircle size={11} />
            {tile.comments}
          </span>
        ) : null}
      </span>
      {tile.type === 'video' && tile.durationMs ? (
        <span className="mtile-duration" aria-hidden="true">
          <Play size={10} fill="currentColor" />
          {formatDuration(tile.durationMs)}
        </span>
      ) : null}
      {corner ? (
        <span className="mtile-corner" aria-hidden="true">
          {corner}
        </span>
      ) : null}
      {check !== undefined ? (
        <span className={cx('mtile-check', check && 'is-on')} aria-hidden="true">
          {check ? <Check size={14} strokeWidth={3} /> : null}
        </span>
      ) : null}
    </>
  );
}

export function MediaTileLink({
  tile,
  className,
  to,
  state,
  showFavorites,
  label,
  corner,
  award,
}: {
  tile: Tile;
  className?: string;
  /** Where it opens (the viewer by default). */
  to?: string;
  /** Router state for the viewer (the list to step through). */
  state?: unknown;
  showFavorites?: boolean;
  label?: string;
  /** A note at the bottom left ("29 days left"); say it in `label` too. */
  corner?: string;
  /** The prize it won ("Photo of the Trip"); say it in `label` too. */
  award?: string;
}) {
  return (
    <Link
      to={to ?? `/media/item/${encodeURIComponent(tile.id)}`}
      state={state}
      className={cx('mtile', tile.status !== 'ready' && 'is-pending', className)}
      aria-label={label ?? tileLabel(tile, { favoritesCount: showFavorites })}
    >
      <TileFace tile={tile} showFavorites={showFavorites} corner={corner} award={award} />
    </Link>
  );
}

/** A tile that's a button: picking in select mode, or opening in the desktop side panel. */
export function MediaTileButton({
  tile,
  onClick,
  label,
  selected,
  current,
  showFavorites,
  showComments,
}: {
  tile: Tile;
  onClick: () => void;
  label: string;
  /** Select mode: whether it's picked (undefined: not selecting). */
  selected?: boolean;
  /** Desktop: the one open in the side panel. */
  current?: boolean;
  showFavorites?: boolean;
  showComments?: boolean;
}) {
  const selecting = selected !== undefined;
  return (
    <button
      type="button"
      className={cx(
        'mtile',
        tile.status !== 'ready' && 'is-pending',
        (selecting ? selected : current) && 'is-marked',
      )}
      aria-label={label}
      aria-pressed={selecting ? selected : undefined}
      aria-current={!selecting && current ? 'true' : undefined}
      onClick={onClick}
    >
      <TileFace
        tile={tile}
        showFavorites={showFavorites}
        showComments={showComments}
        check={selecting ? selected : undefined}
      />
    </button>
  );
}

/** The uploader's own file that couldn't be read: "Couldn't read this file", with Delete. */
export function FailedTile({ tile, action }: { tile: Tile; action: ReactNode }) {
  return (
    <div className="mtile is-failed" role="group" aria-label={tileLabel(tile)}>
      <span className="mtile-state">
        <TriangleAlert size={18} aria-hidden="true" />
        <span>Couldn’t read this file</span>
        {action}
      </span>
    </div>
  );
}
