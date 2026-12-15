// Media (Media and Desktop-Media mockups): one trip's photos and videos by camp day, with the trip
// picker, filters, the Best of strip, select mode and zips, and the upload status. Wide screens
// get the desktop layout: a six-column grid and a side panel showing the picked item. Desktop
// drag and drop works anywhere on the screen (MediaDropZone). `?trip=<id>` picks the trip (the
// daily digest's link); the filters live in the URL too, so the viewer's Close comes back to them.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { mediaDays, type MediaBadge, type MediaTile, type MediaTimeline } from '@dg/shared/client';
import {
  ChevronRight,
  CloudUpload,
  Expand,
  ImagePlus,
  Images,
  Search,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { errorMessage, isApiError } from '../../api/client';
import {
  itemChanged,
  mediaApi,
  mediaKeys,
  useMediaBadge,
  useMediaItem,
  useMediaTimeline,
} from '../../api/media';
import { serverNow } from '../../api/queries';
import { Button, ButtonLink, Spinner, cx } from '../../components/ui';
import { useMediaQueue } from '../../lib/mediaQueue';
import { useMe, useToast } from '../../session';
import { useWide } from '../chat/ui';
import { MediaDropZone } from './DropZone';
import { SelectBar, WholeTripDownload } from './Downloads';
import { FilterChips, TripPicker, type FilterData } from './Filters';
import { MediaAlerts } from './MediaAlerts';
import { ItemSheets, PanelDetails, PanelFooter, useItemControls } from './ItemDetails';
import { FailedTile, MediaTileButton, MediaTileLink, tileLabel } from './Tile';
import { MediaStage } from './Viewer';
import {
  NO_FILTER,
  bestOfTitle,
  dayCountLabel,
  dayShortName,
  filterFromParams,
  filterToParams,
  isFiltered,
  matchesFilter,
  neighbours,
  positionLabel,
  type MediaFilter,
  type ViewerList,
} from './timeline';

/**
 * Opening Media clears the badge; while Media stays open, what arrives shows on screen, so a badge
 * that comes back (a live refetch) is cleared again. One request at a time.
 */
export function useMarkSeen() {
  const client = useQueryClient();
  const count = useMediaBadge().data?.count ?? 0;
  const opened = useRef(false);
  const sending = useRef(false);
  useEffect(() => {
    if (opened.current && count === 0) return;
    opened.current = true;
    if (sending.current) return;
    sending.current = true;
    client.setQueryData<MediaBadge>(mediaKeys.badge, { count: 0 });
    void mediaApi
      .seen()
      .then((b) => client.setQueryData(mediaKeys.badge, b))
      .catch(() => undefined)
      .finally(() => {
        sending.current = false;
      });
  }, [client, count]);
}

/** The Best of card: four favorites, "Best of 2028", "Most favorites · updates automatically". */
function BestOfCard({ tl, wide }: { tl: MediaTimeline; wide: boolean }) {
  const preview = tl.bestOf.preview.slice(0, 4);
  return (
    <Link
      className="media-best-card"
      to={`/media/best?trip=${encodeURIComponent(tl.trip.id)}`}
      aria-label={`${bestOfTitle(tl.trip)}: ${tl.bestOf.count} most-favorited. See all`}
    >
      <span className="media-best-mosaic" aria-hidden="true">
        {[0, 1, 2, 3].map((i) =>
          preview[i]?.thumb ? (
            <img key={i} src={preview[i].thumb} alt="" draggable={false} />
          ) : (
            <span key={i} />
          ),
        )}
      </span>
      <span className="media-best-text">
        <span className="media-best-title">
          <Star size={15} aria-hidden="true" fill="currentColor" className="accent" />
          {bestOfTitle(tl.trip)}
        </span>
        <span className="media-best-sub">
          {wide
            ? `Top 24 by favorites · ${tl.bestOf.count} so far · updates automatically`
            : 'Most favorites · updates automatically'}
        </span>
      </span>
      <ChevronRight size={18} aria-hidden="true" className="media-best-end" />
    </Link>
  );
}

/** The uploader's failed file: "Couldn't read this file" with Delete. */
function FailedCell({ tile }: { tile: MediaTile }) {
  const client = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <FailedTile
      tile={tile}
      action={
        <button
          type="button"
          className="media-small-btn is-danger"
          disabled={busy}
          aria-label={`Delete ${tile.caption || 'this file'}`}
          onClick={async () => {
            setBusy(true);
            try {
              itemChanged(client, await mediaApi.remove(tile.id));
              toast('Moved to Recently deleted');
            } catch (err) {
              toast(errorMessage(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          Delete
        </button>
      }
    />
  );
}

/** The desktop side panel: the picked item, stepping through what the filters show. */
function SidePanel({
  id,
  list,
  tl,
  onStep,
}: {
  id: string;
  list: ViewerList;
  tl: MediaTimeline;
  onStep: (id: string) => void;
}) {
  const query = useMediaItem(id);
  const item = query.data;
  const tiles = useMemo(() => new Map(tl.items.map((t) => [t.id, t])), [tl.items]);
  const nav = neighbours(list.ids, id);
  const pos = positionLabel(list, id, tiles, (day) => dayShortName(day, tl.trip));
  const controls = useItemControls(item, {
    onGone: () => {
      const to = nav.next ?? nav.prev;
      if (to) onStep(to);
    },
  });
  return (
    <aside className="media-panel" aria-label="Selected photo or video">
      <div className="media-panel-head">
        <span className="media-panel-pos" aria-live="polite">
          {pos ?? ''}
        </span>
        <Link
          className="media-panel-icon"
          to={`/media/item/${encodeURIComponent(id)}`}
          state={list}
          aria-label="Open full screen"
        >
          <Expand size={18} aria-hidden="true" />
        </Link>
        <button
          type="button"
          className="media-panel-icon"
          aria-label="Previous photo or video"
          disabled={!nav.prev}
          onClick={() => nav.prev && onStep(nav.prev)}
        >
          <ChevronRight size={20} aria-hidden="true" className="flip" />
        </button>
        <button
          type="button"
          className="media-panel-icon"
          aria-label="Next photo or video"
          disabled={!nav.next}
          onClick={() => nav.next && onStep(nav.next)}
        >
          <ChevronRight size={20} aria-hidden="true" />
        </button>
      </div>
      {item ? (
        <>
          <div className="media-panel-body">
            <PanelDetails
              key={item.id}
              item={item}
              controls={controls}
              media={<MediaStage item={item} className="is-panel" />}
            />
          </div>
          <PanelFooter key={item.id} item={item} />
          <ItemSheets
            item={item}
            controls={controls}
            taggable={tl.taggable}
            tripHashtags={tl.hashtags}
          />
        </>
      ) : query.isError ? (
        <p className="media-panel-empty">{errorMessage(query.error)}</p>
      ) : (
        <Spinner />
      )}
    </aside>
  );
}

/** No trip to show: none yet, or the one in the link (`?trip=`) is gone or not the viewer's. */
function NoTrip({ asked }: { asked: boolean }) {
  return (
    <div className="page page-top">
      <h1 className="large-title">Media</h1>
      <div className="card empty">
        <span className="empty-icon">
          <Images size={30} aria-hidden="true" />
        </span>
        {asked ? (
          <>
            <h2 className="section-title">We couldn’t find that trip</h2>
            <p className="lede">It may have been deleted, or it’s one you can’t see.</p>
            <ButtonLink to="/media" variant="secondary" small>
              Show the current trip
            </ButtonLink>
          </>
        ) : (
          <>
            <h2 className="section-title">No trips yet</h2>
            <p className="lede">
              Photos and videos live with a trip. Once there’s one, they’ll go here.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

export function MediaScreen() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const me = useMe();
  const wide = useWide();
  const client = useQueryClient();
  const queue = useMediaQueue();
  const tripParam = params.get('trip') || undefined;
  const filter = useMemo(() => filterFromParams(params), [params]);
  const query = useMediaTimeline(tripParam);
  const tl = query.data;
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [cur, setCur] = useState<string | null>(null);
  useMarkSeen();

  // The viewer looks for the trip's timeline under its own id, so it finds this one.
  useEffect(() => {
    if (tl && !tripParam) client.setQueryData(mediaKeys.timeline(tl.trip.id), tl);
  }, [tl, tripParam, client]);

  // A new trip starts afresh.
  const tripId = tl?.trip.id;
  const [shownTrip, setShownTrip] = useState(tripId);
  if (shownTrip !== tripId) {
    setShownTrip(tripId);
    setSelecting(false);
    setPicked(new Set());
    setCur(null);
  }

  const setFilter = (f: Partial<MediaFilter>) =>
    setParams((p) => filterToParams({ ...filterFromParams(p), ...f }, p), { replace: true });
  const clearFilters = () => setFilter({ ...NO_FILTER });

  const filterData: FilterData | null = useMemo(() => {
    if (!tl) return null;
    const names = new Map<string, string>();
    for (const p of [...tl.taggable, ...tl.uploaders, ...tl.tagged]) names.set(p.id, p.nickname);
    return { uploaders: tl.uploaders, tagged: tl.tagged, hashtags: tl.hashtags, names };
  }, [tl]);

  const filtered = isFiltered(filter);
  const shown = useMemo(
    () =>
      tl && filterData
        ? tl.items.filter((t) => matchesFilter(t, filter, filterData.names, me.id))
        : [],
    [tl, filterData, filter, me.id],
  );
  const days = useMemo(() => (tl ? mediaDays(tl.items, tl.trip, serverNow()) : []), [tl]);
  const shownIds = useMemo(() => shown.map((t) => t.id), [shown]);
  const shownSet = useMemo(() => new Set(shownIds), [shownIds]);
  const from = location.pathname + location.search;
  // The viewer steps through what's shown, minus failed files (they have nothing to show).
  const viewable = useMemo(
    () => shown.filter((t) => t.status !== 'failed').map((t) => t.id),
    [shown],
  );
  const list: ViewerList = useMemo(
    () => ({ ids: viewable, kind: 'timeline', from }),
    [viewable, from],
  );

  // Desktop's side panel shows the picked item, else the first one shown.
  const panelId = cur && viewable.includes(cur) ? cur : (viewable[0] ?? null);

  if (query.isError && isApiError(query.error, 'not_found')) return <NoTrip asked={!!tripParam} />;
  if (!tl || !filterData) {
    return query.isError ? (
      <div className="page page-top">
        <h1 className="large-title">Media</h1>
        <div className="card empty">
          <p className="lede">{errorMessage(query.error)}</p>
          <Button variant="secondary" small onClick={() => void query.refetch()}>
            Try again
          </Button>
        </div>
      </div>
    ) : (
      <div className="page page-top">
        <Spinner />
      </div>
    );
  }

  const trip = { id: tl.trip.id, name: tl.trip.name, startDate: tl.trip.startDate };
  const pickTrip = (id: string) => setParams(new URLSearchParams({ trip: id }));
  const uploadTo = `/media/upload?trip=${encodeURIComponent(tl.trip.id)}`;
  const togglePick = (id: string) =>
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  // Only ready items have an original to download.
  const pickable = shown.filter((t) => t.status === 'ready').map((t) => t.id);
  const pickedIds = pickable.filter((id) => picked.has(id));
  const stopSelecting = () => {
    setSelecting(false);
    setPicked(new Set());
  };

  const waiting = queue.waiting ? (
    <>
      <Link
        className="media-chip-hit"
        to={uploadTo}
        aria-label={`${queue.waiting} waiting to upload. Keeps going while the app is open`}
      >
        <span className="media-chip">
          <CloudUpload size={16} aria-hidden="true" className="accent" />
          <span className="media-chip-text">{queue.waiting} waiting</span>
          <ChevronRight size={14} aria-hidden="true" />
        </span>
      </Link>
      <span className="media-filters-sep" aria-hidden="true" />
    </>
  ) : null;

  const tileFor = (t: MediaTile) => {
    if (t.status === 'failed') return <FailedCell key={t.id} tile={t} />;
    if (selecting && t.status === 'ready') {
      const on = picked.has(t.id);
      return (
        <MediaTileButton
          key={t.id}
          tile={t}
          selected={on}
          showComments={wide}
          label={`${tileLabel(t, { comments: wide })}, ${on ? 'selected' : 'not selected'}`}
          onClick={() => togglePick(t.id)}
        />
      );
    }
    if (wide) {
      const isCur = t.id === panelId;
      return (
        <MediaTileButton
          key={t.id}
          tile={t}
          current={isCur}
          showComments
          label={`${tileLabel(t, { comments: true })}${isCur ? ', open in the side panel' : ''}`}
          onClick={() => setCur(t.id)}
        />
      );
    }
    return <MediaTileLink key={t.id} tile={t} state={list} />;
  };

  const empty = !tl.items.length ? (
    <div className="card empty media-empty">
      <span className="empty-icon">
        <ImagePlus size={30} aria-hidden="true" />
      </span>
      <h2 className="section-title">No photos or videos yet</h2>
      <p className="lede">
        {tl.canUpload
          ? 'Be the first. The desert won’t photograph itself.'
          : 'Nothing here yet. The desert is camera-shy.'}
      </p>
      {tl.canUpload ? (
        <ButtonLink to={uploadTo} small icon={<Upload size={18} aria-hidden="true" />}>
          Upload photos and videos
        </ButtonLink>
      ) : null}
    </div>
  ) : !shown.length ? (
    <div className="card empty media-empty">
      <h2 className="section-title">No photos or videos match</h2>
      <p className="lede">Try fewer filters. Or blame the wind.</p>
      <Button variant="secondary" small onClick={clearFilters}>
        Clear filters
      </Button>
    </div>
  ) : null;

  const timeline = (
    <>
      {tl.bestOf.count > 0 && !selecting ? <BestOfCard tl={tl} wide={wide} /> : null}
      {days.map((d) => {
        const inDay = d.items.filter((t) => shownSet.has(t.id));
        if (!inDay.length) return null;
        const hid = `media-day-${d.date}`;
        return (
          <section key={d.date} className="media-day" aria-labelledby={hid}>
            <div className="media-day-head">
              <h2 id={hid} className="media-day-title">
                {d.label}
              </h2>
              <span className="media-day-count">
                {wide ? '· ' : ''}
                {dayCountLabel(inDay.length, d.items.length, d.countLabel, filtered)}
              </span>
            </div>
            <div className="mgrid">{inDay.map(tileFor)}</div>
          </section>
        );
      })}
      {empty}
      {tl.items.length ? (
        <p className="media-sorted">Sorted by time taken · location is removed on upload</p>
      ) : null}
      {tl.items.length && tl.totals.originalBytes > 0 && !selecting ? (
        <WholeTripDownload tripId={tl.trip.id} bytes={tl.totals.originalBytes} />
      ) : null}
      {tl.trashCount > 0 && !selecting ? (
        <Link
          className="media-trash-link"
          to={`/media/trash?trip=${encodeURIComponent(tl.trip.id)}`}
        >
          <Trash2 size={18} aria-hidden="true" />
          <span className="media-trash-text">Recently deleted</span>
          <span className="media-trash-count">{tl.trashCount}</span>
          <ChevronRight size={18} aria-hidden="true" />
        </Link>
      ) : null}
    </>
  );

  const selectButton = tl.items.length ? (
    <button
      type="button"
      className={cx('media-select', selecting && 'is-on')}
      onClick={() => (selecting ? stopSelecting() : setSelecting(true))}
    >
      {selecting ? 'Cancel' : 'Select'}
    </button>
  ) : null;

  const selectBar = selecting ? (
    <SelectBar
      tripId={tl.trip.id}
      ids={pickedIds}
      wide={wide}
      onClear={() => setPicked(new Set())}
      onCancel={stopSelecting}
      allSelected={pickable.length > 0 && pickedIds.length === pickable.length}
      onSelectAll={() =>
        setPicked(pickedIds.length === pickable.length ? new Set() : new Set(pickable))
      }
    />
  ) : null;

  if (wide) {
    return (
      <MediaDropZone trip={tl.canUpload ? trip : null} className="media-screen is-wide">
        <div className="media-main">
          <div className="media-top">
            <header className="media-head">
              <h1 className="media-title">Media</h1>
              <TripPicker trips={tl.trips} current={tl.trip} onPick={pickTrip} withYear />
              <div className="media-search">
                <Search size={18} aria-hidden="true" />
                <input
                  type="text"
                  value={filter.q}
                  onChange={(e) => setFilter({ q: e.target.value })}
                  placeholder="Search media"
                  aria-label="Search media by caption, person or hashtag"
                  autoComplete="off"
                />
                {filter.q ? (
                  <button
                    type="button"
                    className="media-search-clear"
                    aria-label="Clear search"
                    onClick={() => setFilter({ q: '' })}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
              {selectButton}
              {tl.canUpload ? (
                <Link className="media-upload-btn" to={uploadTo}>
                  <Upload size={18} aria-hidden="true" />
                  Upload
                </Link>
              ) : null}
            </header>
            <FilterChips
              filter={filter}
              onChange={setFilter}
              data={filterData}
              wide
              lead={waiting}
              filtered={filtered}
            />
          </div>
          <div className="media-scroll">
            {selecting ? null : <MediaAlerts />}
            {timeline}
          </div>
          <div className="media-bottom">
            {selectBar ??
              (tl.canUpload ? (
                <p className="media-drop-hint">
                  <CloudUpload size={18} aria-hidden="true" className="accent" />
                  <span>
                    Drag photos and videos here to upload · full quality · location removed
                  </span>
                </p>
              ) : null)}
          </div>
        </div>
        {panelId && !selecting ? (
          <SidePanel id={panelId} list={list} tl={tl} onStep={setCur} />
        ) : (
          <aside className="media-panel" aria-label="Selected photo or video">
            <p className="media-panel-empty">
              {selecting
                ? 'Pick photos and videos to download.'
                : 'Pick a photo or video to see it here.'}
            </p>
          </aside>
        )}
      </MediaDropZone>
    );
  }

  return (
    <MediaDropZone trip={tl.canUpload ? trip : null} className="media-screen">
      <header className="media-head">
        <h1 className="media-title">Media</h1>
        <TripPicker trips={tl.trips} current={tl.trip} onPick={pickTrip} />
        <span className="media-head-end">
          {selectButton}
          {tl.canUpload ? (
            <Link className="media-upload-btn" to={uploadTo} aria-label="Upload photos and videos">
              <Upload size={16} aria-hidden="true" />
              Upload
            </Link>
          ) : null}
        </span>
      </header>
      <FilterChips
        filter={filter}
        onChange={setFilter}
        data={filterData}
        wide={false}
        lead={waiting}
        filtered={filtered}
      />
      <div className={cx('media-body', selecting && 'is-selecting')}>
        {selecting ? null : <MediaAlerts />}
        {timeline}
      </div>
      {selectBar}
    </MediaDropZone>
  );
}
