// Chat on Home: during the trip, the Chat tile ("Chat · 13 unread") and who's sharing a live
// location ("Mojave Mo · Live · 12 mi out · 2 min ago", opening it in the chat); on computers,
// before and during the trip, a Chat card with the newest messages and an Open link.

import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChatMessage, MessagePage } from '@dg/shared/client';
import { ChevronRight, Eye, Megaphone, MessageCircle } from 'lucide-react';
import { useChatBadge, useChatState } from '../api/chat';
import { api } from '../api/client';
import { Avatar } from '../components/art';
import { cx } from '../components/ui';
import { useMe, useNow } from '../session';
import { guestBanner, messageSummary, whenText } from './chat/layout';
import { liveChip, unreadText } from './homeChat';

const LATEST = ['chat', 'home-latest'] as const;

/** The Chat tile among Home's quick actions during the trip. */
export function ChatTile({ before }: { before?: ReactNode } = {}) {
  const badge = useChatBadge();
  const unread = badge.data?.unread ?? 0;
  return (
    <section className="home-tiles" aria-label="Quick actions">
      {before}
      <Link
        to="/chat"
        className="card home-tile"
        aria-label={unread ? `Chat · ${unreadText(unread)}` : 'Chat'}
      >
        <span className="home-tile-title">
          <MessageCircle size={20} aria-hidden="true" className="accent" />
          Chat
        </span>
        <span className={cx('home-tile-sub', unread > 0 && 'is-unread')}>{unreadText(unread)}</span>
      </Link>
    </section>
  );
}

/** Who's sharing a live location right now, each opening their share in the chat. */
export function LiveLocations() {
  const me = useMe();
  const badge = useChatBadge();
  const now = useNow(30_000);
  const live = badge.data?.live ?? [];
  if (!live.length) return null;
  return (
    <ul className="home-live" aria-label="Live locations">
      {live.map((l) => {
        const chip = liveChip(l, me.id, now);
        return (
          <li key={l.messageId}>
            <Link to={chip.to} className="home-live-chip" aria-label={chip.label}>
              <Avatar person={l.person} size={32} />
              <span className="home-live-text">
                <span className="home-live-title">{chip.title}</span>
                <span className="home-live-sub">{chip.sub}</span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function LatestMessage({ m, now }: { m: ChatMessage; now: number }) {
  const me = useMe();
  const text = messageSummary(m, me.id);
  if (!m.author) {
    return (
      <li className="home-chat-post">
        <Megaphone size={16} aria-hidden="true" />
        <span>
          {text} · {whenText(m.writtenAt, now)}
        </span>
      </li>
    );
  }
  return (
    <li className="home-chat-msg">
      <Avatar person={m.author} size={32} />
      <span className="home-chat-body">
        <span className="home-chat-meta">
          <span className="home-chat-name">
            {m.author.id === me.id ? 'You' : m.author.nickname}
          </span>
          {whenText(m.writtenAt, now)}
        </span>
        <span className="home-chat-text">{text}</span>
        {m.reactions.length ? (
          <span className="home-chat-reactions">
            {m.reactions.slice(0, 4).map((r) => (
              <span key={r.emoji} className="home-chat-reaction">
                {r.emoji.startsWith(':') ? r.emoji.replace(/:/g, '') : r.emoji} {r.count}
              </span>
            ))}
          </span>
        ) : null}
      </span>
    </li>
  );
}

/** Computers, before and during the trip: the newest chat messages, with Open. */
export function ChatCard() {
  const client = useQueryClient();
  const now = useNow(60_000);
  const badge = useChatBadge();
  const state = useChatState();
  const latest = useQuery({
    queryKey: LATEST,
    queryFn: () => api.get<MessagePage>('/api/chat/messages?limit=3'),
    staleTime: 30_000,
  });
  // New messages change the badge (live updates keep it fresh): show them here too.
  const updated = badge.dataUpdatedAt;
  const seen = useRef(updated);
  useEffect(() => {
    if (seen.current && updated !== seen.current) {
      void client.invalidateQueries({ queryKey: LATEST, exact: true });
    }
    seen.current = updated;
  }, [updated, client]);
  const unread = badge.data?.unread ?? 0;
  const guests = state.data ? guestBanner(state.data) : null;
  const messages = (latest.data?.messages ?? []).filter((m) => !m.deleted).slice(-3);
  // Someone who can't open the chat (a guest outside their window) doesn't get the card.
  if (state.isError || latest.isError) return null;
  return (
    <section className="card home-chat" aria-labelledby="home-chat-h">
      <div className="home-chat-head">
        <h2 className="section-title" id="home-chat-h">
          Chat
        </h2>
        {unread ? <span className="home-chat-unread">{unreadText(unread)}</span> : null}
        <Link to="/chat" className="card-link home-chat-open" aria-label="Open the chat">
          Open <ChevronRight size={16} aria-hidden="true" />
        </Link>
      </div>
      {messages.length ? (
        <ul className="home-chat-list">
          {messages.map((m) => (
            <LatestMessage key={m.id} m={m} now={now} />
          ))}
        </ul>
      ) : latest.isPending ? null : (
        <p className="callout muted">Nothing in the chat yet. Say hi to the gang.</p>
      )}
      {guests ? (
        <p className="home-chat-guests">
          <Eye size={16} aria-hidden="true" />
          <span>
            {guests.who} {guests.rest}
          </span>
        </p>
      ) : null}
    </section>
  );
}
