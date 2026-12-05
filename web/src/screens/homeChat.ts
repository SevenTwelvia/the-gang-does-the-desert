// Chat on Home (design/mockups/Home-During.dc.html, Desktop-Home.dc.html): the Chat tile's
// line and the live location chips. Pure, tested in homeChat.test.ts.

import type { ChatBadge } from '@dg/shared/client';

/** "13 unread", or "All caught up". */
export function unreadText(unread: number): string {
  return unread > 0 ? `${unread > 99 ? '99+' : unread} unread` : 'All caught up';
}

/** "just now", "2 min ago", "1 h ago" (live locations update often, so short). */
export function shortAgo(ms: number, now: number): string {
  const diff = Math.max(0, now - ms);
  if (diff < 60_000) return 'just now';
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.floor(minutes / 60)} h ago`;
}

/** "12 mi out", "Less than a mile out", or null when it isn't known. */
export function milesOutText(miles: number | null): string | null {
  if (miles === null || !Number.isFinite(miles)) return null;
  if (miles < 1) return 'Less than a mile out';
  return `${Math.round(miles)} mi out`;
}

export interface LiveChip {
  title: string;
  sub: string;
  /** For screen readers: "Mojave Mo · Live · 12 mi out · 2 min ago. Mojave Mo’s live location in chat". */
  label: string;
  to: string;
}

/** A live location chip on Home: "Mojave Mo · Live" / "12 mi out · 2 min ago". */
export function liveChip(live: ChatBadge['live'][number], meId: string, now: number): LiveChip {
  const mine = live.person.id === meId;
  const name = mine ? 'You' : live.person.nickname;
  const title = `${name} · Live`;
  const sub = [milesOutText(live.milesToOffRamp), shortAgo(live.updatedAt, now)]
    .filter(Boolean)
    .join(' · ');
  const whose = mine ? 'Your' : `${live.person.nickname}’s`;
  return {
    title,
    sub,
    label: `${title} · ${sub}. ${whose} live location in chat`,
    to: `/chat?m=${encodeURIComponent(live.messageId)}`,
  };
}
