// The Prizes tab (requirements §9; mockup Prizes): one trip's Desert Olympics in every phase.
// Before voting (none, setup) it's the category list with suggestions (Categories.tsx). From the
// first day: the hero band with the countdown and the viewer's progress, the ballot, "How voting
// works", the Hall of Fame and organizer tools; while the ceremony is live a "Follow along"
// banner; once it's done, the winners. On wide screens the ballot sits left and one category
// right (Vote.tsx's panel), like the brief's desktop layout.

import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { Clock, Medal, PartyPopper, Trophy } from 'lucide-react';
import { nomineeTitle, timeLeft, type PrizeResult, type PrizesView } from '@dg/shared/client';
import { usePrizes } from '../../api/prizes';
import { RowLink, Spinner, cx } from '../../components/ui';
import { useNow } from '../../session';
import { useWide } from '../chat/ui';
import { Categories } from './Categories';
import { OrganizerTools, hasOrganizerTools } from './Organizer';
import {
  BallotRow,
  CategoryEmoji,
  Fold,
  LoserTag,
  PrizeAlerts,
  PrizesFallback,
  PrizesHero,
  useRefetchAt,
  useTripParam,
  withTrip,
} from './parts';
import { campDay, closeLabel, noCeremony, progressSegments, progressText } from './text';
import { CategoryPanel } from './Vote';

/**
 * /prizes and /prizes/c/:id. One element serves both, so on wide screens stepping from the tab to
 * a category (or between categories) keeps the ballot mounted and only swaps the side panel:
 * keyboard focus and the ballot's place stay put. On phones a category is its own screen.
 */
export function Prizes() {
  const { id } = useParams();
  const tripParam = useTripParam();
  const wide = useWide();
  if (id && !wide) return <CategoryScreen id={id} tripParam={tripParam} />;
  // Another trip's Prizes (same screen, other address) starts afresh.
  return <PrizesScreen key={tripParam ?? ''} tripParam={tripParam} currentId={id} />;
}

/** A category on its own (phones, or one that isn't on this trip's ballot). */
function CategoryScreen({ id, tripParam }: { id: string; tripParam: string | undefined }) {
  return (
    <div className="page pz-vote-page">
      <CategoryPanel id={id} tripParam={tripParam} />
    </div>
  );
}

function PrizesScreen({
  tripParam,
  currentId,
}: {
  tripParam: string | undefined;
  currentId: string | undefined;
}) {
  const query = usePrizes(tripParam);
  const view = query.data;
  useRefetchAt([view?.opensAt, view?.closesAt]);
  if (!view) {
    if (currentId && query.isPending) {
      return (
        <div className="page page-top">
          <Spinner label="Loading Prizes" />
        </div>
      );
    }
    return currentId ? (
      <CategoryScreen id={currentId} tripParam={tripParam} />
    ) : (
      <PrizesFallback error={query.error} tripParam={tripParam} />
    );
  }
  const before = view.phase === 'none' || view.phase === 'setup';
  if (currentId && (before || !view.categories.some((c) => c.id === currentId))) {
    return <CategoryScreen id={currentId} tripParam={tripParam} />;
  }
  if (before) return <Categories view={view} asked={tripParam} />;
  return <Ballot view={view} asked={tripParam} currentId={currentId} />;
}

/** The category that opens beside the ballot on wide screens: the first still waiting. */
export function firstOpenCategory(view: Pick<PrizesView, 'categories'>): string | null {
  return (view.categories.find((c) => c.myVote === null) ?? view.categories[0])?.id ?? null;
}

/**
 * The ballot from voting on. `currentId`: the category shown beside it on wide screens (the
 * /prizes/c/:id address's; the bare tab picks the first one still waiting).
 */
