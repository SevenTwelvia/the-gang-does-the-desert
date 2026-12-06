// Pieces the Prizes screens share: the hero band with the trip's cover, a category's emoji tile,
// a nominee's face (avatars, a write-in's mark, a photo), the ballot's category rows, the alerts
// at the top, and what shows while a trip's Desert Olympics load or can't be found.

import { useEffect, useId, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Crown,
  ImageOff,
  MessageSquareQuote,
  Sparkles,
} from 'lucide-react';
import type {
  AppNotification,
  PersonLite,
  PrizeCategorySummary,
  PrizeNominee,
  PrizesView,
} from '@dg/shared/client';
import { api, isApiError } from '../../api/client';
import { prizeKeys, prizesChanged, usePrizeAlerts } from '../../api/prizes';
import { serverNow } from '../../api/queries';
import { Avatar } from '../../components/art';
import { LinkAlertCard } from '../../components/AlertCard';
import { Sheet } from '../../components/Sheet';
import { Banner, Button, FormError, NavBar, Spinner, cx } from '../../components/ui';
import { prizeAlertCards } from '../../lib/alerts';
import { useMe, useNow } from '../../session';
import { myVoteText } from './text';

/** ?trip= on a Prizes screen (none: the current trip). */
export function useTripParam(): string | undefined {
  const [params] = useSearchParams();
  return params.get('trip') || undefined;
}

/** Adds ?trip= to a Prizes link when the screen is about a trip other than the current one. */
export function withTrip(path: string, tripId: string | null | undefined): string {
  if (!tripId) return path;
  return `${path}${path.includes('?') ? '&' : '?'}trip=${encodeURIComponent(tripId)}`;
}

/** The emoji in its rounded tile (the emoji is content; screen readers get the name instead). */
export function CategoryEmoji({ emoji, big }: { emoji: string; big?: boolean }) {
  return (
    <span className={cx('pz-emoji', big && 'pz-emoji-big')} aria-hidden="true">
      {emoji}
    </span>
  );
}

/** Overlapping avatars for a team (or one for a person). */
export function Faces({ people, size = 32 }: { people: PersonLite[]; size?: number }) {
  return (
    <span className="pz-faces" aria-hidden="true">
      {people.slice(0, 4).map((p) => (
        <Avatar key={p.id} person={p} size={size} />
      ))}
    </span>
  );
}

/** What a nominee looks like at the start of its row. */
export function NomineeFace({ n }: { n: PrizeNominee }) {
  if (n.kind === 'media') {
    return n.media?.thumb ? (
      <img className="pz-face-thumb" src={n.media.thumb} alt="" loading="lazy" />
    ) : (
      <span className="pz-face-icon" aria-hidden="true">
        <ImageOff size={18} />
      </span>
    );
  }
  if (n.kind === 'writein') {
    return (
      <span className="pz-face-icon" aria-hidden="true">
        <Sparkles size={18} />
      </span>
    );
  }
  if (n.kind === 'message' && !n.people.length) {
    return (
      <span className="pz-face-icon" aria-hidden="true">
        <MessageSquareQuote size={18} />
      </span>
    );
  }
  return <Faces people={n.people} />;
}

/** "Smokey reigns" next to a crown category's name. */
export function Reigns({ people }: { people: PersonLite[] }) {
  if (!people.length) return null;
  return (
    <span className="pz-reigns">
      <Crown size={14} aria-hidden="true" />
      {people.map((p) => p.nickname).join(' + ')} {people.length > 1 ? 'reign' : 'reigns'}
    </span>
  );
}

export function LoserTag() {
  return <span className="pz-tag">Loser award</span>;
}

/** One category on the ballot: its emoji, name and the viewer's pick, opening the category. */
export function BallotRow({
  c,
  to,
  current,
  readOnly,
}: {
  c: PrizeCategorySummary;
  to: string;
  /** The category open beside the list (desktop). */
  current?: boolean;
  /** Voting closed or not going: the line says what the viewer picked, nothing to do. */
  readOnly?: boolean;
}) {
  const line = myVoteText(c);
  const voted = c.myVote !== null && c.myVote !== 'skipped';
  return (
    <li>
      <Link
        to={to}
        className={cx('pz-row', current && 'is-current')}
        aria-current={current ? 'page' : undefined}
      >
        <CategoryEmoji emoji={c.emoji} />
        <span className="pz-row-main">
          <span className="pz-row-title">
            <span>{c.name}</span>
            {c.loser ? <LoserTag /> : null}
            {c.crown ? <Reigns people={c.reigning} /> : null}
          </span>
          <span className="pz-row-sub">
            {voted ? <Check size={12} className="pz-check" aria-hidden="true" /> : null}
            <span>
              {readOnly && !c.myVote
                ? c.nomineeCount
                  ? `${c.nomineeCount} ${c.nomineeCount === 1 ? 'nominee' : 'nominees'}`
                  : 'No nominees'
                : line.text}
              {line.pick ? <strong>{line.pick}</strong> : null}
            </span>
          </span>
        </span>
        <ChevronRight size={16} className="row-chevron" aria-hidden="true" />
      </Link>
    </li>
  );
}

/**
 * The band at the top: the trip's cover behind a dark fade, the big heading and whatever lines
 * the phase needs. The photo is decoration (the heading says what this is).
 */
