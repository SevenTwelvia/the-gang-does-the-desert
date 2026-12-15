// The desktop chat's side panel (design/mockups/Desktop-Chat.dc.html): Threads · Pins · Members.
// Threads list every active thread and drill down here; pins and bookmarks jump the chat beside it.

import { useState } from 'react';
import type { ChatMessage, GuestWindow, PersonLite, ThreadListItem } from '@dg/shared/client';
import { ChevronLeft, ChevronRight, Megaphone, MessageSquareText, Pencil } from 'lucide-react';
import {
  useChatMembers,
  useChatState,
  useOnlineUsers,
  useThread,
  useThreads,
} from '../../api/chat';
import { usePeople } from '../../api/queries';
import { Avatar } from '../../components/art';
import { Sheet } from '../../components/Sheet';
import { Segmented, Spinner } from '../../components/ui';
import { plural } from '../../lib/format';
import { useMe, useNow } from '../../session';
import { memberCountText, messageSummary, whenText, windowDates } from './layout';
import { PinsAndBookmarks, type PinsTab } from './Pins';
import { ThreadPane } from './Thread';
import { ListFilter, TitleSheet, matchesFilter } from './TitleSheet';

export type PanelTab = 'thread' | 'pins' | 'members';

const EMPTY_ONLINE: ReadonlySet<string> = new Set();

function ThreadRow({
  item,
  meId,
  now,
  onOpen,
  onRename,
}: {
  item: ThreadListItem;
  meId: string;
  now: number;
  onOpen: (id: string) => void;
  onRename: (() => void) | null;
}) {
  const { root, rootHidden, count, lastAt, people } = item;
  const title = rootHidden ? null : root.title;
  const summary = rootHidden ? 'Started before your chat window' : messageSummary(root, meId);
  const who = rootHidden
    ? 'Earlier message'
    : root.author
      ? root.author.id === meId
        ? 'You'
        : root.author.nickname
      : 'Auto post';
  const renameLabel = title ? 'Edit thread title' : 'Name thread';
  return (
    <li className="row pin-row thread-list-row">
      <button
        type="button"
        className="pin-open"
        aria-label={
          title
            ? `Open thread ${title} from ${who}: ${summary}, ${plural(count, 'reply', 'replies')}`
            : `Open thread from ${who}: ${summary}, ${plural(count, 'reply', 'replies')}`
        }
        onClick={() => onOpen(root.id)}
      >
        {rootHidden ? (
          <span className="pin-auto" aria-hidden="true">
            <MessageSquareText size={18} />
          </span>
        ) : root.author ? (
          <Avatar person={root.author} size={36} />
        ) : (
          <span className="pin-auto" aria-hidden="true">
            <Megaphone size={18} />
          </span>
        )}
        <span className="row-main">
          {title ? (
            <>
              <span className="row-title item-custom-title">{title}</span>
              <span className="pin-snippet">{summary}</span>
            </>
          ) : (
            <span className="row-title pin-text">{summary}</span>
          )}
          <span className="row-sub thread-list-meta">
            {people.length ? (
              <span className="thread-list-avatars" aria-hidden="true">
                {people.slice(0, 3).map((p) => (
                  <Avatar key={p.id} person={p} size={18} />
                ))}
              </span>
            ) : null}
            <span>
              {plural(count, 'reply', 'replies')} · {whenText(lastAt, now)}
            </span>
          </span>
        </span>
        <ChevronRight size={18} aria-hidden="true" className="row-chevron" />
      </button>
      {onRename ? (
        <button
          type="button"
          className="icon-button pin-rename-btn"
          aria-label={`${renameLabel}: ${title ?? summary}`}
          title={renameLabel}
          onClick={onRename}
        >
          <Pencil size={16} aria-hidden="true" />
        </button>
      ) : null}
    </li>
  );
}

