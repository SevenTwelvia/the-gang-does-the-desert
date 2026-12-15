// Pins & bookmarks (design/mockups/Chat-Pins.dc.html, and the desktop side panel's Pins tab):
// everyone's pins, the 3 newest first (they're the ones in the chat banner), then older ones;
// and the viewer's own bookmarks. Tapping one opens the chat at that message.

import { useId, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { PIN_BANNER_COUNT, type ChatMessage } from '@dg/shared/client';
import { Megaphone, Pencil } from 'lucide-react';
import { useBookmarks, useChatState, usePins } from '../../api/chat';
import { Avatar } from '../../components/art';
import { NavBar, Segmented, Spinner } from '../../components/ui';
import { useMe, useNow } from '../../session';
import { messageSummary, shortDateText, whenText } from './layout';
import { ListFilter, TitleSheet, matchesFilter, type TitleTarget } from './TitleSheet';
import { useMessageActions } from './ui';

export type PinsTab = 'pins' | 'bookmarks';

/** Where tapping a pin or bookmark goes: the thread for thread-only replies, else the chat. */
export function messagePath(m: Pick<ChatMessage, 'id' | 'threadId' | 'alsoInChat'>): string {
  return m.threadId && !m.alsoInChat
    ? `/chat/thread/${encodeURIComponent(m.threadId)}?m=${encodeURIComponent(m.id)}`
    : `/chat?m=${encodeURIComponent(m.id)}`;
}

function Who({ m }: { m: ChatMessage }) {
  return m.author ? (
    <Avatar person={m.author} size={36} />
  ) : (
    <span className="pin-auto" aria-hidden="true">
      <Megaphone size={18} />
    </span>
  );
}

/** "Pinned by Big Mike · Jan 24", "Auto post · pinned by Big Mike · Jan 14". */
function pinnedLine(m: ChatMessage, meId: string): string {
  const by = m.pinned?.by ? (m.pinned.by.id === meId ? 'you' : m.pinned.by.nickname) : 'someone';
  const when = m.pinned ? ` · ${shortDateText(m.pinned.at)}` : '';
  return m.author ? `Pinned by ${by}${when}` : `Auto post · pinned by ${by}${when}`;
}

function ItemRow({
  m,
  title,
  sub,
  action,
  actionLabel,
  renameLabel,
  onOpen,
  onRename,
  onAction,
}: {
  m: ChatMessage;
  title: string | null;
  sub: string;
  action: string;
  actionLabel: string;
  renameLabel: string;
  onOpen: (m: ChatMessage) => void;
  onRename: (() => void) | null;
  onAction: (() => void) | null;
}) {
  const me = useMe();
  const summary = messageSummary(m, me.id);
  const who = m.author ? (m.author.id === me.id ? 'you' : m.author.nickname) : 'an automatic post';
  const labelTarget = title ?? summary;
  return (
    <li className="row pin-row">
      <button
        type="button"
        className="pin-open"
        aria-label={
          title
            ? `Go to ${title} from ${who}: ${summary}`
            : `Go to the message from ${who}: ${summary}`
        }
        onClick={() => onOpen(m)}
      >
        <Who m={m} />
        <span className="row-main">
          {title ? (
            <>
              <span className="row-title item-custom-title">{title}</span>
              <span className="pin-snippet">{summary}</span>
            </>
          ) : (
            <span className="row-title pin-text">{summary}</span>
          )}
          <span className="row-sub">{sub}</span>
        </span>
      </button>
      {onRename || onAction ? (
        <span className="pin-row-actions">
          {onRename ? (
            <button
              type="button"
              className="icon-button pin-rename-btn"
              aria-label={`${renameLabel}: ${labelTarget}`}
              title={renameLabel}
              onClick={onRename}
            >
              <Pencil size={16} aria-hidden="true" />
            </button>
          ) : null}
          {onAction ? (
            <button
              type="button"
              className="btn btn-secondary btn-small"
              aria-label={`${actionLabel}: ${labelTarget}`}
              onClick={onAction}
            >
              {action}
            </button>
          ) : null}
        </span>
      ) : null}
    </li>
  );
}

function PinList({
  onOpen,
  onRename,
}: {
  onOpen: (m: ChatMessage) => void;
  onRename: (m: ChatMessage) => void;
}) {
  const me = useMe();
  const pins = usePins();
  const state = useChatState();
  const actions = useMessageActions();
  const headId = useId();
  const [filter, setFilter] = useState('');
  const canPin = state.data?.canPost ?? false;
  if (!pins.data) return <Spinner />;
  const list = pins.data;
  const row = (m: ChatMessage) => (
    <ItemRow
      key={m.id}
      m={m}
      title={m.title}
      sub={pinnedLine(m, me.id)}
      action="Unpin"
      actionLabel="Unpin"
      renameLabel={m.title ? 'Edit pin title' : 'Name pin'}
      onOpen={onOpen}
      onRename={canPin ? () => onRename(m) : null}
      onAction={canPin ? () => void actions.pin(m, false) : null}
    />
  );
  if (!list.length) {
    return (
      <p className="pins-empty muted">
        Nothing pinned yet. Pin a message from its actions to keep it handy for everyone.
      </p>
    );
  }
  const query = filter.trim();
  const filtered = query
    ? list.filter((m) =>
        matchesFilter(query, [
          m.title,
          messageSummary(m, me.id),
          m.author?.nickname,
          m.pinned?.by?.nickname,
        ]),
      )
    : list;
  const banner = list.slice(0, PIN_BANNER_COUNT);
  const older = list.slice(PIN_BANNER_COUNT);
  return (
    <>
      <ListFilter
        value={filter}
        onChange={setFilter}
        placeholder="Filter pins…"
        label="Filter pins"
      />
      {query ? (
        filtered.length ? (
          <ul className="list pin-list">{filtered.map(row)}</ul>
        ) : (
          <p className="pins-empty muted">No pins match “{query}”.</p>
        )
      ) : (
        <>
          <p className="pins-intro muted">
            Anyone can pin. The {PIN_BANNER_COUNT} newest show in the chat banner.
          </p>
          <section aria-labelledby={`${headId}-banner`}>
            <h2 className="section-title" id={`${headId}-banner`}>
              In the chat banner · {banner.length === 1 ? 'the newest' : `${banner.length} newest`}
            </h2>
            <ul className="list pin-list">{banner.map(row)}</ul>
          </section>
          {older.length ? (
            <section aria-labelledby={`${headId}-older`}>
              <h2 className="section-title" id={`${headId}-older`}>
                Older
              </h2>
              <ul className="list pin-list">{older.map(row)}</ul>
            </section>
          ) : null}
        </>
      )}
    </>
  );
}

function BookmarkList({
  onOpen,
  onRename,
  click,
}: {
  onOpen: (m: ChatMessage) => void;
  onRename: (m: ChatMessage) => void;
  click: boolean;
}) {
  const me = useMe();
  const marks = useBookmarks();
  const actions = useMessageActions();
  const now = useNow(60_000);
  const [filter, setFilter] = useState('');
  if (!marks.data) return <Spinner />;
  if (!marks.data.length) {
    return (
      <p className="pins-empty muted">
        No bookmarks yet. Bookmark a message from its actions to find it again; only you see your
        bookmarks.
      </p>
    );
  }
  const query = filter.trim();
  const filtered = query
    ? marks.data.filter((m) =>
        matchesFilter(query, [
          m.bookmarkTitle,
          m.title,
          messageSummary(m, me.id),
          m.author?.nickname,
        ]),
      )
    : marks.data;
  return (
    <>
      <ListFilter
        value={filter}
        onChange={setFilter}
        placeholder="Filter bookmarks…"
        label="Filter bookmarks"
      />
      {!query ? (
        <p className="pins-intro muted">
          Only you see your bookmarks. {click ? 'Click' : 'Tap'} one to jump to it.
        </p>
      ) : null}
      {filtered.length ? (
        <ul className="list pin-list">
          {filtered.map((m) => (
            <ItemRow
              key={m.id}
              m={m}
              title={m.bookmarkTitle}
              sub={`${m.author ? (m.author.id === me.id ? 'You' : m.author.nickname) : 'Auto post'} · ${whenText(m.writtenAt, now)}`}
              action="Remove"
              actionLabel="Remove bookmark"
              renameLabel={m.bookmarkTitle ? 'Edit bookmark title' : 'Name bookmark'}
              onOpen={onOpen}
              onRename={() => onRename(m)}
              onAction={() => void actions.bookmark(m, false)}
            />
          ))}
        </ul>
      ) : (
        <p className="pins-empty muted">No bookmarks match “{query}”.</p>
      )}
    </>
  );
}

/** The two lists with their switch, for the screen and the desktop side panel. */
export function PinsAndBookmarks({
  tab,
  onTab,
  onOpen,
  wide = false,
}: {
  tab: PinsTab;
  onTab: (tab: PinsTab) => void;
  onOpen: (m: ChatMessage) => void;
  wide?: boolean;
}) {
  const state = useChatState();
  const pins = usePins();
  const marks = useBookmarks();
  const [renaming, setRenaming] = useState<TitleTarget | null>(null);
  const pinCount = pins.data?.length ?? state.data?.pinCount ?? 0;
  const markCount = marks.data?.length ?? state.data?.bookmarkCount ?? 0;
  return (
    <div className="pins">
      <Segmented
        label="Pins or bookmarks"
        value={tab}
        options={[
          { value: 'pins', label: `Pins · ${pinCount}` },
          { value: 'bookmarks', label: `Bookmarks · ${markCount}` },
        ]}
        onChange={onTab}
      />
      {tab === 'pins' ? (
        <PinList onOpen={onOpen} onRename={(m) => setRenaming({ m, kind: 'shared' })} />
      ) : (
        <BookmarkList
          onOpen={onOpen}
          onRename={(m) => setRenaming({ m, kind: 'bookmark' })}
          click={wide}
        />
      )}
      <TitleSheet target={renaming} onClose={() => setRenaming(null)} />
    </div>
  );
}

/** /chat/pins (and ?tab=bookmarks). */
export function Pins() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab: PinsTab = params.get('tab') === 'bookmarks' ? 'bookmarks' : 'pins';
  return (
    <div className="page">
      <NavBar back={{ to: '/chat', label: 'Chat' }} title="Pins & bookmarks" />
      <PinsAndBookmarks
        tab={tab}
        onTab={(t) => setParams(t === 'bookmarks' ? { tab: 'bookmarks' } : {}, { replace: true })}
        onOpen={(m) => void navigate(messagePath(m))}
      />
    </div>
  );
}
