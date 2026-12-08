// Recently deleted (/media/trash?trip=): the 30-day trash, for admins only, newest deleted first.
// A tile opens the viewer with ?trash=1, which shows the days left, Restore and Erase now.
// "Erase all" erases everything here now instead of after 30 days.

import { useState } from 'react';
import { Navigate, useLocation, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { MEDIA_TRASH_DAYS } from '@dg/shared/client';
import { Trash2 } from 'lucide-react';
import { errorMessage } from '../../api/client';
import { itemsErased, mediaApi, useMediaTimeline, useMediaTrash } from '../../api/media';
import { Sheet } from '../../components/Sheet';
import { Button, FormError, NavBar, Spinner } from '../../components/ui';
import { useMe, useNow, useToast } from '../../session';
import { MediaTileLink, tileLabel } from './Tile';
import { daysLeftLabel, type ViewerList } from './timeline';

export function MediaTrash() {
  const [params] = useSearchParams();
  // Only admins have Recently deleted.
  if (!useMe().isAdmin) {
    const trip = params.get('trip');
    return <Navigate to={`/media${trip ? `?trip=${encodeURIComponent(trip)}` : ''}`} replace />;
  }
  return <AdminTrash />;
}

function AdminTrash() {
  const [params] = useSearchParams();
  const client = useQueryClient();
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const [erasing, setErasing] = useState(false);
  const [eraseError, setEraseError] = useState<string | null>(null);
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
        Open one to restore it or erase it now.
      </p>
      {items?.length && tripId ? (
        <Button
          variant="danger"
          small
          icon={<Trash2 size={16} aria-hidden="true" />}
          onClick={() => {
            setEraseError(null);
            setConfirm(true);
          }}
        >
          Erase all
        </Button>
      ) : null}
      {body}
      <Sheet open={confirm} onClose={() => setConfirm(false)} title="Erase everything here?">
        <div className="stack">
          <p className="callout">
            {items?.length === 1
              ? 'The photo or video'
              : `All ${items?.length ?? 0} photos and videos`}{' '}
            in Recently deleted {items?.length === 1 ? 'is' : 'are'} erased for good now, with their
            comments and copies, instead of after {MEDIA_TRASH_DAYS} days. This can’t be undone.
          </p>
          <FormError message={eraseError} />
          <Button
            variant="danger"
            busy={erasing}
            onClick={async () => {
              if (!tripId) return;
              setErasing(true);
              setEraseError(null);
              try {
                const { erased } = await mediaApi.eraseTrash(tripId);
                itemsErased(client, erased);
                setConfirm(false);
                toast(
                  erased.length === 1 ? 'Erased 1 for good' : `Erased ${erased.length} for good`,
                );
              } catch (err) {
                setEraseError(errorMessage(err));
              } finally {
                setErasing(false);
              }
            }}
          >
            Erase all for good
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
