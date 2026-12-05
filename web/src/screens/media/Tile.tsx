// One photo or video as a square tile linking to the viewer. Shared by Media's grids (the
// screens agent owns this file and may restyle it; keep the props) and the Media parts of other
// screens (Home's and Past trip's Best of strips, Search, Profile).
import { Link } from 'react-router';
import type { MediaTile as Tile } from '@dg/shared/client';

/** "0:42", "12:05", "1:02:09". */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/**
 * The tile's name for screen readers: "Golden hour from the ridge, by Sandy, 5:41 PM, one of your
 * favorites"; videos start "Video, 0:42: …". Times are the viewer's local time.
 */
export function tileLabel(tile: Tile): string {
  const time = new Date(tile.takenAt).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
  const what = tile.caption.trim() || (tile.type === 'video' ? 'Video' : 'Photo');
  const parts = [`${what}, by ${tile.uploader.nickname}`, time];
  if (tile.favorited) parts.push('one of your favorites');
  if (tile.hidden) parts.push('hidden');
  if (tile.status === 'processing') parts.push('processing');
  if (tile.status === 'failed') parts.push('couldn’t be read');
  const label = parts.join(', ');
  if (tile.type !== 'video') return label;
  const length = tile.durationMs ? `, ${formatDuration(tile.durationMs)}` : '';
  return `Video${length}: ${label}`;
}

export function MediaTileLink({ tile, className }: { tile: Tile; className?: string }) {
  return (
    <Link
      to={`/media/item/${encodeURIComponent(tile.id)}`}
      className={['media-tile', className].filter(Boolean).join(' ')}
      aria-label={tileLabel(tile)}
    >
      {tile.thumb ? <img src={tile.thumb} alt="" loading="lazy" decoding="async" /> : null}
      {tile.type === 'video' && tile.durationMs ? (
        <span className="media-tile-duration" aria-hidden="true">
          {formatDuration(tile.durationMs)}
        </span>
      ) : null}
    </Link>
  );
}
