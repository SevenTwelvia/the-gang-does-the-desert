// Media's trip picker and filters (Media, Desktop-Media and Media-BestOf mockups): who uploaded
// it, who's in it, hashtags, favorites, photos or videos. Phones open the people lists in a
// sheet; wide screens in a little panel under the chip.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, Star, Users, X } from 'lucide-react';
import type { MediaTripChoice, PersonLite } from '@dg/shared/client';
import { Avatar } from '../../components/art';
import { Sheet } from '../../components/Sheet';
import { cx } from '../../components/ui';
import { useMe } from '../../session';
import {
  type MediaFilter,
  type MediaTypeFilter,
  peopleFilterLabel,
  withPickedTag,
} from './timeline';

const rangeFmt = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

/** "Jan 27 – 31, 2028"-ish: the trip's dates, for the picker. */
function tripDates(t: Pick<MediaTripChoice, 'startDate' | 'endDate'>): string {
  const at = (d: string) => {
    const [y, m, day] = d.split('-').map(Number);
    return Date.UTC(y!, m! - 1, day!, 12);
  };
  return rangeFmt.formatRange(at(t.startDate), at(t.endDate));
}

/** A chip with a chevron, used for the trip and the people filter. */
function MenuChip({
  label,
  aria,
  on,
  expanded,
  onClick,
  icon,
}: {
  label: string;
  aria: string;
  on?: boolean;
  expanded?: boolean;
  onClick: () => void;
  icon?: ReactNode;
}) {
  return (
    <button
      type="button"
      className="media-chip-hit"
      aria-label={aria}
      aria-expanded={expanded}
      onClick={onClick}
    >
      <span className={cx('media-chip', on && 'is-on')}>
        {icon}
        <span className="media-chip-text">{label}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </span>
    </button>
  );
}