export function PrizesHero({
  view,
  children,
  aside,
}: {
  view: Pick<PrizesView, 'trip'>;
  children?: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <header className="pz-hero">
      {view.trip.cover ? <img className="pz-hero-photo" src={view.trip.cover} alt="" /> : null}
      <div className="pz-hero-text">
        {aside ? <div className="pz-hero-aside">{aside}</div> : null}
        <h1 className="pz-hero-title">Desert Olympics {view.trip.year}</h1>
        {children}
      </div>
    </header>
  );
}

/** A section that opens and closes ("How voting works", "Organizer tools"). */
export function Fold({
  title,
  sub,
  icon,
  label,
  children,
  startOpen = false,
}: {
  title: string;
  sub?: ReactNode;
  icon?: ReactNode;
  /** The region's name for screen readers, when it says more than the title. */
  label?: string;
  children: ReactNode;
  startOpen?: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  const id = useId();
  return (
    <section className="pz-card pz-fold" aria-label={label ?? title}>
      <button
        type="button"
        className="disclosure pz-fold-head"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
      >
        {icon ? <span className="row-icon">{icon}</span> : null}
        <span className="row-main">
          <span className="pz-fold-title">{title}</span>
          {sub ? <span className="row-sub">{sub}</span> : null}
        </span>
        <ChevronDown size={18} className="disclosure-icon" aria-hidden="true" />
      </button>
      <div id={id} hidden={!open} className="pz-fold-body">
        {children}
      </div>
    </section>
  );
}

/** While a trip's Prizes load, or when the trip asked for isn't one the viewer can see. */
export function PrizesFallback({
  error,
  tripParam,
  back,
}: {
  error: unknown;
  tripParam?: string;
  back?: { to: string; label: string };
}) {
  const head = back ? <NavBar back={back} title="Prizes" /> : <h1 className="h1">Prizes</h1>;
  if (!error) {
    return (
      <div className={cx('page', !back && 'page-top')}>
        {head}
        <Spinner label="Loading Prizes" />
      </div>
    );
  }
  const missing = isApiError(error, 'not_found');
  return (
    <div className={cx('page', !back && 'page-top')}>
      {head}
      {missing && !tripParam && !back ? (
        <div className="empty pz-empty">
          <p className="pz-empty-title">No trip yet</p>
          <p className="muted">The Desert Olympics start once there’s a trip to vote on.</p>
        </div>
      ) : missing ? (
        <Banner tone="info" title="That isn’t here">
          <p>It may have been removed, or it’s not a trip you can see.</p>
          <p>
            <Link to="/prizes" className="link-button">
              Back to Prizes
            </Link>
          </p>
        </Banner>
      ) : (
        <Banner tone="warning" title="Couldn’t load Prizes">
          <p>Check your connection, then try again.</p>
        </Banner>
      )}
    </div>
  );
}

/**
 * Unread prize alerts (nominated, a vote removed, the ceremony starting, results) at the top of
 * Prizes, so people without push still see them (like Media's). Opening one, or its X, marks it
 * read; muting Prizes hides them.
 */
export function PrizeAlerts() {
  const me = useMe();
  const now = useNow();
  const client = useQueryClient();
  const list = usePrizeAlerts({ enabled: me.notify.prizes });
  const markRead = useMutation({
    mutationFn: (ids: string[]) =>
      api.post<{ notifications: AppNotification[] }>('/api/notifications/read?kind=prizes', {
        ids,
      }),
    // It goes at once; the list is fetched again afterwards, so quick taps can't undo each other.
    onMutate: async (ids) => {
      await client.cancelQueries({ queryKey: prizeKeys.alerts, exact: true });
      client.setQueryData<AppNotification[]>(prizeKeys.alerts, (l) =>
        l?.map((x) => (ids.includes(x.id) ? { ...x, readAt: x.readAt ?? Date.now() } : x)),
      );
    },
    onSettled: () => client.invalidateQueries({ queryKey: prizeKeys.alerts, exact: true }),
  });
  const cards = me.notify.prizes ? prizeAlertCards(list.data ?? []) : [];
  if (!cards.length) return null;
  return (
    <section className="stack-sm pz-alerts" aria-label="Prize alerts">
      {cards.map(({ n, ids }) => (
        <LinkAlertCard key={n.id} n={n} now={now} onDone={() => markRead.mutate(ids)} />
      ))}
    </section>
  );
}

/**
 * Refetches Prizes when voting opens or closes while the screen is open (the phase changes with
 * the clock, not with a live event).
 */
export function useRefetchAt(times: Array<number | null | undefined>): void {
  const client = useQueryClient();
  const now = useNow(15_000);
  const next = times
    .filter((t): t is number => typeof t === 'number' && t > now)
    .sort((a, b) => a - b)[0];
  useEffect(() => {
    if (next === undefined) return;
    const wait = next - serverNow() + 1500;
    // Timers can't wait longer than about 24 days; the clock check above catches up later.
    if (wait > 2 ** 31 - 1) return;
    const t = window.setTimeout(() => prizesChanged(client), Math.max(1000, wait));
    return () => window.clearTimeout(t);
  }, [next, client]);
}

/** Asks before something that can't be undone ("Skip the ceremony and show every winner now?"). */
export function ConfirmSheet({
  open,
  onClose,
  title,
  children,
  action,
  danger,
  busy,
  error,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children?: ReactNode;
  action: string;
  danger?: boolean;
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title={title}>
      <div className="stack">
        {children ? <div className="callout">{children}</div> : null}
        <FormError message={error} />
        <Button variant={danger ? 'danger' : 'primary'} busy={busy} onClick={onConfirm}>
          {action}
        </Button>
      </div>
    </Sheet>
  );
}
