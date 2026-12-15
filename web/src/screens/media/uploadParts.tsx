// Pieces the Upload screen, the drop zones and Desktop Home share: choosing the trip uploads go
// to ("Change trip"), and "Add details to all" (Media-Upload mockup).

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  HASHTAGS_PER_ITEM_MAX,
  HASHTAG_MAX,
  TAGS_PER_ITEM_MAX,
  checkCaption,
  normalizeHashtag,
  shortRange,
  type MediaTimeline,
  type PersonLite,
} from '@dg/shared/client';
import { Check, ChevronDown, ChevronUp, Plus, Tag } from 'lucide-react';
import { useMediaTimeline } from '../../api/media';
import { errorMessage } from '../../api/client';
import { Avatar } from '../../components/art';
import { Sheet } from '../../components/Sheet';
import { Banner, Button, Spinner, cx } from '../../components/ui';
import type { BatchDetails } from '../../lib/mediaQueue';
import { useMe } from '../../session';
import { copiedNote, detailsSummary } from './uploadText';

/** A trip files go to; shown with its year ("2028 · Golden Hour", `tripLabel`). */
export type UploadTrip = { id: string; name: string; startDate: string };

/** A thin bar showing how far something got (0–1), sized from code (no inline styles). */
export function ProgressBar({ value, label }: { value: number; label: string }) {
  const fill = useRef<HTMLSpanElement>(null);
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  useLayoutEffect(() => {
    if (fill.current) fill.current.style.width = `${pct}%`;
  }, [pct]);
  return (
    <span
      className="upload-bar"
      role="progressbar"
      aria-label={label}
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <span ref={fill} />
    </span>
  );
}

