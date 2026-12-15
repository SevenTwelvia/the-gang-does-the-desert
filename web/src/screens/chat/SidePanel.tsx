// The desktop chat's side panel (design/mockups/Desktop-Chat.dc.html): Thread · Pins · Members.
// Threads open here instead of on their own screen; pins and bookmarks jump the chat beside it.

import { useState } from 'react';
import type { ChatMessage, GuestWindow, PersonLite } from '@dg/shared/client';
import { useChatMembers, useChatState, useOnlineUsers } from '../../api/chat';
import { useHome, usePeople } from '../../api/queries';
import { Avatar } from '../../components/art';
import { Sheet } from '../../components/Sheet';
import { Segmented, Spinner } from '../../components/ui';
import { useMe } from '../../session';
import { memberCountText, windowDates } from './layout';
import { PinsAndBookmarks, type PinsTab } from './Pins';
import { ThreadPane } from './Thread';

export type PanelTab = 'thread' | 'pins' | 'members';

const EMPTY_ONLINE: ReadonlySet<string> = new Set();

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
  const home = useHome();
  const state = useChatState();
  const liveOnline = useOnlineUsers();
  if (!list.data) return <Spinner label="Loading members" />;

  const online = state.data?.canPost === false ? EMPTY_ONLINE : liveOnline;
  const admins = new Set((people.data ?? []).filter((p) => p.isAdmin).map((p) => p.id));
  const trip = home.data?.current ?? null;
  const organizers = new Set(trip?.organizers.map((p) => p.id) ?? []);
  const organizerTag = trip ? `Organizer ${trip.startDate.slice(0, 4)}` : 'Organizer';
  const tagsFor = (id: string) =>
    [admins.has(id) ? 'Admin' : null, organizers.has(id) ? organizerTag : null].filter(
      (t): t is string => t !== null,
    );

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

export function SidePanel({
  tab,
  onTab,
  threadId,
  threadFocusId = null,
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
  pinsTab: PinsTab;
  onPinsTab: (tab: PinsTab) => void;
  onOpenMessage: (m: ChatMessage) => void;
  onJumpOut: (id: string) => void;
}) {
  const state = useChatState();
  const pins = state.data?.pinCount ?? 0;
  const people = state.data ? state.data.memberCount + state.data.guestCount : 0;
  return (
    <aside className="chat-panel" aria-label="Side panel">
      <div className="chat-panel-tabs">
        <Segmented
          label="Side panel"
          value={tab}
          options={[
            { value: 'thread', label: 'Thread' },
            { value: 'pins', label: `Pins · ${pins}` },
            { value: 'members', label: `Members · ${people}` },
          ]}
          onChange={onTab}
        />
      </div>
      <div className="chat-panel-body">
        {tab === 'thread' ? (
          threadId ? (
            <ThreadPane
              key={threadId}
              id={threadId}
              focusId={threadFocusId}
              onJumpOut={onJumpOut}
              panel
            />
          ) : (
            <p className="pins-empty muted">
              Pick “Reply in thread” on a message, or a message’s replies, to open its thread here.
            </p>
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