export function Ballot({
  view,
  asked,
  currentId,
}: {
  view: PrizesView;
  asked?: string;
  currentId?: string;
}) {
  const wide = useWide();
  // The tab's side panel picks the first waiting category once and stays on it: worked out
  // again on every render, saving or skipping a vote would swap the panel to the next category,
  // dropping the "Saved" line and keyboard focus. The panel's "Next" link moves on.
  const [initial] = useState(() => firstOpenCategory(view));
  const held = initial && view.categories.some((c) => c.id === initial) ? initial : null;
  const side = wide ? (currentId ?? held ?? firstOpenCategory(view)) : null;
  return (
    <div className={cx('pz-page', side && 'pz-split')}>
      <div className="pz-col">
        <BallotHero view={view} />
        <div className="pz-stack">
          <PrizeAlerts />
          <BallotBody view={view} asked={asked} currentId={side ?? undefined} />
        </div>
      </div>
      {side ? (
        <div className="pz-col pz-side">
          <CategoryPanel id={side} tripParam={asked} embedded />
        </div>
      ) : null}
    </div>
  );
}

function BallotHero({ view }: { view: PrizesView }) {
  const now = useNow(30_000);
  const tz = view.trip.timeZone;
  const p = view.progress;
  const progress = p ? progressText(p) : null;
  let line: string;
  let tag: string;
  if (view.phase === 'voting') {
    line = `Voting closes ${closeLabel(view.closesAt, tz)} · ${timeLeft(view.closesAt, now)}`;
    tag = 'No pressure. Some pressure.';
  } else if (view.phase === 'closed') {
    line = `Voting closed ${closeLabel(view.closesAt, tz)}`;
    tag = noCeremony(view)
      ? 'No nominees this time, so no ceremony.'
      : 'Results stay secret until the ceremony.';
  } else if (view.phase === 'live') {
    line = 'The ceremony is live';
    tag = 'Drumroll, please.';
  } else {
    const at = view.ceremony.finishedAt ?? view.ceremony.startedAt;
    line = at ? `Ceremony ${campDay(at, tz)} · ballots revealed` : 'Ballots revealed';
    tag = 'The winners are in.';
  }
  return (
    <PrizesHero view={view}>
      <p className="pz-hero-line">
        <Clock size={16} aria-hidden="true" />
        <span>{line}</span>
      </p>
      <p className="pz-hero-tag">{tag}</p>
      {progress && p && view.phase === 'voting' ? (
        <div className="pz-progress">
          <div className="pz-progress-text">
            <span className="pz-progress-title">{progress.title}</span>
            <span className="pz-progress-sub">{progress.sub}</span>
          </div>
          {p.voted + p.skipped + p.waiting ? (
            <div className="pz-progress-bar" role="img" aria-label={progress.label}>
              {progressSegments(p).map((s, i) => (
                <span key={i} className={`pz-seg pz-seg-${s}`} />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </PrizesHero>
  );
}

function BallotBody({
  view,
  asked,
  currentId,
}: {
  view: PrizesView;
  asked?: string;
  currentId?: string;
}) {
  const tz = view.trip.timeZone;
  const going = view.progress !== null;
  const readOnly = !view.can.vote;
  const link = (id: string) => withTrip(`/prizes/c/${id}`, asked);
  return (
    <>
      {view.phase === 'live' ? (
        <Link to={withTrip('/prizes/live', view.trip.id)} className="pz-live">
          <PartyPopper size={22} aria-hidden="true" />
          <span className="pz-live-text">
            <span className="pz-live-title">The ceremony is live</span>
            <span className="pz-live-sub">Follow along</span>
          </span>
        </Link>
      ) : null}
      {view.phase === 'done' && view.results ? (
        <Winners
          results={view.results}
          link={link}
          year={view.trip.year}
          hall={withTrip('/prizes/hall', view.trip.id)}
        />
      ) : null}
      {view.phase === 'voting' && !going ? (
        <p className="pz-note">Only people going vote. You can still cheer.</p>
      ) : null}
      <section className="pz-card" aria-labelledby="pz-cats">
        <div className="pz-card-head">
          <h2 id="pz-cats" className="pz-card-title">
            {view.phase === 'done' ? 'Every category' : 'Categories'}
          </h2>
          <p className="pz-card-sub">
            {view.phase === 'voting'
              ? going
                ? 'Secret until the ceremony. Change votes until close.'
                : 'Secret until the ceremony.'
              : view.phase === 'closed'
                ? noCeremony(view)
                  ? 'Voting has closed. Nobody added a nominee, so there’s nothing to reveal.'
                  : 'Voting has closed. Results at the ceremony.'
                : view.phase === 'live'
                  ? 'The winners show here once the ceremony ends.'
                  : 'Tap one for its ballots.'}
          </p>
        </div>
        <ul className="pz-rows">
          {view.categories.map((c) => (
            <BallotRow
              key={c.id}
              c={c}
              to={link(c.id)}
              current={c.id === currentId}
              readOnly={readOnly}
            />
          ))}
        </ul>
      </section>
      <HowVoting closes={closeLabel(view.closesAt, tz)} />
      <section className="pz-card pz-links" aria-label="Hall of Fame">
        <RowLink
          to="/prizes/hall"
          icon={<Trophy size={18} aria-hidden="true" />}
          title="Hall of Fame"
          sub="Past winners · all-time leaderboard"
        />
      </section>
      {hasOrganizerTools(view) ? <OrganizerTools view={view} asked={asked} /> : null}
    </>
  );
}

/** The rules, folded away (mockup: "How voting works"). */
function HowVoting({ closes }: { closes: string }) {
  return (
    <Fold
      title="How voting works"
      sub="Secret ballots, no self-votes, ties share"
      icon={<Medal size={18} aria-hidden="true" />}
    >
      <ul className="pz-rules">
        <li>Pick one per category. Most votes wins; a tie makes co-winners.</li>
        <li>No voting for yourself or a team you’re on. Skip any category.</li>
        <li>Change your votes until close, {closes}.</li>
        <li>Secret until the ceremony, then every ballot is revealed.</li>
        <li>
          Anyone going can add nominees until close, but not themselves, a team they’re on, or their
          own photos, videos or chat messages.
        </li>
        <li>
          Anyone can add evidence (a reason, a photo or video, or a chat message), except to a
          nominee they’re part of.
        </li>
        <li>
          Everyone going votes, guests included. Guests can win. Honor system: don’t make it weird.
        </li>
      </ul>
    </Fold>
  );
}

/** Once it's done: each category's winners, in ceremony order. */
function Winners({
  results,
  link,
  year,
  hall,
}: {
  results: PrizeResult[];
  link: (id: string) => string;
  year: number;
  /** The Hall of Fame, opened at this year. */
  hall: string;
}) {
  return (
    <section className="pz-card" aria-labelledby="pz-winners">
      <div className="pz-card-head">
        <h2 id="pz-winners" className="pz-card-title">
          {year} winners
        </h2>
        <p className="pz-card-sub">Every ballot is in the Hall of Fame.</p>
      </div>
      <ul className="pz-rows">
        {results.map((r) => (
          <li key={r.categoryId}>
            <Link to={link(r.categoryId)} className="pz-row">
              <CategoryEmoji emoji={r.emoji} />
              <span className="pz-row-main">
                <span className="pz-row-title">
                  <span>{r.name}</span>
                  {r.loser ? <LoserTag /> : null}
                </span>
                <span className="pz-row-sub">
                  <strong>
                    {r.winners.length
                      ? r.winners.map((w) => nomineeTitle(w)).join(' and ')
                      : r.rows.length
                        ? 'No votes'
                        : 'No nominees'}
                  </strong>
                  {r.note ? <span> · {r.note}</span> : null}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <Link to={hall} className="link-button pz-card-foot">
        Open the Hall of Fame
      </Link>
    </section>
  );
}
