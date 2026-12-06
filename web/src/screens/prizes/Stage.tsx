// The ceremony on a big screen (mockup Ceremony-TV, 1920×1080): presenter mode (/prizes/present)
// and the TV (/tv) both show it; only presenter mode's host gets the controls. Dark whatever the
// theme, huge type that scales with the screen (1280×720 to 1920×1080 and beyond), and a plain
// column on a phone. Pieces the phone's follow-along (Live.tsx) shares live here too: faces, the
// progress dots, the screen-reader announcement and the ballots.

import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Drum,
  ImageOff,
  MessageSquareQuote,
  PartyPopper,
  Smartphone,
  Sparkles,
  Trophy,
} from 'lucide-react';
import {
  initials,
  nomineeTitle,
  type CeremonyView,
  type PersonLite,
  type PrizeNominee,
  type PrizeResult,
} from '@dg/shared/client';
import { errorMessage } from '../../api/client';
import { ceremonyApi, ceremonyChanged } from '../../api/ceremony';
import { prizesApi } from '../../api/prizes';
import { cx } from '../../components/ui';
import { useNow } from '../../session';
import {
  STAGES,
  announcement,
  ballotsText,
  canGoBack,
  hostAction,
  drumLine,
  noCeremonyComing,
  nomineeLine,
  presenterNextLabel,
  votesText,
  winnersTitle,
} from './ceremonyText';

// ---- Driving it ----

/**
 * The host's moves (and an organizer's start and take-over), for the phone and presenter mode.
 * `asked`: the ?trip= the screen asked with, so the answer lands where the screen reads it.
 */
export function useCeremonyMoves(view: CeremonyView | undefined, asked: string | undefined) {
  const client = useQueryClient();
  const tripId = view?.trip.id ?? asked ?? '';
  const done = (next: CeremonyView) => ceremonyChanged(client, next, asked);
  const step = useMutation({
    mutationFn: (action: 'next' | 'back' | 'finish') => ceremonyApi.step(tripId, action),
    onSuccess: done,
  });
  const takeOver = useMutation({ mutationFn: () => ceremonyApi.takeOver(tripId), onSuccess: done });
  const start = useMutation({ mutationFn: () => prizesApi.startCeremony(tripId), onSuccess: done });
  const busy = step.isPending || takeOver.isPending || start.isPending;
  const failed = step.error ?? takeOver.error ?? start.error;
  const action = view ? hostAction(view) : null;
  const fresh = () => [step, takeOver, start].forEach((m) => m.error && m.reset());
  return {
    busy,
    error: failed ? errorMessage(failed) : null,
    next: () => {
      if (busy || !action) return;
      fresh();
      step.mutate(action.action);
    },
    back: () => {
      if (busy || !view || !canGoBack(view)) return;
      fresh();
      step.mutate('back');
    },
    takeOver: () => {
      fresh();
      takeOver.mutate();
    },
    start: () => {
      fresh();
      start.mutate();
    },
    label: action?.label ?? '',
  };
}

// ---- Shared pieces ----

/** A person's initials (or photo) on their colour, sized by CSS (`cer-av` and a size class). */
export function Face({ person, className }: { person: PersonLite; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (ref.current) ref.current.style.background = person.color;
  }, [person.color]);
  return (
    <span ref={ref} className={cx('cer-av', className)} aria-hidden="true">
      {person.avatarUrl ? (
        <img src={person.avatarUrl} alt="" />
      ) : (
        initials(person.firstName, person.lastName)
      )}
    </span>
  );
}

/** A nominee's face: overlapping avatars, a photo, or a mark for write-ins and quotes. */
export function NomineeMark({ n, className }: { n: PrizeNominee; className?: string }) {
  if (n.kind === 'media') {
    return n.media?.thumb ? (
      <img className={cx('cer-thumb', className)} src={n.media.thumb} alt="" />
    ) : (
      <span className={cx('cer-mark', className)} aria-hidden="true">
        <ImageOff />
      </span>
    );
  }
  if (n.kind === 'writein' || !n.people.length) {
    return (
      <span className={cx('cer-mark', className)} aria-hidden="true">
        {n.kind === 'message' ? <MessageSquareQuote /> : <Sparkles />}
      </span>
    );
  }
  return (
    <span className={cx('cer-faces', className)} aria-hidden="true">
      {n.people.slice(0, 4).map((p) => (
        <Face key={p.id} person={p} />
      ))}
    </span>
  );
}

/** One dot per award, the current one long. */
export function AwardDots({ award, awards }: { award: number; awards: number }) {
  if (awards < 2 || awards > 30) return null;
  return (
    <span className="cer-dots" aria-hidden="true">
      {Array.from({ length: awards }, (_, i) => (
        <span key={i} className={cx('cer-dot', i + 1 === award && 'is-on')} />
      ))}
    </span>
  );
}

/** What screen readers hear as each step comes up. */
export function Announcer({ view }: { view: CeremonyView }) {
  return (
    <p className="visually-hidden" aria-live="polite" aria-atomic="true">
      {announcement(view)}
    </p>
  );
}