/** Browseable list of all chat threads, newest activity first. */
export function ThreadList({ onOpen }: { onOpen: (id: string) => void }) {
  const me = useMe();
  const now = useNow(60_000);
  const threads = useThreads();
  const state = useChatState();
  const [filter, setFilter] = useState('');
  const [renaming, setRenaming] = useState<ChatMessage | null>(null);
  const canRename = state.data?.canPost ?? false;
  if (!threads.data) return <Spinner label="Loading threads" />;
  if (!threads.data.length) {
    return (
      <p className="pins-empty muted">
        No threads yet. Pick “Reply in thread” on a message to start one.
      </p>
    );
  }
  const query = filter.trim();
  const filtered = query
    ? threads.data.filter((item) =>
        matchesFilter(query, [
          item.rootHidden ? null : item.root.title,
          item.rootHidden ? 'Started before your chat window' : messageSummary(item.root, me.id),
          item.rootHidden ? null : item.root.author?.nickname,
          ...item.people.map((p) => p.nickname),
        ]),
      )
    : threads.data;
  return (
    <div className="pins">
      <ListFilter
        value={filter}
        onChange={setFilter}
        placeholder="Filter threads…"
        label="Filter threads"
      />
      {!query ? <p className="pins-intro muted">Most recent activity first.</p> : null}
      {filtered.length ? (
        <ul className="list pin-list" aria-label="Threads">
          {filtered.map((item) => (
            <ThreadRow
              key={item.root.id}
              item={item}
              meId={me.id}
              now={now}
              onOpen={onOpen}
              onRename={canRename && !item.rootHidden ? () => setRenaming(item.root) : null}
            />
          ))}
        </ul>
      ) : (
        <p className="pins-empty muted">No threads match “{query}”.</p>
      )}
      <TitleSheet
        target={renaming ? { m: renaming, kind: 'shared' } : null}
        onClose={() => setRenaming(null)}
      />
    </div>
  );
}

/** Mobile threads list sheet opened from the chat header. */
export function ThreadsSheet({
  open,
  onClose,
  onOpenThread,
}: {
  open: boolean;
  onClose: () => void;
  onOpenThread: (id: string) => void;
}) {
  if (!open) return null;
  return (
    <Sheet open onClose={onClose} title="Threads" closeLabel="Close">
      <ThreadList
        onOpen={(id) => {
          onClose();
          onOpenThread(id);
        }}
      />
    </Sheet>
  );
}

function MemberRow({
  person,
  tags,
  you,
  online,
}: {
  person: PersonLite;
  tags: string[];
  you: boolean;
  online: boolean;
}) {
  const [open, setOpen] = useState(false);
  const real = `${person.firstName} ${person.lastName}`.trim();
  return (
    <li className="member-row">
      <button
        type="button"
        className="member-open"
        aria-expanded={open}
        title={real}
        onClick={() => setOpen((o) => !o)}
      >
        <Avatar person={person} size={32} online={online} />
        <span className="row-main">
          <span className="row-title">
            {person.nickname}
            {you ? <span className="muted"> (you)</span> : null}
          </span>
          {open ? <span className="row-sub">{real}</span> : null}
        </span>
        {online || tags.length ? (
          <span className="member-tags">
            {online ? (
              <span className="member-tag is-online">
                <span className="online-dot" aria-hidden="true" />
                Online
              </span>
            ) : null}
            {tags.map((t) => (
              <span key={t} className="member-tag">
                {t}
              </span>
            ))}
          </span>
        ) : null}
      </button>
    </li>
  );
}

/** Guests' rows: "Guest · chat Jan 9 – Feb 6" (each trip's window), or not going yet. */
function guestTag(windows: GuestWindow[]): string {
  const going = windows.filter((w) => w.going);
  if (!going.length) return 'Guest · Hasn’t RSVP’d going yet';
  return `Guest · chat ${[...new Set(going.map(windowDates))].join(', ')}`;
}

export function MembersList({ mobile = false }: { mobile?: boolean }) {
  const me = useMe();
  const list = useChatMembers();
  const people = usePeople();
  const state = useChatState();
  const liveOnline = useOnlineUsers();
  if (!list.data) return <Spinner label="Loading members" />;

  const online = state.data?.canPost === false ? EMPTY_ONLINE : liveOnline;
  const admins = new Set((people.data ?? []).filter((p) => p.isAdmin).map((p) => p.id));
  const tagsFor = (id: string) => (admins.has(id) ? ['Admin'] : []);

  const guests = new Map<string, { person: PersonLite; windows: GuestWindow[] }>();
  for (const w of list.data.guests) {
    const g = guests.get(w.person.id) ?? { person: w.person, windows: [] };
    g.windows.push(w);
    guests.set(w.person.id, g);
  }
  // The viewer first, then online members by nickname, then offline members by nickname.
  const members = [...list.data.members].sort(
    (a, b) =>
      Number(b.id === me.id) - Number(a.id === me.id) ||
      Number(online.has(b.id)) - Number(online.has(a.id)) ||
      a.nickname.localeCompare(b.nickname),
  );
  const guestRows = [...guests.values()].sort(
    (a, b) =>
      Number(b.person.id === me.id) - Number(a.person.id === me.id) ||
      Number(online.has(b.person.id)) - Number(online.has(a.person.id)) ||
      a.person.nickname.localeCompare(b.person.nickname),
  );
  const onlineCount =
    members.filter((p) => online.has(p.id)).length +
    guestRows.filter((g) => online.has(g.person.id)).length;

  return (
    <div className="members-panel">
      <p className="pins-intro muted">
        {state.data ? `${memberCountText(state.data)} · ` : ''}
        {onlineCount > 0 ? `${onlineCount} online · ` : ''}
        {mobile ? 'tap for the real name' : 'hover or click for the real name'}
      </p>
      <ul className="list member-list" aria-label="Members">
        {members.map((p) => (
          <MemberRow
            key={p.id}
            person={p}
            tags={tagsFor(p.id)}
            you={p.id === me.id}
            online={online.has(p.id)}
          />
        ))}
        {guestRows.map((g) => (
          <MemberRow
            key={g.person.id}
            person={g.person}
            tags={[guestTag(g.windows)]}
            you={g.person.id === me.id}
            online={online.has(g.person.id)}
          />
        ))}
      </ul>
    </div>
  );
}

