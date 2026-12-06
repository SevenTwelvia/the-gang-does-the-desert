// Prizes on Home (mockups Home-During, Home-After, Desktop-Home): during the trip the "Vote · 3
// left · 1 skipped · closes Sat 10 PM" quick action (people going, voting open) and "The ceremony
// is live · Follow along"; after it, the winners strip ("2028 winners · Ceremony Sat, Jan 29 ·
// ballots revealed", each opening the Hall of Fame), or "Winners revealed at the ceremony" (or,
// when voting closed with no nominees, that there's no ceremony).

import { Link } from 'react-router';
import { ChevronRight, PartyPopper, Trophy, Vote } from 'lucide-react';
import type { HomePrizes } from '@dg/shared/client';
import {
  resultNote,
  stripResults,
  voteTileText,
  winnerNames,
  winnersHeading,
} from './prizes/elsewhere';
import { Faces, withTrip } from './prizes/parts';
import { closeLabel } from './prizes/text';

/** Home shows the Vote quick action while voting is open and the viewer is going. */
export function votingTile(prizes: HomePrizes | null): boolean {
  return prizes?.phase === 'voting' && prizes.progress !== null;
}

/** The quick action. */
export function VoteTile({ prizes, timeZone }: { prizes: HomePrizes | null; timeZone: string }) {
  if (!prizes?.progress || !votingTile(prizes)) return null;
  const t = voteTileText(prizes.progress, prizes.closesAt, timeZone);
  return (
    <Link to={withTrip('/prizes', prizes.tripId)} className="card home-tile" aria-label={t.label}>
      <span className="home-tile-title">
        <Vote size={20} aria-hidden="true" className="accent" />
        Vote
      </span>
      <span className="home-tile-sub home-tile-lines">
        <span>{t.top}</span>
        <span>{t.bottom}</span>
      </span>
    </Link>
  );
}

/** "The ceremony is live · Follow along", while it runs. */
export function CeremonyLive({ prizes }: { prizes: HomePrizes | null }) {
  if (prizes?.phase !== 'live') return null;
  return (
    <Link to={withTrip('/prizes/live', prizes.tripId)} className="pz-live">
      <PartyPopper size={22} aria-hidden="true" />
      <span className="pz-live-text">
        <span className="pz-live-title">The ceremony is live</span>
        <span className="pz-live-sub">Follow along</span>
      </span>
    </Link>
  );
}

/** After the trip: the winners strip, or what's coming before the results are revealed. */
export function HomeWinners({
  prizes,
  year,
  timeZone,
}: {
  prizes: HomePrizes | null;
  year: string;
  timeZone: string;
}) {
  if (!prizes || prizes.phase === 'none' || prizes.phase === 'live') return null;
  const hall = withTrip('/prizes/hall', prizes.tripId);
  if (prizes.phase !== 'done' || !prizes.results) {
    const closed = prizes.phase === 'closed';
    if (closed && prizes.nothingToReveal) {
      return (
        <Link to={withTrip('/prizes', prizes.tripId)} className="card pzx-home-wait">
          <Trophy size={20} aria-hidden="true" className="accent" />
          <span className="row-main">
            <strong>No nominees this time, so no ceremony</strong>
            <span className="footnote muted">Voting has closed, and nobody added a nominee.</span>
          </span>
          <ChevronRight size={18} aria-hidden="true" className="muted" />
        </Link>
      );
    }
    return (
      <Link to={withTrip('/prizes', prizes.tripId)} className="card pzx-home-wait">
        <Trophy size={20} aria-hidden="true" className="accent" />
        <span className="row-main">
          <strong>Winners revealed at the ceremony</strong>
          <span className="footnote muted">
            {closed
              ? 'Voting has closed. Results stay secret until then.'
              : prizes.phase === 'voting'
                ? `Voting closes ${closeLabel(prizes.closesAt, timeZone, true)}`
                : 'The Desert Olympics'}
          </span>
        </span>
        <ChevronRight size={18} aria-hidden="true" className="muted" />
      </Link>
    );
  }
  const head = winnersHeading(year, prizes.ceremonyAt, timeZone);
  const shown = stripResults(prizes.results);
  return (
    <section className="best-strip" aria-labelledby="home-win-h">
      <div className="best-strip-head">
        <div>
          <h2 id="home-win-h">{head.title}</h2>
          <span className="footnote muted">{head.sub}</span>
        </div>
        <Link to={hall} className="card-link best-strip-link">
          Hall of Fame <ChevronRight size={18} aria-hidden="true" />
        </Link>
      </div>
      {shown.length ? (
        <ul className="pzx-strip" aria-label={head.title}>
          {shown.map((r) => {
            const people = r.winners.flatMap((w) => (w.kind === 'writein' ? [] : w.people));
            const names = winnerNames(r);
            const note = resultNote(r);
            return (
              <li key={r.categoryId}>
                <Link
                  to={hall}
                  className="pzx-strip-card"
                  aria-label={`${r.name}: ${names}${note ? `. ${note}` : ''}`}
                >
                  <span className="pzx-strip-top" aria-hidden="true">
                    <span className="pzx-strip-emoji">{r.emoji}</span>
                    {people.length ? <Faces people={people} size={24} /> : null}
                  </span>
                  <span className="pzx-strip-cat">{r.name}</span>
                  <span className="pzx-strip-name">{names}</span>
                  {note ? <span className="pzx-strip-note">{note}</span> : null}
                </Link>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="callout muted">No winners this time: nobody voted.</p>
      )}
    </section>
  );
}
