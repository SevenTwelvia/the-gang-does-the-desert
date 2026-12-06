// Past trip's Winners tab (mockup Past-Trip): "10 awards · Funniest was a tie", then each award
// in ceremony order (emoji, category, the winner and a note, the winners' faces), each opening
// that year in the Hall of Fame. Before the results are revealed it says when they will be, or
// that there won't be any (voting closed with no nominees: no ceremony).

import { Link } from 'react-router';
import { ChevronRight, Trophy } from 'lucide-react';
import type { PrizesView } from '@dg/shared/client';
import { awardsSummary, resultNote, winnerNames } from './prizes/elsewhere';
import { Faces, LoserTag, withTrip } from './prizes/parts';
import { noCeremony } from './prizes/text';

/** Awards with a winner, once revealed (the trip's numbers show "10 awards"). */
export function awardsCount(view: PrizesView | undefined): number {
  if (view?.phase !== 'done' || !view.results) return 0;
  return view.results.filter((r) => r.winners.length > 0).length;
}

export function TripWinners({ view }: { view: PrizesView }) {
  const hall = withTrip('/prizes/hall', view.trip.id);
  if (view.phase !== 'done' || !view.results) {
    return (
      <div className="list">
        <Link to={withTrip('/prizes', view.trip.id)} className="row">
          <span className="row-icon">
            <Trophy size={18} aria-hidden="true" />
          </span>
          <span className="row-main">
            {noCeremony(view) ? (
              <>
                <span className="row-title">No nominees this time</span>
                <span className="row-sub">So no ceremony · Open Prizes</span>
              </>
            ) : (
              <>
                <span className="row-title">Winners revealed at the ceremony</span>
                <span className="row-sub">
                  {view.phase === 'live' ? 'The ceremony is live · Follow along' : 'Open Prizes'}
                </span>
              </>
            )}
          </span>
          <ChevronRight className="row-chevron" size={16} aria-hidden="true" />
        </Link>
      </div>
    );
  }
  return (
    <section className="stack-sm" aria-labelledby="past-win-h">
      <div className="section-header">
        <h2 className="section-title" id="past-win-h">
          {awardsSummary(view.results)}
        </h2>
        <Link to={hall} className="card-link">
          Hall of Fame <ChevronRight size={16} aria-hidden="true" />
        </Link>
      </div>
      <ul className="list">
        {view.results.map((r) => {
          const people = r.winners.flatMap((w) => (w.kind === 'writein' ? [] : w.people));
          const names = winnerNames(r);
          const note = resultNote(r);
          return (
            <li key={r.categoryId}>
              <Link to={hall} className="row pzx-win-row">
                <span className="pz-emoji" aria-hidden="true">
                  {r.emoji}
                </span>
                <span className="row-main">
                  <span className="row-title">
                    {r.name} {r.loser ? <LoserTag /> : null}
                  </span>
                  <span className="row-sub">
                    <strong className="pzx-win-name">{names}</strong>
                    {note ? ` · ${note}` : ''}
                  </span>
                </span>
                {people.length ? <Faces people={people} size={28} /> : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
