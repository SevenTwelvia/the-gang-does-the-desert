// Live locations on Home during the trip: who's sharing one right now ("Mojave Mo · Live ·
// 12 mi out · 2 min ago"), each opening their share in the chat.

import { Link } from 'react-router';
import { useChatBadge } from '../api/chat';
import { Avatar } from '../components/art';
import { useMe, useNow } from '../session';
import { liveChip } from './homeChat';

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
