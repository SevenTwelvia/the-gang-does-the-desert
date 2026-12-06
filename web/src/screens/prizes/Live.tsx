// The ceremony on a phone (/prizes/live?trip=; mockup Prizes-Live): everyone follows along as the
// host reveals each award (the live 'prizes-changed' event refetches the step). Dark whatever the
// theme. The host gets the step button and Back; another organizer or admin can take over
// hosting; organizers can put it on a TV. Before it starts, organizers see Start ceremony; once
// it's done it says so and opens the Hall of Fame. Leaving and coming back shows the current step.

import { useState } from 'react';
import { Link } from 'react-router';
import { ArrowLeft, ArrowRight, Drum, PartyPopper, Trophy, Tv, X } from 'lucide-react';
import { isApiError } from '../../api/client';
import { useCeremony } from '../../api/ceremony';
import { Button, cx } from '../../components/ui';
import { useNow } from '../../session';
import { useRefetchAt } from '../../lib/refetchAt';
import type { CeremonyView } from '@dg/shared/client';
import {
  STAGES,
  ballotsText,
  canGoBack,
  drumLine,
  noCeremonyComing,
  nomineeLine,
  votesText,
  winnersTitle,
} from './ceremonyText';
import { TvSheet } from './Organizer';
import { useTripParam, withTrip } from './parts';
import { Announcer, AwardDots, BallotList, NomineeMark, useCeremonyMoves } from './Stage';

export function Live() {
  const tripParam = useTripParam();
  const query = useCeremony(tripParam);
  const view = query.data;
  // This screen sits outside the tab bar, so it watches the close itself: that's when organizers
  // get Start ceremony.
  useRefetchAt([view?.status === 'none' ? view.closesAt : null]);
  const leaveTo = withTrip('/prizes', tripParam);
  const live = view?.status === 'live';
  return (
    <div className="cer-dark cer-live">
      {view ? <Announcer view={view} /> : null}
      <header className="cer-live-head">
        <Link to={leaveTo} className="cer-live-leave" aria-label="Leave the ceremony">
          <X aria-hidden="true" />
        </Link>
        <span className={cx('cer-pill', live && 'is-live')}>
          {live ? <span className="cer-pill-dot" aria-hidden="true" /> : null}
          {live ? 'Live from camp' : 'The ceremony'}
        </span>
        <span />
      </header>
      <main id="main" className="cer-live-main">
        {view ? (
          <LiveBody view={view} asked={tripParam} />
        ) : query.error ? (
          <div className="cer-live-rest">
            <h1 className="cer-live-rest-title">
              {isApiError(query.error, 'not_found')
                ? 'That ceremony isn’t here'
                : 'Couldn’t load the ceremony'}
            </h1>
            <p className="cer-muted">
              {isApiError(query.error, 'not_found')
                ? 'It may have been removed, or it’s not a trip you can see.'
                : 'Check your connection, then try again.'}
            </p>
            <Link to={leaveTo} className="cer-link">
              Back to Prizes
            </Link>
          </div>
        ) : (
          <p role="status" className="cer-muted cer-live-loading">
            Loading the ceremony
          </p>
        )}
      </main>
    </div>
  );
}

