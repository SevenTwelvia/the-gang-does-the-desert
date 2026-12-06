// The pickers the nominate and evidence sheets share (mockup Prizes-Nominate): people going as
// chips (yourself shown but disabled), this trip's photos and videos as a grid, and chat
// messages with a search. They pick one (a radio group: one tab stop, arrow keys move) or several
// (pressed buttons).

import { useId, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router';
import { Check, Search } from 'lucide-react';
import type { PersonLite, PrizeMediaRef, PrizeMessageRef } from '@dg/shared/client';
import { usePrizePick } from '../../api/prizes';
import { Avatar } from '../../components/art';
import { Spinner, cx } from '../../components/ui';
import { useDebounced } from '../../lib/hooks';
import { useMe } from '../../session';
import { clipLength, writtenLabel } from './text';

type Purpose = 'nominate' | 'evidence';

const RADIO_KEYS = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'];

/**
 * The radio keys for a single-pick group of `role="radio"` buttons (WAI-ARIA radio group): the
 * arrows move to the next or previous option (wrapping), Home and End to the first and last,
 * and moving picks it, as a tap does. Disabled options (the viewer's own chip) are skipped. Put
 * it on the radiogroup; with `radioTabIndex` the group is one tab stop.
 */
export function radioKeys(e: KeyboardEvent<HTMLElement>): void {
  if (!RADIO_KEYS.includes(e.key) || e.altKey || e.ctrlKey || e.metaKey) return;
  const options = [
    ...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]:not([aria-disabled="true"])'),
  ];
  const at = options.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  e.preventDefault();
  const n = options.length;
  const to =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? n - 1
        : e.key === 'ArrowRight' || e.key === 'ArrowDown'
          ? (at + 1) % n
          : (at - 1 + n) % n;
  const next = options[to]!;
  next.focus();
  if (next.getAttribute('aria-checked') !== 'true') next.click();
}

/** A radio group's one tab stop: the picked option, or the first when none is picked. */
export function radioTabIndex(on: boolean, first: boolean, anyOn: boolean): 0 | -1 {
  return on || (first && !anyOn) ? 0 : -1;
}

/** People going: one (a person) or several (a team). The viewer shows, disabled. */
export function PeoplePicker({
  tripId,
  multi,
  value,
  onChange,
  labelId,
}: {
  tripId: string;
  multi: boolean;
  value: string[];
  onChange: (ids: string[]) => void;
  labelId: string;
}) {
  const me = useMe();
  const list = usePrizePick(tripId, 'people');
  if (!list.data) return <Spinner label="Loading people" />;
  const people = list.data.people;
  const others = people.filter((p) => p.id !== me.id);
  const meToo = people.find((p) => p.id === me.id);
  const toggle = (id: string) =>
    multi
      ? onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id])
      : onChange([id]);
  const anyOn = others.some((p) => value.includes(p.id));
  return (
    <div className="stack-sm">
      <div
        role={multi ? 'group' : 'radiogroup'}
        aria-labelledby={labelId}
        className="pz-chips"
        onKeyDown={multi ? undefined : radioKeys}
      >
        {others.map((p, i) => (
          <PersonChip
            key={p.id}
            p={p}
            on={value.includes(p.id)}
            multi={multi}
            tabIndex={multi ? undefined : radioTabIndex(value.includes(p.id), i === 0, anyOn)}
            onTap={() => toggle(p.id)}
          />
        ))}
        {meToo ? (
          <span
            role={multi ? 'button' : 'radio'}
            aria-checked={multi ? undefined : false}
            aria-pressed={multi ? false : undefined}
            aria-disabled="true"
            aria-label={`${meToo.nickname}, that’s you. You can’t nominate ${multi ? 'a team you’re on' : 'yourself'}.`}
            className="pz-chip is-me"
          >
            <Avatar person={meToo} size={26} />
            {meToo.nickname} (you)
          </span>
        ) : null}
      </div>
      {!others.length ? <p className="hint">Nobody else is going yet.</p> : null}
      <p className="hint">You can’t nominate yourself, or a team you’re on.</p>
    </div>
  );
}

