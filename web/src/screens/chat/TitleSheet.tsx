// Naming and filtering threads, pins and bookmarks: a compact sheet to set, edit or clear a
// title, plus the quick filter box used at the top of the Threads, Pins and Bookmarks lists.

import { useState, type FormEvent } from 'react';
import { TITLE_MAX, charCount, checkTitle, type ChatMessage } from '@dg/shared/client';
import { CircleX, Search } from 'lucide-react';
import { Sheet } from '../../components/Sheet';
import { Button, Field } from '../../components/ui';
import { useMe } from '../../session';
import { messageSummary } from './layout';
import { useMessageActions } from './ui';

export type TitleKind = 'shared' | 'bookmark';

export interface TitleTarget {
  m: ChatMessage;
  kind: TitleKind;
}

/** Label for a shared title based on whether the message is a thread, a pin, or both. */
export function sharedTitleNoun(m: Pick<ChatMessage, 'pinned' | 'thread'>): string {
  if (m.thread && m.pinned) return 'thread & pin';
  if (m.thread) return 'thread';
  return 'pin';
}

function sheetHeading(m: ChatMessage, kind: TitleKind): string {
  if (kind === 'bookmark') return m.bookmarkTitle ? 'Edit bookmark title' : 'Name bookmark';
  const noun = sharedTitleNoun(m);
  return m.title ? `Edit ${noun} title` : `Name ${noun}`;
}

function sheetHint(m: ChatMessage, kind: TitleKind): string {
  if (kind === 'bookmark') {
    return 'Only you see this title in Bookmarks and Search.';
  }
  if (m.thread && m.pinned) {
    return 'Everyone sees this title in Threads, Pins, the pin banner, and Search.';
  }
  if (m.thread) {
    return 'Everyone sees this title in Threads, chat, and Search.';
  }
  return 'Everyone sees this title in Pins, the pin banner, and Search.';
}

/** Sheet to set, edit, or clear a shared thread/pin title or private bookmark title. */
export function TitleSheet({
  target,
  onClose,
}: {
  target: TitleTarget | null;
  onClose: () => void;
}) {
  if (!target) return null;
  return (
    <TitleSheetInner
      key={`${target.kind}:${target.m.id}`}
      m={target.m}
      kind={target.kind}
      onClose={onClose}
    />
  );
}

function TitleSheetInner({
  m,
  kind,
  onClose,
}: {
  m: ChatMessage;
  kind: TitleKind;
  onClose: () => void;
}) {
  const me = useMe();
  const actions = useMessageActions();
  const initial = (kind === 'bookmark' ? m.bookmarkTitle : m.title) ?? '';
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const count = charCount(value.trim());
  const summary = messageSummary(m, me.id);

  const save = async (next: string | null) => {
    const checked = checkTitle(next);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setError(null);
    setBusy(true);
    const saved =
      kind === 'bookmark'
        ? await actions.setBookmarkTitle(m, checked.value)
        : await actions.setTitle(m, checked.value);
    setBusy(false);
    if (saved) onClose();
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void save(value);
  };

  return (
    <Sheet open onClose={onClose} title={sheetHeading(m, kind)}>
      <form className="title-sheet-form" onSubmit={onSubmit}>
        <p className="title-sheet-preview">{summary}</p>
        <Field
          label="Title"
          placeholder={
            kind === 'bookmark'
              ? 'e.g. Gate code, packing list'
              : m.thread
                ? 'e.g. Friday dinner plan'
                : 'e.g. Camp gate code'
          }
          value={value}
          maxLength={TITLE_MAX * 2}
          autoFocus
          error={error}
          aside={
            count > TITLE_MAX - 15 ? (
              <span className={count > TITLE_MAX ? 'field-error' : 'muted'}>
                {count}/{TITLE_MAX}
              </span>
            ) : undefined
          }
          hint={sheetHint(m, kind)}
          onChange={(e) => {
            setValue(e.target.value);
            if (error) setError(null);
          }}
        />
        <div className="title-sheet-actions">
          <Button type="submit" busy={busy}>
            Save
          </Button>
          {initial ? (
            <Button variant="quiet" disabled={busy} onClick={() => void save(null)}>
              Remove title
            </Button>
          ) : null}
        </div>
      </form>
    </Sheet>
  );
}

function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('en');
}

/** True when every typed word appears in at least one of the item's text fields. */
export function matchesFilter(
  query: string,
  fields: ReadonlyArray<string | null | undefined>,
): boolean {
  const words = fold(query).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = fold(fields.filter(Boolean).join(' '));
  return words.every((w) => hay.includes(w));
}

/** Compact instant filter input for the Threads, Pins and Bookmarks lists. */
export function ListFilter({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
}) {
  return (
    <div className="list-filter" role="search">
      <Search size={16} aria-hidden="true" />
      <input
        type="search"
        className="list-filter-input"
        aria-label={label}
        placeholder={placeholder}
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {value ? (
        <button
          type="button"
          className="list-filter-clear"
          aria-label={`Clear ${label.toLowerCase()}`}
          onClick={() => onChange('')}
        >
          <CircleX size={16} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