/** "Change trip": the trips the viewer can upload to (every trip they can see), newest first. */
export function UploadTripSheet({
  open,
  onClose,
  currentId,
  onPick,
  title = 'Upload to',
}: {
  open: boolean;
  onClose: () => void;
  currentId: string | null;
  onPick: (trip: UploadTrip) => void;
  title?: string;
}) {
  const timeline = useMediaTimeline(undefined, { enabled: open });
  const trips = timeline.data?.trips ?? [];
  return (
    <Sheet open={open} onClose={onClose} title={title}>
      {timeline.data ? (
        <ul className="list" aria-label="Trips">
          {trips.map((t) => {
            const current = t.id === currentId;
            return (
              <li key={t.id}>
                <button
                  type="button"
                  className="row"
                  aria-current={current || undefined}
                  onClick={() => onPick({ id: t.id, name: t.name, startDate: t.startDate })}
                >
                  <span className="row-main">
                    <span className="row-title">{t.name}</span>
                    <span className="row-sub">
                      {shortRange(t.startDate, t.endDate)} ·{' '}
                      {t.count === 1 ? '1 photo or video' : `${t.count} photos & videos`}
                    </span>
                  </span>
                  {current ? (
                    <span className="row-end">
                      <Check size={20} aria-label="Uploads go here now" />
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : timeline.isPending ? (
        <Spinner label="Loading trips" />
      ) : (
        <Banner tone="info" title="Trips aren’t loading">
          {errorMessage(timeline.error)}
        </Banner>
      )}
    </Sheet>
  );
}

/** A pressable chip ("You", "#dust") inside a 44 px tap target. */
function ChipToggle({
  on,
  onClick,
  label,
  children,
}: {
  on: boolean;
  onClick: () => void;
  label?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="upload-chip-button"
      aria-pressed={on}
      aria-label={label}
      onClick={onClick}
    >
      <span className={cx('upload-chip', on && 'upload-chip-on')}>{children}</span>
    </button>
  );
}

function AddChip({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="upload-chip-button" onClick={onClick}>
      <span className="upload-chip upload-chip-add">
        <Plus size={14} aria-hidden="true" />
        {children}
      </span>
    </button>
  );
}

/** Choose people to tag. */
function TagSheet({
  open,
  onClose,
  people,
  value,
  onChange,
  legend,
}: {
  open: boolean;
  onClose: () => void;
  people: PersonLite[];
  value: string[];
  onChange: (ids: string[]) => void;
  legend: string;
}) {
  const me = useMe();
  const full = value.length >= TAGS_PER_ITEM_MAX;
  return (
    <Sheet open={open} onClose={onClose} title="Tag people" closeLabel="Done" trailing={<span />}>
      <fieldset className="stack-sm upload-tag-picker">
        <legend className="visually-hidden">{legend}</legend>
        <div className="list">
          {people.map((p) => {
            const checked = value.includes(p.id);
            return (
              <label key={p.id} className="row">
                <Avatar person={p} size={32} />
                <span className="row-main">
                  <span className="row-title">{p.id === me.id ? 'You' : p.nickname}</span>
                </span>
                <input
                  type="checkbox"
                  className="check"
                  checked={checked}
                  disabled={!checked && full}
                  onChange={(e) =>
                    onChange(e.target.checked ? [...value, p.id] : value.filter((x) => x !== p.id))
                  }
                />
              </label>
            );
          })}
        </div>
      </fieldset>
    </Sheet>
  );
}

/** Caption, people tags and hashtags editor — used for a batch or one staged photo/video. */
export function DetailsFields({
  timeline,
  details,
  onChange,
  captionLabel,
  captionPlaceholder = 'Add a caption',
  note,
  tagLegend = 'People to tag',
  shownPeople: controlledShown,
  onShownPeople,
  className,
}: {
  timeline: MediaTimeline;
  details: BatchDetails;
  onChange: (next: BatchDetails) => void;
  captionLabel: string;
  captionPlaceholder?: string;
  note?: string;
  tagLegend?: string;
  shownPeople?: string[];
  onShownPeople?: (ids: string[]) => void;
  className?: string;
}) {
  const me = useMe();
  const baseId = useId();
  const tagHeadingId = `${baseId}-tag`;
  const hashHeadingId = `${baseId}-hash`;
  const [tagging, setTagging] = useState(false);
  const [adding, setAdding] = useState(false);
  const [tagText, setTagText] = useState('');
  const [tagError, setTagError] = useState<string | null>(null);
  const [localShownPeople, setLocalShownPeople] = useState<string[]>(details.tags);
  const [shownTags, setShownTags] = useState<string[]>(details.hashtags);
  const shownPeople = controlledShown ?? localShownPeople;
  const setShownPeople = onShownPeople ?? setLocalShownPeople;

  const people = new Map(timeline.taggable.map((p) => [p.id, p]));
  people.set(me.id, people.get(me.id) ?? me);
  const nameOf = (id: string) => (id === me.id ? 'You' : (people.get(id)?.nickname ?? 'Someone'));
  const caption = checkCaption(details.caption);
  const chipPeople = [...new Set([...shownPeople, ...details.tags])].filter((id) => people.has(id));
  // The trip's most used hashtags as suggestions, then any typed here.
  const tagChips = [
    ...new Set([
      ...shownTags,
      ...details.hashtags,
      ...timeline.hashtags.slice(0, 5).map((h) => h.tag),
    ]),
  ];
  const fullTags = details.hashtags.length >= HASHTAGS_PER_ITEM_MAX;

  const toggleTag = (id: string) => {
    const on = details.tags.includes(id);
    if (!on && details.tags.length >= TAGS_PER_ITEM_MAX) return;
    onChange({
      ...details,
      tags: on ? details.tags.filter((t) => t !== id) : [...details.tags, id],
    });
  };
  const toggleHashtag = (tag: string) => {
    const on = details.hashtags.includes(tag);
    if (!on && fullTags) return;
    onChange({
      ...details,
      hashtags: on ? details.hashtags.filter((t) => t !== tag) : [...details.hashtags, tag],
    });
  };
  const addHashtag = () => {
    const tag = normalizeHashtag(tagText);
    if (!tag) {
      setTagError(`Use letters, numbers and _, up to ${HASHTAG_MAX}.`);
      return;
    }
    if (!details.hashtags.includes(tag)) {
      if (fullTags) {
        setTagError(`Up to ${HASHTAGS_PER_ITEM_MAX} hashtags.`);
        return;
      }
      onChange({ ...details, hashtags: [...details.hashtags, tag] });
    }
    setShownTags((s) => (s.includes(tag) ? s : [...s, tag]));
    setTagText('');
    setTagError(null);
    setAdding(false);
  };

  return (
    <div className={cx('upload-details-body', className)}>
      {note ? <p className="footnote muted">{note}</p> : null}
      <input
        type="text"
        className="input"
        placeholder={captionPlaceholder}
        aria-label={captionLabel}
        value={details.caption}
        aria-invalid={caption.ok ? undefined : true}
        onChange={(e) => onChange({ ...details, caption: e.target.value })}
      />
      {caption.ok ? null : (
        <p className="field-error" role="alert">
          {caption.error}
        </p>
      )}
      <div className="upload-group">
        <span id={tagHeadingId} className="upload-group-label">
          Tag people
        </span>
        <div role="group" aria-labelledby={tagHeadingId} className="upload-chips">
          {chipPeople.map((id) => {
            const p = people.get(id)!;
            return (
              <ChipToggle
                key={id}
                on={details.tags.includes(id)}
                label={id === me.id ? 'Tag yourself' : `Tag ${p.nickname}`}
                onClick={() => toggleTag(id)}
              >
                <Avatar person={p} size={26} />
                {nameOf(id)}
              </ChipToggle>
            );
          })}
          <AddChip onClick={() => setTagging(true)}>Tag people</AddChip>
        </div>
      </div>
      <div className="upload-group">
        <span id={hashHeadingId} className="upload-group-label">
          Hashtags
        </span>
        <div role="group" aria-labelledby={hashHeadingId} className="upload-chips">
          {tagChips.map((tag) => (
            <ChipToggle
              key={tag}
              on={details.hashtags.includes(tag)}
              onClick={() => toggleHashtag(tag)}
            >
              #{tag}
            </ChipToggle>
          ))}
          {adding ? null : <AddChip onClick={() => setAdding(true)}>Add hashtag</AddChip>}
        </div>
        {adding ? (
          <form
            className="upload-hashtag-form"
            onSubmit={(e) => {
              e.preventDefault();
              addHashtag();
            }}
          >
            <input
              type="text"
              className="input input-compact"
              aria-label="New hashtag"
              placeholder="#hashtag"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoFocus
              maxLength={HASHTAG_MAX + 2}
              value={tagText}
              aria-invalid={tagError ? true : undefined}
              onChange={(e) => {
                setTagText(e.target.value);
                setTagError(null);
              }}
            />
            <Button type="submit" variant="secondary" small>
              Add
            </Button>
            <Button
              variant="plain"
              small
              onClick={() => {
                setAdding(false);
                setTagText('');
                setTagError(null);
              }}
            >
              Cancel
            </Button>
          </form>
        ) : null}
        {tagError ? (
          <p className="field-error" role="alert">
            {tagError}
          </p>
        ) : null}
      </div>
      <TagSheet
        open={tagging}
        onClose={() => setTagging(false)}
        legend={tagLegend}
        people={[...people.values()].sort((a, b) =>
          a.id === me.id ? -1 : b.id === me.id ? 1 : a.nickname.localeCompare(b.nickname),
        )}
        value={details.tags}
        onChange={(ids) => {
          setShownPeople([...new Set([...shownPeople, ...ids])]);
          onChange({ ...details, tags: ids });
        }}
      />
    </div>
  );
}

/**
 * "Add details to all" for a staged multi-item upload batch: caption, people and hashtags applied
 * to every staged file in this batch (and cleared once uploaded).
 */
export function DetailsCard({
  timeline,
  details,
  onChange,
  count,
  open,
  onOpenChange,
  shownPeople,
  onShownPeople,
}: {
  timeline: MediaTimeline;
  details: BatchDetails;
  onChange: (next: BatchDetails) => void;
  count: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** People with a chip (picked at some point), so unticking one leaves the chip there. */
  shownPeople: string[];
  onShownPeople: (ids: string[]) => void;
}) {
  const me = useMe();
  const people = new Map(timeline.taggable.map((p) => [p.id, p]));
  people.set(me.id, people.get(me.id) ?? me);
  const nameOf = (id: string) => (id === me.id ? 'You' : (people.get(id)?.nickname ?? 'Someone'));
  const label = `Details for all ${count}`;

  return (
    <div className="upload-batch-details" role="region" aria-label={label}>
      <button
        type="button"
        className="upload-details-toggle"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
      >
        <span className="upload-details-icon" aria-hidden="true">
          <Tag size={16} />
        </span>
        <span className="upload-details-text">
          <span className="upload-details-title">Add details to all</span>
          <span className="upload-details-sub">{detailsSummary(details, nameOf, count)}</span>
        </span>
        {open ? (
          <ChevronUp size={18} aria-hidden="true" className="muted" />
        ) : (
          <ChevronDown size={18} aria-hidden="true" className="muted" />
        )}
      </button>
      {open ? (
        <DetailsFields
          timeline={timeline}
          details={details}
          onChange={onChange}
          captionLabel={`Caption for all ${count}`}
          captionPlaceholder="Add a caption to all"
          note={copiedNote(count)}
          tagLegend="People to tag in all of them"
          shownPeople={shownPeople}
          onShownPeople={onShownPeople}
        />
      ) : null}
    </div>
  );
}