function PersonChip({
  p,
  on,
  multi,
  tabIndex,
  onTap,
}: {
  p: PersonLite;
  on: boolean;
  multi: boolean;
  tabIndex?: number;
  onTap: () => void;
}) {
  return (
    <button
      type="button"
      tabIndex={tabIndex}
      role={multi ? undefined : 'radio'}
      aria-checked={multi ? undefined : on}
      aria-pressed={multi ? on : undefined}
      className={cx('pz-chip', on && 'is-on')}
      onClick={onTap}
    >
      <Avatar person={p} size={26} />
      {p.nickname}
    </button>
  );
}

/** This trip's photos and videos (ready, not hidden): one or several. */
export function MediaPicker({
  tripId,
  purpose,
  value,
  onChange,
  multi,
  max,
  labelId,
  taken = [],
}: {
  tripId: string;
  purpose: Purpose;
  value: string[];
  onChange: (ids: string[], picked: PrizeMediaRef[]) => void;
  multi: boolean;
  max?: number;
  labelId: string;
  /** Already evidence here (or the nominee itself): shown, marked, not pickable. */
  taken?: string[];
}) {
  const list = usePrizePick(tripId, 'media', { purpose });
  if (!list.data) return <Spinner label="Loading Media" />;
  const items = list.data.media;
  if (!items.length) {
    return (
      <p className="hint">
        {purpose === 'nominate'
          ? 'No photos or videos from others in this trip’s Media yet.'
          : 'Nothing in this trip’s Media yet. Upload it to Media first.'}
      </p>
    );
  }
  const tap = (id: string) => {
    if (taken.includes(id)) return;
    let next: string[];
    if (!multi) next = [id];
    else if (value.includes(id)) next = value.filter((x) => x !== id);
    else if (max && value.length >= max) return;
    else next = [...value, id];
    onChange(
      next,
      items.filter((m) => next.includes(m.id)),
    );
  };
  const picked = items.filter((m) => value.includes(m.id));
  const anyOn = picked.length > 0;
  return (
    <div className="stack-sm">
      <div
        role={multi ? 'group' : 'radiogroup'}
        aria-labelledby={labelId}
        className="pz-grid"
        onKeyDown={multi ? undefined : radioKeys}
      >
        {items.map((m, i) => {
          const on = value.includes(m.id);
          const already = taken.includes(m.id);
          const what = m.caption || (m.type === 'video' ? 'Video' : 'Photo');
          const len = m.type === 'video' ? `, video ${clipLength(m.durationMs)}` : '';
          return (
            <button
              key={m.id}
              type="button"
              tabIndex={multi ? undefined : radioTabIndex(on, i === 0, anyOn)}
              role={multi ? undefined : 'radio'}
              aria-checked={multi ? undefined : on}
              aria-pressed={multi ? on : undefined}
              aria-label={`${what}${len}, by ${m.uploader.nickname}${already ? '. Already evidence here' : ''}`}
              aria-disabled={already || undefined}
              title={already ? 'Already evidence here' : undefined}
              className={cx('pz-tile', on && 'is-on', already && 'is-taken')}
              onClick={() => tap(m.id)}
            >
              {m.thumb ? <img src={m.thumb} alt="" loading="lazy" /> : null}
              {m.type === 'video' ? (
                <span className="pz-media-len">{clipLength(m.durationMs)}</span>
              ) : null}
              {on ? (
                <span className="pz-tile-check" aria-hidden="true">
                  <Check size={16} />
                </span>
              ) : already ? (
                <span className="pz-tile-taken" aria-hidden="true">
                  Already here
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      {picked.length === 1 && !multi ? (
        <p className="hint">
          Selected: {picked[0]!.caption || 'a ' + picked[0]!.type} · {picked[0]!.uploader.nickname}
        </p>
      ) : multi && picked.length ? (
        <p className="hint">{picked.length} selected</p>
      ) : null}
      <Link to={`/media?trip=${encodeURIComponent(tripId)}`} className="link-button">
        Browse all of Media
      </Link>
    </div>
  );
}

/** Chat messages with words, from the trip's first day: one or several, with a search. */
export function MessagePicker({
  tripId,
  purpose,
  timeZone,
  value,
  onChange,
  multi,
  max,
  labelId,
  taken = [],
}: {
  tripId: string;
  purpose: Purpose;
  timeZone: string;
  value: string[];
  onChange: (ids: string[], picked: PrizeMessageRef[]) => void;
  multi: boolean;
  max?: number;
  labelId: string;
  /** Already evidence here (or the nominee itself): shown, marked, not pickable. */
  taken?: string[];
}) {
  const [q, setQ] = useState('');
  const search = useDebounced(q, 250);
  const list = usePrizePick(tripId, 'message', { purpose, q: search });
  const searchId = useId();
  // Picked messages stay listed while a search hides them.
  const [kept, setKept] = useState<PrizeMessageRef[]>([]);
  const shown = list.data?.messages ?? [];
  const tap = (m: PrizeMessageRef) => {
    if (taken.includes(m.id)) return;
    let next: string[];
    if (!multi) next = [m.id];
    else if (value.includes(m.id)) next = value.filter((x) => x !== m.id);
    else if (max && value.length >= max) return;
    else next = [...value, m.id];
    const all = [...kept, ...shown.filter((x) => !kept.some((k) => k.id === x.id))];
    const picked = all.filter((x) => next.includes(x.id));
    setKept(picked);
    onChange(next, picked);
  };
  const rows = [...kept.filter((k) => !shown.some((s) => s.id === k.id)), ...shown];
  const anyOn = rows.some((r) => value.includes(r.id));
  return (
    <div className="stack-sm">
      <div className="search-field pz-search">
        <Search size={18} aria-hidden="true" />
        <label className="visually-hidden" htmlFor={searchId}>
          Search the chat
        </label>
        <input
          id={searchId}
          className="search-field-input"
          type="search"
          placeholder="Search the chat"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {!list.data ? (
        <Spinner label="Loading messages" />
      ) : !rows.length ? (
        <p className="hint">
          {search
            ? 'No messages match.'
            : purpose === 'nominate'
              ? 'No messages from others since voting opened yet.'
              : 'No messages since voting opened yet.'}
        </p>
      ) : (
        <div
          role={multi ? 'group' : 'radiogroup'}
          aria-labelledby={labelId}
          className="pz-msgs"
          onKeyDown={multi ? undefined : radioKeys}
        >
          {rows.map((m, i) => {
            const on = value.includes(m.id);
            const already = taken.includes(m.id);
            return (
              <button
                key={m.id}
                type="button"
                tabIndex={multi ? undefined : radioTabIndex(on, i === 0, anyOn)}
                role={multi ? undefined : 'radio'}
                aria-checked={multi ? undefined : on}
                aria-pressed={multi ? on : undefined}
                aria-disabled={already || undefined}
                className={cx('pz-msg', on && 'is-on', already && 'is-taken')}
                onClick={() => tap(m)}
              >
                <Avatar person={m.author} size={32} />
                <span className="pz-msg-main">
                  <span className="pz-msg-by">
                    {m.author.nickname} · {writtenLabel(m.writtenAt, timeZone)}
                    {m.note ? ` · ${m.note}` : ''}
                    {already ? ' · Already evidence here' : ''}
                  </span>
                  <span className="pz-msg-text">{m.note ? `“${m.text}”` : m.text}</span>
                </span>
                {on ? <Check size={18} className="pz-msg-check" aria-hidden="true" /> : null}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