export function TripPicker({
  trips,
  current,
  onPick,
  withYear,
}: {
  trips: MediaTripChoice[];
  current: { id: string; name: string; startDate: string };
  onPick: (id: string) => void;
  /** "2028 · Golden Hour" (computers); phones show just the name, next to Select and Upload. */
  withYear?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const full = `${current.startDate.slice(0, 4)} · ${current.name}`;
  return (
    <>
      <MenuChip
        label={withYear ? full : current.name}
        aria={`Switch trip. Showing ${full}`}
        onClick={() => setOpen(true)}
      />
      <Sheet open={open} onClose={() => setOpen(false)} title="Switch trip">
        <ul className="list" role="radiogroup" aria-label="Trips">
          {trips.map((t) => {
            const on = t.id === current.id;
            return (
              <li key={t.id}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={on}
                  className="row"
                  onClick={() => {
                    setOpen(false);
                    if (!on) onPick(t.id);
                  }}
                >
                  <span className="row-main">
                    <span className="row-title">{t.name}</span>
                    <span className="row-sub">
                      {tripDates(t)} ·{' '}
                      {t.count === 1 ? '1 photo or video' : `${t.count} photos & videos`}
                    </span>
                  </span>
                  <span className="row-end">
                    {on ? <Check size={20} aria-hidden="true" className="accent" /> : null}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </Sheet>
    </>
  );
}

/** A person chip in a filter list (radio or toggle). */
function PersonChoice({
  person,
  label,
  on,
  role,
  onClick,
}: {
  person: PersonLite | null;
  label: string;
  on: boolean;
  role: 'radio' | 'toggle';
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="media-chip-hit"
      role={role === 'radio' ? 'radio' : undefined}
      aria-checked={role === 'radio' ? on : undefined}
      aria-pressed={role === 'toggle' ? on : undefined}
      onClick={onClick}
    >
      <span className={cx('media-chip', 'media-chip-person', on && 'is-on')}>
        {person ? (
          <Avatar person={person} size={24} />
        ) : (
          <span className="media-chip-all" aria-hidden="true">
            <Users size={14} />
          </span>
        )}
        <span className="media-chip-text">{label}</span>
      </span>
    </button>
  );
}

/** "Uploaded by": Everyone, or one person. */
export function UploaderChoices({
  people,
  value,
  onPick,
  labelId,
}: {
  people: PersonLite[];
  value: string | null;
  onPick: (id: string | null) => void;
  labelId: string;
}) {
  const me = useMe();
  return (
    <div className="media-choices" role="radiogroup" aria-labelledby={labelId}>
      <PersonChoice
        person={null}
        label="Everyone"
        on={!value}
        role="radio"
        onClick={() => onPick(null)}
      />
      {people.map((p) => (
        <PersonChoice
          key={p.id}
          person={p}
          label={p.id === me.id ? 'You' : p.nickname}
          on={value === p.id}
          role="radio"
          onClick={() => onPick(p.id)}
        />
      ))}
    </div>
  );
}

/** "People in it": one person at a time (tap again to clear). */
export function TaggedChoices({
  people,
  value,
  onPick,
  labelId,
}: {
  people: PersonLite[];
  value: string | null;
  onPick: (id: string | null) => void;
  labelId: string;
}) {
  const me = useMe();
  if (!people.length) {
    return (
      <p className="footnote muted" id={`${labelId}-none`}>
        Nobody’s tagged yet.
      </p>
    );
  }
  return (
    <div className="media-choices" role="group" aria-labelledby={labelId}>
      {people.map((p) => (
        <PersonChoice
          key={p.id}
          person={p}
          label={p.id === me.id ? 'You' : p.nickname}
          on={value === p.id}
          role="toggle"
          onClick={() => onPick(value === p.id ? null : p.id)}
        />
      ))}
    </div>
  );
}

/** A hashtag chip that toggles (aria-pressed), or one of a radio group. */
export function HashtagChip({
  tag,
  on,
  onClick,
  radio,
}: {
  tag: string | null;
  on: boolean;
  onClick: () => void;
  radio?: boolean;
}) {
  return (
    <button
      type="button"
      className="media-chip-hit"
      role={radio ? 'radio' : undefined}
      aria-checked={radio ? on : undefined}
      aria-pressed={radio ? undefined : on}
      onClick={onClick}
    >
      <span className={cx('media-chip', on && (radio ? 'is-on' : 'is-solid'))}>
        <span className="media-chip-text">{tag ? `#${tag}` : 'Any hashtag'}</span>
        {on && !radio ? <X size={12} strokeWidth={2.6} aria-hidden="true" /> : null}
      </span>
    </button>
  );
}

/** All, Photos, Videos: real buttons with their labels. */
export function TypeChoice({
  value,
  onPick,
}: {
  value: MediaTypeFilter;
  onPick: (t: MediaTypeFilter) => void;
}) {
  const options: Array<[MediaTypeFilter, string]> = [
    ['all', 'All'],
    ['photo', 'Photos'],
    ['video', 'Videos'],
  ];
  return (
    <div className="media-types" role="radiogroup" aria-label="Photos or videos">
      {options.map(([k, label]) => (
        <button
          key={k}
          type="button"
          role="radio"
          aria-checked={value === k}
          className="media-type"
          onClick={() => onPick(k)}
        >
          <span className={cx('media-type-pill', value === k && 'is-on')}>{label}</span>
        </button>
      ))}
    </div>
  );
}

export function FavoritesChip({ on, onClick }: { on: boolean; onClick: () => void }) {
  return (
    <button type="button" className="media-chip-hit" aria-pressed={on} onClick={onClick}>
      <span className={cx('media-chip', on && 'is-on')}>
        <Star size={15} aria-hidden="true" fill={on ? 'currentColor' : 'none'} />
        <span className="media-chip-text">Favorites</span>
      </span>
    </button>
  );
}

/** A little panel under a chip (wide screens); closes on Escape or a click elsewhere. */
function Popover({
  open,
  onClose,
  label,
  className,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const onDown = (e: PointerEvent) => {
      const box = ref.current?.parentElement;
      if (box && !box.contains(e.target as Node)) onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div ref={ref} className={cx('media-popover', className)} role="group" aria-label={label}>
      {children}
    </div>
  );
}

export interface FilterData {
  uploaders: PersonLite[];
  tagged: PersonLite[];
  hashtags: Array<{ tag: string; count: number }>;
  /** Nicknames by id (labels). */
  names: ReadonlyMap<string, string>;
}

/**
 * The filter chips. Phones: one scrolling row (Everyone · People · Favorites · type · hashtags)
 * with sheets for the people lists. Wide screens: People and Hashtags open panels, then
 * Favorites, type and "Clear filters".
 */
export function FilterChips({
  filter,
  onChange,
  data,
  wide,
  lead,
  filtered,
}: {
  filter: MediaFilter;
  onChange: (f: Partial<MediaFilter>) => void;
  data: FilterData;
  wide: boolean;
  /** Before the filters: the "3 waiting" upload chip. */
  lead?: ReactNode;
  filtered: boolean;
}) {
  const me = useMe();
  const [menu, setMenu] = useState<'by' | 'who' | 'people' | 'tags' | null>(null);
  const close = () => setMenu(null);
  const peopleLabel = peopleFilterLabel(filter, data.names, me.id);
  const pick = (f: Partial<MediaFilter>) => {
    onChange(f);
    close();
  };

  if (wide) {
    return (
      <div className="media-filters is-wide" role="group" aria-label="Upload status and filters">
        {lead}
        <div className="media-pop-anchor">
          <MenuChip
            label={peopleLabel}
            aria={`People filter: ${peopleLabel}`}
            on={!!(filter.by || filter.who)}
            expanded={menu === 'people'}
            onClick={() => setMenu(menu === 'people' ? null : 'people')}
          />
          <Popover
            open={menu === 'people'}
            onClose={close}
            label="Filter by person"
            className="is-people"
          >
            <span id="mf-by" className="media-pop-title">
              Uploaded by
            </span>
            <UploaderChoices
              labelId="mf-by"
              people={data.uploaders}
              value={filter.by}
              onPick={(by) => pick({ by })}
            />
            <span id="mf-who" className="media-pop-title">
              People in it
            </span>
            <TaggedChoices
              labelId="mf-who"
              people={data.tagged}
              value={filter.who}
              onPick={(who) => pick({ who })}
            />
          </Popover>
        </div>
        {data.hashtags.length ? (
          <div className="media-pop-anchor">
            <MenuChip
              label={filter.tag ? `#${filter.tag}` : 'Hashtags'}
              aria={`Hashtag filter: ${filter.tag ? `#${filter.tag}` : 'Hashtags, any'}`}
              on={!!filter.tag}
              expanded={menu === 'tags'}
              onClick={() => setMenu(menu === 'tags' ? null : 'tags')}
            />
            <Popover
              open={menu === 'tags'}
              onClose={close}
              label="Filter by hashtag"
              className="is-tags"
            >
              <div className="media-choices" role="radiogroup" aria-label="Hashtag">
                <HashtagChip
                  tag={null}
                  on={!filter.tag}
                  radio
                  onClick={() => pick({ tag: null })}
                />
                {data.hashtags.map((h) => (
                  <HashtagChip
                    key={h.tag}
                    tag={h.tag}
                    on={filter.tag === h.tag}
                    radio
                    onClick={() => pick({ tag: h.tag })}
                  />
                ))}
              </div>
            </Popover>
          </div>
        ) : null}
        <FavoritesChip on={filter.favOnly} onClick={() => onChange({ favOnly: !filter.favOnly })} />
        <TypeChoice value={filter.type} onPick={(type) => onChange({ type })} />
        {filtered ? (
          <button
            type="button"
            className="media-clear"
            onClick={() =>
              onChange({ by: null, who: null, tag: null, favOnly: false, type: 'all', q: '' })
            }
          >
            Clear filters
          </button>
        ) : null}
      </div>
    );
  }

  const byLabel = filter.by
    ? filter.by === me.id
      ? 'By you'
      : `By ${data.names.get(filter.by) ?? 'someone'}`
    : 'Everyone';
  const whoLabel = filter.who
    ? filter.who === me.id
      ? 'With you'
      : `With ${data.names.get(filter.who) ?? 'someone'}`
    : 'People';
  return (
    <div className="media-filters" role="group" aria-label="Upload status and filters">
      {lead}
      <MenuChip
        label={byLabel}
        aria={`Uploaded by: ${filter.by ? byLabel.replace(/^By /, '') : 'everyone'}`}
        on={!!filter.by}
        onClick={() => setMenu('by')}
      />
      <MenuChip
        label={whoLabel}
        aria={`People tagged: ${filter.who ? whoLabel.replace(/^With /, '') : 'anyone'}`}
        on={!!filter.who}
        onClick={() => setMenu('who')}
      />
      {/* The mockup's order: people, then the trip's hashtags; favorites and type after them. */}
      {withPickedTag(data.hashtags, filter.tag).map((h) => (
        <HashtagChip
          key={h.tag}
          tag={h.tag}
          on={filter.tag === h.tag}
          onClick={() => onChange({ tag: filter.tag === h.tag ? null : h.tag })}
        />
      ))}
      <FavoritesChip on={filter.favOnly} onClick={() => onChange({ favOnly: !filter.favOnly })} />
      <TypeChoice value={filter.type} onPick={(type) => onChange({ type })} />
      <Sheet open={menu === 'by'} onClose={close} title="Uploaded by" closeLabel="Done">
        <span id="mfs-by" className="visually-hidden">
          Uploaded by
        </span>
        <UploaderChoices
          labelId="mfs-by"
          people={data.uploaders}
          value={filter.by}
          onPick={(by) => pick({ by })}
        />
      </Sheet>
      <Sheet open={menu === 'who'} onClose={close} title="People in it" closeLabel="Done">
        <span id="mfs-who" className="visually-hidden">
          People in it
        </span>
        <TaggedChoices
          labelId="mfs-who"
          people={data.tagged}
          value={filter.who}
          onPick={(who) => pick({ who })}
        />
      </Sheet>
    </div>
  );
}