/** Who voted for whom: each nominee's votes and voters, then the skips. */
export function BallotList({
  result,
  big,
}: {
  result: PrizeResult;
  /** The TV's cards with avatars; the phone's compact list otherwise. */
  big?: boolean;
}) {
  const winners = new Set(result.winners.map((w) => w.id));
  return (
    <ul className={cx('cer-ballots', big && 'cer-ballots-big')}>
      {result.rows.map(({ nominee, votes, voters }) => (
        <li key={nominee.id} className={cx('cer-ballot', winners.has(nominee.id) && 'is-win')}>
          <span className="cer-ballot-head">
            {winners.has(nominee.id) ? (
              <Trophy className="cer-ballot-icon" aria-label="Winner" />
            ) : null}
            <span className="cer-ballot-name">{nomineeTitle(nominee)}</span>
            <span className="cer-ballot-n" aria-label={votesText(votes)}>
              {votes}
            </span>
          </span>
          <Voters people={voters} big={big} />
        </li>
      ))}
      {result.skipped.length ? (
        <li className="cer-ballot is-skip">
          <span className="cer-ballot-head">
            <span className="cer-ballot-name">Skipped</span>
            <span className="cer-ballot-n" aria-label={`${result.skipped.length} skipped`}>
              {result.skipped.length}
            </span>
          </span>
          <Voters people={result.skipped} big={big} />
        </li>
      ) : null}
    </ul>
  );
}

function Voters({ people, big }: { people: PersonLite[]; big?: boolean }) {
  if (!people.length) return <span className="cer-voters cer-none">No votes</span>;
  if (!big) {
    return <span className="cer-voters">{people.map((p) => p.nickname).join(', ')}</span>;
  }
  return (
    <span className="cer-voters cer-voters-big">
      {people.map((p) => (
        <span key={p.id} className="cer-voter">
          <Face person={p} />
          <span>{p.nickname}</span>
        </span>
      ))}
    </span>
  );
}

// ---- The big screen ----

export interface StageControls {
  next: { label: string; onClick: () => void };
  back: { onClick: () => void; disabled: boolean };
  busy: boolean;
  error: string | null;
}

/**
 * The ceremony full screen. `controls`: the host's buttons (presenter mode only); `exit`: the
 * way out (presenter mode's "Exit presenter mode", the TV's "Use another code"); `waiting`:
 * what shows before the ceremony starts (presenter mode adds the host's Start).
 */
export function Stage({
  view,
  controls,
  exit,
  waiting,
}: {
  view: CeremonyView;
  controls?: StageControls | null;
  exit?: ReactNode;
  waiting?: ReactNode;
}) {
  const now = useNow();
  const live = view.status === 'live';
  const cat = live ? view.category : null;
  return (
    <div className="cer-dark cer-tv">
      <Announcer view={view} />
      <header className="cer-tv-head">
        <div className="cer-tv-brand">
          <Trophy className="cer-tv-brand-icon" aria-hidden="true" />
          <span className="cer-tv-brand-title">Desert Olympics {view.trip.year}</span>
          <span className="cer-tv-brand-sub">{view.trip.name} · the ceremony</span>
        </div>
        {cat ? (
          <div className="cer-tv-award">
            <span>
              Award {view.award} of {view.awards}
            </span>
            <AwardDots award={view.award} awards={view.awards} />
          </div>
        ) : null}
      </header>

      {cat ? (
        <StageAward view={view} />
      ) : (
        <div className="cer-tv-rest">
          {view.status === 'done' ? (
            <>
              <PartyPopper className="cer-tv-rest-icon" aria-hidden="true" />
              <h1 className="cer-tv-rest-title">That’s a wrap</h1>
              <p className="cer-tv-rest-sub">
                The {view.trip.year} winners are in. Every ballot is in the Hall of Fame.
              </p>
            </>
          ) : live ? (
            <>
              <Trophy className="cer-tv-rest-icon" aria-hidden="true" />
              <h1 className="cer-tv-rest-title">No awards to present</h1>
              <p className="cer-tv-rest-sub">Nobody added a nominee. Next year, then.</p>
            </>
          ) : noCeremonyComing(view, now) ? (
            <>
              <Trophy className="cer-tv-rest-icon" aria-hidden="true" />
              <h1 className="cer-tv-rest-title">No nominees this time, so no ceremony</h1>
              <p className="cer-tv-rest-sub">Voting has closed, and nobody added a nominee.</p>
            </>
          ) : (
            <>
              <Drum className="cer-tv-rest-icon" aria-hidden="true" />
              <h1 className="cer-tv-rest-title">The ceremony starts soon</h1>
              <p className="cer-tv-rest-sub">Grab a seat. The host starts it from a phone.</p>
              {waiting}
            </>
          )}
        </div>
      )}

      <footer className="cer-tv-foot">
        <span className="cer-tv-follow">
          <Smartphone aria-hidden="true" />
          Everyone’s phones follow along live
        </span>
        <div className="cer-tv-foot-right">
          {cat ? (
            <span className="cer-chips" aria-hidden="true">
              {STAGES.map((s) => (
                <span key={s.stage} className={cx('cer-chip', view.stage === s.stage && 'is-on')}>
                  {s.label}
                </span>
              ))}
            </span>
          ) : null}
          {controls ? (
            <>
              {controls.error ? (
                <span className="cer-tv-error" role="alert">
                  {controls.error}
                </span>
              ) : null}
              <button
                type="button"
                className="cer-tv-btn"
                onClick={controls.back.onClick}
                disabled={controls.back.disabled || controls.busy}
                aria-label="Back a step"
              >
                <ArrowLeft aria-hidden="true" />
                Back
              </button>
              <button
                type="button"
                className="cer-tv-btn cer-tv-next"
                onClick={controls.next.onClick}
                disabled={controls.busy}
                aria-label={
                  cat ? presenterNextLabel(view) : `Host: press for next, ${controls.next.label}`
                }
              >
                Host: press
                <kbd aria-hidden="true">→</kbd>
                for next
              </button>
            </>
          ) : null}
          {exit}
        </div>
      </footer>
    </div>
  );
}

