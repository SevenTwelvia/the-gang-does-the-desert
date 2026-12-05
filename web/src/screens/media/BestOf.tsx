// Best of (/media/best?trip=; Media-BestOf mockup): a trip's most-favorited photos and videos (up
// to 24, each with at least 2 favorites), most favorites first, with filters, select mode and
// downloads.

import { useMemo, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { BEST_OF_MAX, BEST_OF_MIN_FAVORITES, type PersonLite } from '@dg/shared/client';
import { SlidersHorizontal, Sparkles, Star } from 'lucide-react';
import { errorMessage } from '../../api/client';
import { useBestOf, useMediaTimeline } from '../../api/media';
import { Button, NavBar, Spinner, cx } from '../../components/ui';
import { useMe } from '../../session';
import { useWide } from '../chat/ui';
import { SelectBar, WholeTripDownload } from './Downloads';
import { HashtagChip, TaggedChoices, UploaderChoices } from './Filters';
import { MediaTileButton, MediaTileLink, tileLabel } from './Tile';
import {
  bestOfTitle,
  filterFromParams,
  filterToParams,
  matchesFilter,
  peopleIn,
  type MediaFilter,
  type ViewerList,
} from './timeline';

export function MediaBestOf() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const me = useMe();
  const wide = useWide();
  const tripParam = params.get('trip') || undefined;
  const timeline = useMediaTimeline(tripParam);
  const tl = timeline.data;
  const tripId = tripParam ?? tl?.trip.id;
  const best = useBestOf(tripId);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [filterOpen, setFilterOpen] = useState(false);
  // The filters live in the URL, so the viewer's Close comes back to them.
  const filter = useMemo(() => ({ ...filterFromParams(params), q: '' }), [params]);
  const setFilter = (change: (f: MediaFilter) => MediaFilter) =>
    setParams((p) => filterToParams(change(filterFromParams(p)), p), { replace: true });

  const items = useMemo(() => best.data ?? [], [best.data]);
  const people: PersonLite[] = useMemo(() => {
    const all = new Map<string, PersonLite>();
    for (const p of [...(tl?.taggable ?? []), ...(tl?.uploaders ?? []), ...(tl?.tagged ?? [])])
      all.set(p.id, p);
    for (const t of items) all.set(t.uploader.id, t.uploader);
    return [...all.values()].sort((a, b) => a.nickname.localeCompare(b.nickname));
  }, [tl, items]);
  const names = useMemo(() => new Map(people.map((p) => [p.id, p.nickname])), [people]);
  const uploaders = useMemo(() => peopleIn(items, people, 'by'), [items, people]);
  const tagged = useMemo(() => peopleIn(items, people, 'who'), [items, people]);
  const hashtags = useMemo(() => {
    const tags = new Set(items.flatMap((t) => t.hashtags));
    return (tl?.hashtags ?? []).filter((h) => tags.has(h.tag));
  }, [items, tl]);
  const shown = items.filter((t) => matchesFilter(t, filter, names, me.id));
  const shownIds = shown.map((t) => t.id);
  const pickedIds = shownIds.filter((id) => picked.has(id));
  const active = (filter.by ? 1 : 0) + (filter.who ? 1 : 0) + (filter.tag ? 1 : 0);
  const back = `/media${tripId ? `?trip=${encodeURIComponent(tripId)}` : ''}`;
  const list: ViewerList = {
    ids: shownIds,
    kind: 'best',
    from: location.pathname + location.search,
  };
  const stop = () => {
    setSelecting(false);
    setPicked(new Set());
  };

  const title = tl ? bestOfTitle(tl.trip) : 'Best of';
  const countLabel = selecting
    ? `${pickedIds.length} selected`
    : active
      ? `${shown.length} of ${items.length} photos & videos`
      : items.length === 1
        ? '1 photo or video'
        : `${items.length} photos & videos`;

  let body;
  if (best.isError || timeline.isError) {
    body = (
      <div className="card empty">
        <p className="lede">{errorMessage(best.error ?? timeline.error)}</p>
        <Button
          variant="secondary"
          small
          onClick={() => {
            if (best.isError) void best.refetch();
            if (timeline.isError) void timeline.refetch();
          }}
        >
          Try again
        </Button>
      </div>
    );
  } else if (!best.data) {
    body = <Spinner />;
  } else if (!items.length) {
    body = (
      <div className="card empty media-empty">
        <span className="empty-icon">
          <Star size={30} aria-hidden="true" />
        </span>
        <h2 className="section-title">No favorites yet</h2>
        <p className="lede">
          Star the good ones. Anything with {BEST_OF_MIN_FAVORITES} or more favorites shows up here,
          best first.
        </p>
      </div>
    );
  } else {
    body = (
      <section className="media-album" aria-label="Album">
        <div className="media-album-head">
          <span className="media-album-count" aria-live="polite">
            {countLabel}
          </span>
          {selecting ? (
            <button
              type="button"
              className="media-selectbar-link"
              onClick={() =>
                setPicked(
                  pickedIds.length === shownIds.length && shownIds.length
                    ? new Set()
                    : new Set(shownIds),
                )
              }
            >
              {pickedIds.length === shownIds.length && shownIds.length
                ? 'Deselect all'
                : 'Select all'}
            </button>
          ) : null}
          <button
            type="button"
            className="media-chip-hit"
            aria-expanded={filterOpen}
            onClick={() => setFilterOpen((o) => !o)}
          >
            <span className={cx('media-chip', 'is-big', filterOpen && 'is-on')}>
              <SlidersHorizontal size={16} aria-hidden="true" />
              <span className="media-chip-text">{active ? `Filter · ${active}` : 'Filter'}</span>
            </span>
          </button>
        </div>
        {filterOpen ? (
          <div className="media-filter-panel" role="region" aria-label="Filters">
            <div className="media-filter-group">
              <span id="bo-by" className="media-pop-title">
                Uploaded by
              </span>
              <UploaderChoices
                labelId="bo-by"
                people={uploaders}
                value={filter.by}
                onPick={(by) => setFilter((f) => ({ ...f, by }))}
              />
            </div>
            <div className="media-filter-group">
              <span id="bo-who" className="media-pop-title">
                People in it
              </span>
              <TaggedChoices
                labelId="bo-who"
                people={tagged}
                value={filter.who}
                onPick={(who) => setFilter((f) => ({ ...f, who }))}
              />
            </div>
            {hashtags.length ? (
              <div className="media-filter-group">
                <span id="bo-tag" className="media-pop-title">
                  Hashtags
                </span>
                <div className="media-choices" role="group" aria-labelledby="bo-tag">
                  {hashtags.map((h) => (
                    <HashtagChip
                      key={h.tag}
                      tag={h.tag}
                      on={filter.tag === h.tag}
                      onClick={() =>
                        setFilter((f) => ({ ...f, tag: f.tag === h.tag ? null : h.tag }))
                      }
                    />
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
        {shown.length ? (
          <div className="mgrid">
            {shown.map((t) =>
              selecting ? (
                <MediaTileButton
                  key={t.id}
                  tile={t}
                  showFavorites
                  selected={picked.has(t.id)}
                  label={`${tileLabel(t, { favoritesCount: true })}, ${picked.has(t.id) ? 'selected' : 'not selected'}`}
                  onClick={() =>
                    setPicked((s) => {
                      const next = new Set(s);
                      if (next.has(t.id)) next.delete(t.id);
                      else next.add(t.id);
                      return next;
                    })
                  }
                />
              ) : (
                <MediaTileLink key={t.id} tile={t} showFavorites state={list} />
              ),
            )}
          </div>
        ) : (
          <p className="muted">No favorites match these filters. Try fewer.</p>
        )}
      </section>
    );
  }

  return (
    <div className={cx('page', 'media-best', selecting && 'is-selecting')}>
      <NavBar
        back={{ to: back, label: 'Media' }}
        title="Best of"
        action={
          items.length ? (
            <button
              type="button"
              className="media-select is-plain"
              onClick={() => (selecting ? stop() : setSelecting(true))}
            >
              {selecting ? 'Cancel' : 'Select'}
            </button>
          ) : null
        }
      />
      <section className="media-best-head">
        <h2 className="large-title">{title}</h2>
        <div className="media-best-meta">
          <span className="media-auto">
            <Sparkles size={14} aria-hidden="true" />
            Automatic
          </span>
          <span className="muted">
            Most-favorited photos &amp; videos{wide ? ` · top ${BEST_OF_MAX}` : ''}
          </span>
        </div>
      </section>
      {body}
      {tl && tl.items.length && tl.totals.originalBytes > 0 && !selecting ? (
        <WholeTripDownload tripId={tl.trip.id} bytes={tl.totals.originalBytes} />
      ) : null}
      {selecting && tripId ? (
        <SelectBar
          tripId={tripId}
          ids={pickedIds}
          wide={wide}
          onClear={() => setPicked(new Set())}
          onCancel={stop}
        />
      ) : null}
    </div>
  );
}