/** Mobile member list sheet opened from the chat header. */
export function MembersSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return (
    <Sheet open onClose={onClose} title="Members" closeLabel="Close">
      <MembersList mobile />
    </Sheet>
  );
}

function ThreadPanelHeader({
  threadId,
  onClearThread,
}: {
  threadId: string;
  onClearThread: () => void;
}) {
  const thread = useThread(threadId);
  const state = useChatState();
  const [renaming, setRenaming] = useState(false);
  const view = thread.data;
  const title = view && !view.rootHidden ? view.root.title : null;
  const canRename = Boolean(
    state.data?.canPost &&
    view &&
    !view.rootHidden &&
    (view.replies.length > 0 || view.root.pinned !== null),
  );
  return (
    <>
      <div className="thread-panel-head">
        <button type="button" className="thread-back-btn" onClick={onClearThread}>
          <ChevronLeft size={16} aria-hidden="true" />
          All threads
        </button>
        {title ? (
          <span className="thread-panel-title" title={title}>
            {title}
          </span>
        ) : null}
        {canRename ? (
          <button
            type="button"
            className="icon-button pin-rename-btn thread-panel-rename"
            aria-label={title ? 'Edit thread title' : 'Name thread'}
            title={title ? 'Edit thread title' : 'Name thread'}
            onClick={() => setRenaming(true)}
          >
            <Pencil size={15} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <TitleSheet
        target={renaming && view ? { m: view.root, kind: 'shared' } : null}
        onClose={() => setRenaming(false)}
      />
    </>
  );
}

export function SidePanel({
  tab,
  onTab,
  threadId,
  threadFocusId = null,
  onOpenThread,
  onClearThread,
  pinsTab,
  onPinsTab,
  onOpenMessage,
  onJumpOut,
}: {
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  threadId: string | null;
  /** A reply to show (and mark) in the open thread. */
  threadFocusId?: string | null;
  onOpenThread: (id: string) => void;
  onClearThread: () => void;
  pinsTab: PinsTab;
  onPinsTab: (tab: PinsTab) => void;
  onOpenMessage: (m: ChatMessage) => void;
  onJumpOut: (id: string) => void;
}) {
  const state = useChatState();
  const threads = state.data?.threadCount ?? 0;
  const pins = state.data?.pinCount ?? 0;
  const people = state.data ? state.data.memberCount + state.data.guestCount : 0;
  return (
    <aside className="chat-panel" aria-label="Side panel">
      <div className="chat-panel-tabs">
        <Segmented
          label="Side panel"
          value={tab}
          options={[
            { value: 'thread', label: threads ? `Threads · ${threads}` : 'Threads' },
            { value: 'pins', label: `Pins · ${pins}` },
            { value: 'members', label: `Members · ${people}` },
          ]}
          onChange={onTab}
        />
      </div>
      <div className="chat-panel-body">
        {tab === 'thread' ? (
          threadId ? (
            <div className="thread-panel-wrap">
              <ThreadPanelHeader threadId={threadId} onClearThread={onClearThread} />
              <ThreadPane
                key={threadId}
                id={threadId}
                focusId={threadFocusId}
                onJumpOut={onJumpOut}
                panel
              />
            </div>
          ) : (
            <ThreadList onOpen={onOpenThread} />
          )
        ) : tab === 'pins' ? (
          <PinsAndBookmarks tab={pinsTab} onTab={onPinsTab} onOpen={onOpenMessage} wide />
        ) : (
          <MembersList />
        )}
      </div>
    </aside>
  );
}