function StageAward({ view }: { view: CeremonyView }) {
  const cat = view.category!;
  const winners = view.winners ?? [];
  const showWinner = view.stage !== 'drum';
  return (
    <>
      <section className="cer-tv-cat" aria-labelledby="cer-tv-cat-name">
        <span className="cer-tv-emoji" aria-hidden="true">
          {cat.emoji}
        </span>
        <div className="cer-tv-cat-text">
          <span className="cer-kicker">
            Now presenting{cat.loser ? <span className="cer-tag">Loser award</span> : null}
          </span>
          <h1 id="cer-tv-cat-name" className="cer-tv-cat-name">
            {cat.name}
          </h1>
          {cat.description ? <p className="cer-tv-cat-desc">{cat.description}</p> : null}
        </div>
      </section>

      <div className="cer-tv-main">
        {!showWinner ? (
          <div className="cer-tv-drum">
            <Drum className="cer-tv-drum-icon" aria-hidden="true" />
            <div className="cer-tv-drum-text">
              <span className="cer-tv-huge">Drumroll…</span>
              <span className="cer-tv-sub">{drumLine(view)}</span>
            </div>
          </div>
        ) : winners.length ? (
          <div className="cer-tv-win">
            <span className="cer-tv-win-faces">
              {winners.map((w) => (
                <NomineeMark key={w.id} n={w} className="cer-xl" />
              ))}
            </span>
            <div className="cer-tv-win-text">
              <span className="cer-tv-and">
                <PartyPopper aria-hidden="true" />
                {winners.length > 1 ? 'And the winners are…' : 'And the winner is…'}
              </span>
              <span className="cer-tv-huge">{winnersTitle(winners)}</span>
              {winners.length === 1 && nomineeLine(winners[0]!) ? (
                <span className="cer-tv-win-for">{nomineeLine(winners[0]!)}</span>
              ) : winners.length > 1 ? (
                <span className="cer-tv-win-for">Co-winners · a tie</span>
              ) : null}
            </div>
            <span className="cer-tv-votes">
              <Trophy aria-hidden="true" />
              <span>{votesText(view.winnerVotes ?? 0)}</span>
            </span>
          </div>
        ) : (
          <div className="cer-tv-drum-text">
            <span className="cer-tv-huge">No votes</span>
            <span className="cer-tv-sub">Nobody voted in this one. No winner.</span>
          </div>
        )}
      </div>

      <section className="cer-tv-band" aria-labelledby="cer-tv-band-h">
        {view.stage === 'drum' ? (
          <>
            <div className="cer-tv-band-head">
              <h2 id="cer-tv-band-h">The nominees</h2>
              <span>The ballots are revealed right after the winner</span>
            </div>
            <ul className="cer-tv-noms">
              {view.nominees.map((n) => (
                <li key={n.id} className="cer-tv-nom">
                  <NomineeMark n={n} className="cer-md" />
                  <span className="cer-tv-nom-name">{nomineeTitle(n)}</span>
                  {nomineeLine(n) ? <span className="cer-tv-nom-for">{nomineeLine(n)}</span> : null}
                </li>
              ))}
            </ul>
          </>
        ) : view.stage === 'winner' || !view.result ? (
          <div className="cer-tv-next-hint">
            <h2 id="cer-tv-band-h">Next: the ballots, so everyone sees who voted for whom</h2>
          </div>
        ) : (
          <>
            <div className="cer-tv-band-head">
              <h2 id="cer-tv-band-h">Ballots revealed</h2>
              <span>Who voted for whom · {ballotsText(view.result.ballots)} · no self-votes</span>
            </div>
            <BallotList result={view.result} big />
          </>
        )}
      </section>
    </>
  );
}
