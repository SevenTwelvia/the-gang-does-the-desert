// The pickers the nominate and evidence sheets share (mockup Prizes-Nominate): people going as
// chips (yourself shown but disabled), this trip's photos and videos as a grid, and chat
// messages with a search. They pick one (radio) or several (pressed buttons).

import { useId, useState } from 'react';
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
  return (
    <div className="stack-sm">
      <div role={multi ? 'group' : 'radiogroup'} aria-labelledby={labelId} className="pz-chips">
        {others.map((p) => (
          <PersonChip
            key={p.id}
            p={p}
            on={value.includes(p.id)}
            multi={multi}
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
  onTap,
}: {
  p: PersonLite;
  on: boolean;
  multi: boolean;
  onTap: () => void;
}) {
  return (
    <button
      type="button"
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
}: {
  tripId: string;
  purpose: Purpose;
  value: string[];
  onChange: (ids: string[], picked: PrizeMediaRef[]) => void;
  multi: boolean;
  max?: number;
  labelId: string;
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
  return (
    <div className="stack-sm">
      <div role={multi ? 'group' : 'radiogroup'} aria-labelledby={labelId} className="pz-grid">
        {items.map((m) => {
          const on = value.includes(m.id);
          const what = m.caption || (m.type === 'video' ? 'Video' : 'Photo');
          const len = m.type === 'video' ? `, video ${clipLength(m.durationMs)}` : '';
          return (
            <button
              key={m.id}
              type="button"
              role={multi ? undefined : 'radio'}
              aria-checked={multi ? undefined : on}
              aria-pressed={multi ? on : undefined}
              aria-label={`${what}${len}, by ${m.uploader.nickname}`}
              className={cx('pz-tile', on && 'is-on')}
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
}: {
  tripId: string;
  purpose: Purpose;
  timeZone: string;
  value: string[];
  onChange: (ids: string[], picked: PrizeMessageRef[]) => void;
  multi: boolean;
  max?: number;
  labelId: string;
}) {
  const [q, setQ] = useState('');
  const search = useDebounced(q, 250);
  const list = usePrizePick(tripId, 'message', { purpose, q: search });
  const searchId = useId();
  // Picked messages stay listed while a search hides them.
  const [kept, setKept] = useState<PrizeMessageRef[]>([]);
  const shown = list.data?.messages ?? [];
  const tap = (m: PrizeMessageRef) => {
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
        <div role={multi ? 'group' : 'radiogroup'} aria-labelledby={labelId} className="pz-msgs">
          {rows.map((m) => {
            const on = value.includes(m.id);
            return (
              <button
                key={m.id}
                type="button"
                role={multi ? undefined : 'radio'}
                aria-checked={multi ? undefined : on}
                aria-pressed={multi ? on : undefined}
                className={cx('pz-msg', on && 'is-on')}
                onClick={() => tap(m)}
              >
                <Avatar person={m.author} size={32} />
                <span className="pz-msg-main">
                  <span className="pz-msg-by">
                    {m.author.nickname} · {writtenLabel(m.writtenAt, timeZone)}
                    {m.note ? ` · ${m.note}` : ''}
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