function LiveBody({ view, asked }: { view: CeremonyView; asked?: string }) {
  const moves = useCeremonyMoves(view, asked);
  const [tv, setTv] = useState(false);
  const now = useNow();
  const trip = view.trip.id;
  const tvRow = view.canHost ? (
    <>
      <button type="button" className="cer-live-row" onClick={() => setTv(true)}>
        <Tv aria-hidden="true" />
        <span className="cer-live-row-main">
          <span className="cer-live-row-title">Present on TV</span>
          <span className="cer-muted">A code for the TV, or presenter mode here</span>
        </span>
        <ArrowRight aria-hidden="true" />
      </button>
      <TvSheet tripId={trip} open={tv} onClose={() => setTv(false)} />
    </>
  ) : null;

  if (view.status === 'done') {
    return (
      <div className="cer-live-rest">
        <PartyPopper className="cer-live-rest-icon" aria-hidden="true" />
        <h1 className="cer-live-rest-title">That’s a wrap</h1>
        <p className="cer-muted">
          The {view.trip.year} winners are in, and every ballot is revealed.
        </p>
        <Link to={withTrip('/prizes/hall', trip)} className="cer-live-cta">
          <Trophy aria-hidden="true" />
          Open the Hall of Fame
        </Link>
        <Link to={withTrip('/prizes', asked)} className="cer-link">
          Back to Prizes
        </Link>
      </div>
    );
  }

  if (noCeremonyComing(view, now)) {
    return (
      <div className="cer-live-rest">
        <Trophy className="cer-live-rest-icon" aria-hidden="true" />
        <h1 className="cer-live-rest-title">No nominees this time, so no ceremony</h1>
        <p className="cer-muted">Voting has closed, and nobody added a nominee.</p>
        <Link to={withTrip('/prizes', asked)} className="cer-link">
          Back to Prizes
        </Link>
      </div>
    );
  }

  if (view.status === 'none') {
    return (
      <div className="cer-live-rest">
        <Drum className="cer-live-rest-icon" aria-hidden="true" />
        <h1 className="cer-live-rest-title">The ceremony hasn’t started</h1>
        {view.canHost ? (
          <>
            <p className="cer-muted">
              You’ll host it: everyone gets an alert, and their phones follow along as you reveal
              each award.
            </p>
            <Button busy={moves.busy} onClick={moves.start}>
              Start ceremony
            </Button>
            {moves.error ? (
              <p className="cer-error" role="alert">
                {moves.error}
              </p>
            ) : null}
            {tvRow}
          </>
        ) : (
          <p className="cer-muted">
            An organizer starts it once voting closes. You’ll get an alert, then follow along here.
          </p>
        )}
      </div>
    );
  }

  const cat = view.category;
  return (
    <>
      {cat ? (
        <>
          <div className="cer-live-award">
            <span>
              Award {view.award} of {view.awards}
            </span>
            <AwardDots award={view.award} awards={view.awards} />
          </div>
          <section className="cer-live-cat" aria-labelledby="cer-live-cat-name">
            <div className="cer-live-cat-row">
              <span className="cer-live-emoji" aria-hidden="true">
                {cat.emoji}
              </span>
              <div className="cer-live-cat-text">
                <span className="cer-kicker">
                  Now presenting{cat.loser ? <span className="cer-tag">Loser award</span> : null}
                </span>
                <h1 id="cer-live-cat-name" className="cer-live-cat-name">
                  {cat.name}
                </h1>
              </div>
            </div>
            {cat.description ? <p className="cer-muted">{cat.description}</p> : null}
          </section>
          <div className="cer-live-card">
            <LiveStep view={view} />
            <p className="cer-live-follow">
              <span className="cer-steps" aria-hidden="true">
                {STAGES.map((s) => (
                  <span
                    key={s.stage}
                    className={cx('cer-step', view.stage === s.stage && 'is-on')}
                  />
                ))}
              </span>
              Following along live · the host reveals each step
            </p>
          </div>
        </>
      ) : (
        <div className="cer-live-rest">
          <Trophy className="cer-live-rest-icon" aria-hidden="true" />
          <h1 className="cer-live-rest-title">No awards to present</h1>
          <p className="cer-muted">Nobody added a nominee. The host can finish the ceremony.</p>
        </div>
      )}

      {view.isHost ? (
        <div className="cer-live-host">
          <span className="cer-live-host-text">
            <span className="cer-kicker">Host only</span>
            <span className="cer-muted">Only the host sees this button.</span>
          </span>
          <span className="cer-live-host-buttons">
            {canGoBack(view) ? (
              <button
                type="button"
                className="cer-live-back"
                onClick={moves.back}
                disabled={moves.busy}
                aria-label="Back a step"
              >
                <ArrowLeft aria-hidden="true" />
                Back
              </button>
            ) : null}
            <button
              type="button"
              className="cer-live-next"
              onClick={moves.next}
              disabled={moves.busy}
            >
              {moves.label}
              <ArrowRight aria-hidden="true" />
            </button>
          </span>
        </div>
      ) : view.canHost ? (
        <div className="cer-live-host">
          <span className="cer-live-host-text">
            <span className="cer-kicker">
              {view.host ? `${view.host.nickname} is hosting` : 'Nobody is hosting'}
            </span>
            <span className="cer-muted">Organizers and admins can take over.</span>
          </span>
          <button
            type="button"
            className="cer-live-back"
            onClick={moves.takeOver}
            disabled={moves.busy}
          >
            Take over hosting
          </button>
        </div>
      ) : view.host ? (
        <p className="cer-muted cer-live-hostline">{view.host.nickname} is hosting</p>
      ) : null}
      {moves.error ? (
        <p className="cer-error" role="alert">
          {moves.error}
        </p>
      ) : null}
      {tvRow}
    </>
  );
}

/** The award's step: the drumroll and nominees, the winner, or who voted for whom. */
function LiveStep({ view }: { view: CeremonyView }) {
  if (view.stage === 'drum') {
    return (
      <div className="cer-live-drum">
        <Drum className="cer-live-drum-icon" aria-hidden="true" />
        <span className="cer-live-huge">Drumroll…</span>
        <span className="cer-muted">{drumLine(view)}</span>
        <ul className="cer-live-noms" aria-label="Nominees">
          {view.nominees.map((n) => (
            <li key={n.id} className="cer-live-nom">
              {winnersTitle([n])}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  const winners = view.winners ?? [];
  if (view.stage === 'winner' || !view.result) {
    if (!winners.length) {
      return (
        <div className="cer-live-drum">
          <span className="cer-live-huge">No votes</span>
          <span className="cer-muted">Nobody voted in this one. No winner.</span>
        </div>
      );
    }
    const one = winners.length === 1 ? winners[0]! : null;
    return (
      <div className="cer-live-win">
        <span className="cer-live-and">
          <PartyPopper aria-hidden="true" />
          {one ? 'And the winner is…' : 'And the winners are…'}
        </span>
        <span className="cer-live-win-faces">
          {winners.map((w) => (
            <NomineeMark key={w.id} n={w} className="cer-lg" />
          ))}
        </span>
        <span className="cer-live-win-text">
          <span className="cer-live-win-name">{winnersTitle(winners)}</span>
          {one && nomineeLine(one) ? (
            <span className="cer-muted cer-live-win-for">{nomineeLine(one)}</span>
          ) : !one ? (
            <span className="cer-muted cer-live-win-for">Co-winners · a tie</span>
          ) : null}
        </span>
        <span className="cer-live-votes">
          <Trophy aria-hidden="true" />
          {votesText(view.winnerVotes ?? 0)}
        </span>
      </div>
    );
  }
  return (
    <div className="cer-live-ballots">
      <span className="cer-live-ballots-head">
        <span className="cer-live-ballots-title">Ballots revealed</span>
        <span className="cer-muted">Who voted for whom · {ballotsText(view.result.ballots)}</span>
      </span>
      <BallotList result={view.result} />
    </div>
  );
}
