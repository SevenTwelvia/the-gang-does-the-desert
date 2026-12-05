// Recently deleted (/media/trash?trip=): the 30-day trash, the uploader's own items (admins: all),
// newest deleted first. A tile opens the viewer with ?trash=1, which shows the days left and
// Restore.

import { useLocation, useSearchParams } from 'react-router';
import { MEDIA_TRASH_DAYS } from '@dg/shared/client';
import { Trash2 } from 'lucide-react';
import { errorMessage } from '../../api/client';
import { useMediaTimeline, useMediaTrash } from '../../api/media';
import { Button, NavBar, Spinner } from '../../components/ui';
import { useNow } from '../../session';
import { MediaTileLink, tileLabel } from './Tile';
import { daysLeftLabel, type ViewerList } from './timeline';

export function MediaTrash() {
  const [params] = useSearchParams();
  const location = useLocation();
  const now = useNow(60_000);
  const tripParam = params.get('trip') || undefined;
  const timeline = useMediaTimeline(tripParam, { enabled: !tripParam });
  const tripId = tripParam ?? timeline.data?.trip.id;
  const trash = useMediaTrash(tripId);
  const items = trash.data;
  const back = `/media${tripId ? `?trip=${encodeURIComponent(tripId)}` : ''}`;
  const list: ViewerList | null = items
    ? { ids: items.map((t) => t.id), kind: 'trash', from: location.pathname + location.search }
    : null;

  let body;
  if (trash.isError || timeline.isError) {
    body = (
      <div className="card empty">
        <p className="lede">{errorMessage(trash.error ?? timeline.error)}</p>
        <Button variant="secondary" small onClick={() => void trash.refetch()}>
          Try again
        </Button>
      </div>
    );
  } else if (!items) {
    body = <Spinner />;
  } else if (!items.length) {
    body = (
      <div className="card empty media-empty">
        <span className="empty-icon">
          <Trash2 size={30} aria-hidden="true" />
        </span>
        <h2 className="section-title">Nothing in here</h2>
        <p className="lede">Clean as a fresh-swept tent.</p>
      </div>
    );
  } else {
    body = (
      <div className="mgrid">
        {items.map((t) => {
          const left = t.deletedAt ? daysLeftLabel(t.deletedAt, now) : null;
          return (
            <MediaTileLink
              key={t.id}
              tile={t}
              to={`/media/item/${encodeURIComponent(t.id)}?trash=1`}
              state={list}
              corner={left ?? undefined}
              label={`${tileLabel(t)}, deleted${left ? `, ${left.toLowerCase()}` : ''}`}
            />
          );
        })}
      </div>
    );
  }

  return (
    <div className="page media-trash">
      <NavBar back={{ to: back, label: 'Media' }} title="Recently deleted" />
      <p className="callout muted">
        Deleted photos and videos wait here {MEDIA_TRASH_DAYS} days, then they’re erased for good.
        Open one to restore it.
      </p>
      {body}
    </div>
  );
}
