// One category (mockup Prizes-Vote): its nominees as a radio group with their evidence, "Add
// evidence", "Add a nominee", and the viewer's vote (Save vote, Skip, Clear), stepping to the
// category before or after. People not going see it read-only; once the ceremony has revealed
// it, the result and its ballots show on top. On wide screens it sits beside the ballot.

import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Clock,
  ImageOff,
  Lock,
  MessageSquareQuote,
  Plus,
  Quote,
  SkipForward,
  X,
} from 'lucide-react';
import {
  kindsNote,
  nomineeTitle,
  timeLeft,
  type PrizeCategoryView,
  type PrizeEvidence,
  type PrizeMediaRef,
  type PrizeMessageRef,
  type PrizeNominee,
  type PrizeResult,
} from '@dg/shared/client';
import { errorMessage } from '../../api/client';
import { categoryChanged, prizesApi, usePrizeCategory } from '../../api/prizes';
import { Button, FormError, NavBar, cx } from '../../components/ui';
import { plural } from '../../lib/format';
import { useNow, useToast } from '../../session';
import { EvidenceSheet } from './EvidenceSheet';
import { NominateSheet } from './Nominate';
import {
  CategoryEmoji,
  ConfirmSheet,
  LoserTag,
  NomineeFace,
  PrizesFallback,
  Reigns,
  useRefetchAt,
  withTrip,
} from './parts';
import { clipLength, closeLabel, mineText, myPickText, nomineeSub, writtenLabel } from './text';

/**
 * One category. `embedded`: beside the ballot (no bar of its own, and its title is a level-2
 * heading under the ballot's).
 */
export function CategoryPanel({
  id,
  tripParam,
  embedded,
}: {
  id: string;
  tripParam?: string;
  embedded?: boolean;
}) {
  const query = usePrizeCategory(id);
  const cat = query.data;
  useRefetchAt([cat?.closesAt]);
  // Beside the ballot, stepping to another category (a ballot row, Previous or Next) moves focus
  // to its title, so screen readers say where they are; the first one shown leaves focus be.
  const [shownId, setShownId] = useState(id);
  const [moved, setMoved] = useState(false);
  if (id !== shownId) {
    setShownId(id);
    setMoved(true);
  }
  const back = { to: withTrip('/prizes', tripParam), label: 'Prizes' };
  if (!cat)
    return (
      <PrizesFallback
        error={query.error}
        tripParam={tripParam}
        back={embedded ? undefined : back}
      />
    );
  // The category's trip gives the pickers their trip and quotes their camp time.
  const trip = cat.trip;
  return (
    <>
      {embedded ? null : <NavBar back={back} title="Vote" heading={false} />}
      {/* A new category (stepping through) starts with its own pick and open sheets. */}
      <CategoryBody
        key={cat.category.id}
        cat={cat}
        trip={trip}
        tripParam={tripParam}
        embedded={embedded}
        focusTitle={embedded && moved}
      />
    </>
  );
}

type TripInfo = PrizeCategoryView['trip'];

function CategoryBody({
  cat,
  trip,
  tripParam,
  embedded,
  focusTitle,
}: {
  cat: PrizeCategoryView;
  trip: TripInfo | null;
  tripParam?: string;
  embedded?: boolean;
  focusTitle?: boolean;
}) {
  const now = useNow(30_000);
  const c = cat.category;
  const H = embedded ? 'h2' : 'h1';
  const tz = trip?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [nominating, setNominating] = useState(false);
  const [evidenceFor, setEvidenceFor] = useState<PrizeNominee | null>(null);
  const [removing, setRemoving] = useState<PrizeNominee | null>(null);
  const client = useQueryClient();
  const toast = useToast();
  const titleId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusTitle) titleRef.current?.focus({ preventScroll: true });
  }, [focusTitle]);
  const stepLink = (to: string) => withTrip(`/prizes/c/${to}`, tripParam);

  const remove = useMutation({
    mutationFn: (n: PrizeNominee) => prizesApi.removeNominee(n.id),
    onSuccess: (next) => {
      categoryChanged(client, next);
      setRemoving(null);
      toast('Nominee removed');
    },
  });
  const note = kindsNote(c.kinds);
  const voting = cat.phase === 'voting';

  return (
    <div className="pz-stack pz-category">
      <section aria-labelledby={titleId} className="pz-cat-head">
        <div className="pz-cat-top">
          <CategoryEmoji emoji={c.emoji} big />
          <div className="pz-cat-names">
            <span className="pz-eyebrow">
              Category {cat.index} of {cat.count}
            </span>
            <H id={titleId} ref={titleRef} tabIndex={-1} className="pz-cat-title">
              {c.name}
            </H>
          </div>
        </div>
        {c.description ? <p className="pz-cat-desc">{c.description}</p> : null}
        {note || c.loser || (c.crown && c.reigning.length) ? (
          <p className="pz-cat-meta">
            {c.loser ? <LoserTag /> : null}
            {c.crown ? <Reigns people={c.reigning} /> : null}
            {note ? <span>{note}</span> : null}
          </p>
        ) : null}
      </section>

      {cat.result ? <ResultCard result={cat.result} /> : null}

      <NomineeGroup
        cat={cat}
        tz={tz}
        now={now}
        canPickTrip={!!trip}
        onEvidence={setEvidenceFor}
        onRemove={(n) => {
          remove.reset();
          setRemoving(n);
        }}
        onNominate={() => setNominating(true)}
      />

      <p className="pz-footnote">
        <Lock size={14} aria-hidden="true" />
        <span>
          {cat.result
            ? 'Revealed at the ceremony, with every ballot.'
            : 'Your vote stays secret until the ceremony. Then every ballot is revealed with the results.'}
        </span>
      </p>

      <nav className="pz-steps" aria-label="Categories">
        {cat.prevId ? (
          <Link to={stepLink(cat.prevId)} className="btn btn-secondary btn-small">
            <ChevronLeft size={18} aria-hidden="true" />
            Previous category
          </Link>
        ) : (
          <span />
        )}
        {cat.nextId ? (
          <Link to={stepLink(cat.nextId)} className="btn btn-secondary btn-small">
            Next category
            <ChevronRight size={18} aria-hidden="true" />
          </Link>
        ) : null}
      </nav>

      {trip && voting ? (
        <>
          <NominateSheet
            open={nominating}
            onClose={() => setNominating(false)}
            category={c}
            tripId={trip.id}
            timeZone={tz}
          />
          <EvidenceSheet
            nominee={evidenceFor}
            onClose={() => setEvidenceFor(null)}
            tripId={trip.id}
            timeZone={tz}
          />
        </>
      ) : null}
      <ConfirmSheet
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title="Remove this nominee?"
        action="Remove nominee"
        danger
        busy={remove.isPending}
        error={remove.error ? errorMessage(remove.error) : null}
        onConfirm={() => removing && remove.mutate(removing)}
      >
        <p>
          {removing ? nomineeTitle(removing) : ''} comes off the ballot with its evidence. Anyone
          who voted for it gets an alert to vote again.
        </p>
      </ConfirmSheet>
    </div>
  );
}

function NomineeGroup({
  cat,
  tz,
  now,
  canPickTrip,
  onEvidence,
  onRemove,
  onNominate,
}: {
  cat: PrizeCategoryView;
  tz: string;
  now: number;
  canPickTrip: boolean;
  onEvidence: (n: PrizeNominee) => void;
  onRemove: (n: PrizeNominee) => void;
  onNominate: () => void;
}) {
  const client = useQueryClient();
  const c = cat.category;
  const headId = useId();
  const saved = c.myVote;
  const savedId = saved && saved !== 'skipped' ? saved.nomineeId : null;
  const [picked, setPicked] = useState<string | null>(savedId);
  // A vote saved elsewhere (another device) or cleared by the server (its nominee was removed)
  // shows here too.
  const [seen, setSeen] = useState(savedId);
  if (seen !== savedId) {
    setSeen(savedId);
    setPicked(savedId);
  }
  const [said, setSaid] = useState<string>('');
  // Saving, skipping or clearing swaps the button that was pressed for another control; focus
  // goes to the one that undoes it (Clear vote / Undo skip, or Skip this category after a clear)
  // instead of dropping to the top of the page.
  const stateRef = useRef<HTMLDivElement>(null);
  const clearRef = useRef<HTMLButtonElement>(null);
  const skipRef = useRef<HTMLButtonElement>(null);
  const focusAfter = useRef(false);
  useEffect(() => {
    if (!focusAfter.current) return;
    focusAfter.current = false;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    (clearRef.current ?? skipRef.current ?? stateRef.current)?.focus();
  }, [saved]);

  const vote = useMutation({
    mutationFn: (body: { nomineeId: string } | { skip: true } | { clear: true }) =>
      prizesApi.vote(c.id, body),
    onSuccess: (next, body) => {
      focusAfter.current = true;
      categoryChanged(client, next);
      // "Saved: …" and "Skipped" show in the live region themselves; clearing only brings the
      // button back, so it's said.
      setSaid('clear' in body ? 'Vote cleared' : '');
    },
  });

  const voting = cat.phase === 'voting';
  const canVote = cat.can.vote;
  const name = `pz-${c.id}`;

  return (
    <>
      <section className="pz-card" aria-labelledby={headId}>
        <div className="pz-card-head pz-card-head-row">
          <h2 id={headId} className="pz-card-title">
            {canVote ? 'Pick one' : 'Nominees'}
          </h2>
          {voting ? (
            <span className="pz-closes">
              <Clock size={14} aria-hidden="true" />
              Closes {closeLabel(cat.closesAt, tz, true)} · {timeLeft(cat.closesAt, now)}
            </span>
          ) : null}
        </div>
        {cat.nominees.length ? (
          <div role="radiogroup" aria-labelledby={headId} className="pz-noms">
            {cat.nominees.map((n) => (
              <NomineeItem
                key={n.id}
                n={n}
                name={name}
                tz={tz}
                checked={picked === n.id}
                disabled={!canVote || n.mine || vote.isPending}
                onPick={() => {
                  setPicked(n.id);
                  setSaid('');
                }}
                onEvidence={canPickTrip && n.can.addEvidence ? () => onEvidence(n) : null}
                onRemove={n.can.remove ? () => onRemove(n) : null}
              />
            ))}
          </div>
        ) : (
          <p className="pz-none">
            {cat.phase === 'setup' || cat.phase === 'none'
              ? 'Nominees open when voting does, on the trip’s first day.'
              : voting
                ? 'No nominees yet. Be the first.'
                : 'No nominees.'}
          </p>
        )}
        {cat.can.nominate && canPickTrip ? (
          <button type="button" className="pz-add" onClick={onNominate}>
            <span className="row-icon" aria-hidden="true">
              <Plus size={18} />
            </span>
            <span className="row-main">
              <span className="pz-add-title">Add a nominee</span>
              <span className="row-sub">Anyone going, until close · not yourself</span>
            </span>
            <ChevronRight size={16} className="row-chevron" aria-hidden="true" />
          </button>
        ) : null}
      </section>

      {canVote ? (
        <section aria-label="Your vote" className="pz-vote">
          <div aria-live="polite" className="pz-vote-state" ref={stateRef} tabIndex={-1}>
            {picked && picked === savedId ? (
              <p className="pz-vote-box pz-vote-saved">
                <CircleCheck size={20} aria-hidden="true" />
                Saved: {saved && saved !== 'skipped' ? saved.title : ''}
              </p>
            ) : saved === 'skipped' && !picked ? (
              <p className="pz-vote-box">
                <SkipForward size={20} aria-hidden="true" />
                Skipped this category
              </p>
            ) : (
              <Button
                className="pz-save"
                disabled={!picked}
                busy={vote.isPending && !!picked}
                onClick={() => picked && vote.mutate({ nomineeId: picked })}
              >
                Save vote
              </Button>
            )}
            <span className="visually-hidden">{said}</span>
          </div>
          <FormError message={vote.error ? errorMessage(vote.error) : null} />
          <div className="pz-vote-foot">
            <span className="pz-vote-until">Change it until {closeLabel(cat.closesAt, tz)}</span>
            <span className="pz-vote-actions">
              {saved !== null ? (
                <button
                  ref={clearRef}
                  type="button"
                  className="link-button"
                  disabled={vote.isPending}
                  onClick={() => vote.mutate({ clear: true })}
                >
                  {saved === 'skipped' ? 'Undo skip' : 'Clear vote'}
                </button>
              ) : null}
              {saved !== 'skipped' ? (
                <button
                  ref={skipRef}
                  type="button"
                  className="link-button"
                  disabled={vote.isPending}
                  onClick={() => {
                    setPicked(null);
                    vote.mutate({ skip: true });
                  }}
                >
                  Skip this category
                </button>
              ) : null}
            </span>
          </div>
        </section>
      ) : voting ? (
        <p className="pz-note">Only people going vote. You can still cheer.</p>
      ) : cat.phase !== 'setup' && cat.phase !== 'none' && !cat.result ? (
        <p className="pz-note">Voting has closed. {myPickText(c)}.</p>
      ) : null}
    </>
  );
}

function NomineeItem({
  n,
  name,
  tz,
  checked,
  disabled,
  onPick,
  onEvidence,
  onRemove,
}: {
  n: PrizeNominee;
  name: string;
  tz: string;
  checked: boolean;
  disabled: boolean;
  onPick: () => void;
  onEvidence: (() => void) | null;
  onRemove: (() => void) | null;
}) {
  const title = nomineeTitle(n);
  const sub = nomineeSub(n);
  const mine = n.mine ? mineText(n.kind) : null;
  const label = mine
    ? `${title}${n.forText ? `, ${n.forText}` : ''}. ${mine.strong} ${mine.rest}`
    : undefined;
  return (
    <div className={cx('pz-nom', n.mine && 'is-mine')}>
      <label className="pz-nom-pick">
        <input
          type="radio"
          name={name}
          value={n.id}
          checked={checked}
          disabled={disabled}
          aria-label={label}
          onChange={onPick}
        />
        <span className="pz-radio" aria-hidden="true">
          {checked ? <Check size={14} strokeWidth={3} /> : null}
        </span>
        <NomineeFace n={n} />
        <span className="pz-nom-main">
          <span className="pz-nom-title">{title}</span>
          {sub ? <span className="pz-nom-sub">{sub}</span> : null}
        </span>
      </label>
      <div className="pz-nom-more">
        {n.kind === 'media' && n.media ? <MediaLine m={n.media} big /> : null}
        {n.kind === 'message' && n.message ? <QuoteLine m={n.message} tz={tz} /> : null}
        {n.evidence.length ? (
          <ul className="pz-evidence" aria-label={`Evidence for ${title}`}>
            {n.evidence.map((e) => (
              <EvidenceItem key={e.id} e={e} tz={tz} nominee={title} />
            ))}
          </ul>
        ) : null}
        {mine ? (
          <p className="pz-mine">
            <strong>{mine.strong}</strong> {mine.rest} Added by {n.addedBy.nickname}.
          </p>
        ) : null}
        {onEvidence || onRemove ? (
          <div className="pz-nom-actions">
            {onRemove ? (
              <button
                type="button"
                className="pz-text-button pz-text-quiet"
                onClick={onRemove}
                aria-label={`Remove nominee ${title}`}
              >
                <X size={16} aria-hidden="true" />
                Remove
              </button>
            ) : null}
            {onEvidence ? (
              <button
                type="button"
                className="pz-text-button"
                onClick={onEvidence}
                aria-label={`Add evidence for ${title}`}
              >
                <Plus size={16} aria-hidden="true" />
                Add evidence
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** A photo or video (the nominee itself, or evidence), opening it in Media. */
function MediaLine({ m, big, by }: { m: PrizeMediaRef; big?: boolean; by?: string }) {
  const what = m.type === 'video' ? 'Video' : 'Photo';
  if (!m.thumb) {
    return (
      <span className="pz-media">
        <span className="pz-media-thumb pz-media-gone" aria-hidden="true">
          <ImageOff size={18} />
        </span>
        <span className="pz-media-text">
          <span className="pz-media-title">{what} unavailable</span>
        </span>
      </span>
    );
  }
  return (
    <Link
      to={`/media/item/${encodeURIComponent(m.id)}`}
      className={cx('pz-media', big && 'is-big')}
    >
      <span className="pz-media-frame">
        <img className="pz-media-thumb" src={m.thumb} alt="" loading="lazy" />
        {m.type === 'video' ? (
          <span className="pz-media-len">{clipLength(m.durationMs)}</span>
        ) : null}
      </span>
      <span className="pz-media-text">
        <span className="pz-media-title">{m.caption || what}</span>
        <span className="pz-media-sub">
          Media · {m.uploader.nickname}
          {by ? ` · added by ${by}` : ''}
        </span>
      </span>
    </Link>
  );
}

/** A quoted chat message: “Tacos at 6…”, then "Chef in chat · Fri 1:15 PM". */
function QuoteLine({ m, tz, by }: { m: PrizeMessageRef; tz: string; by?: string }) {
  if (m.unavailable || !m.text) {
    return (
      <p className="pz-quote pz-quote-gone">
        <MessageSquareQuote size={16} aria-hidden="true" />
        <span>Message removed</span>
      </p>
    );
  }
  return (
    <div className="pz-quote-wrap">
      <p className="pz-quote">
        <Quote size={14} aria-hidden="true" />
        <span>“{m.text}”</span>
      </p>
      <span className="pz-quote-by">
        {m.author.nickname} in chat · {writtenLabel(m.writtenAt, tz)}
        {m.note ? ` · ${m.note}` : ''}
        {by ? ` · added by ${by}` : ''}
      </span>
    </div>
  );
}

function EvidenceItem({ e, tz, nominee }: { e: PrizeEvidence; tz: string; nominee: string }) {
  const client = useQueryClient();
  const toast = useToast();
  const remove = useMutation({
    mutationFn: () => prizesApi.removeEvidence(e.id),
    onSuccess: (next) => {
      categoryChanged(client, next);
      toast('Evidence removed');
    },
    onError: (err) => toast(errorMessage(err)),
  });
  return (
    <li className="pz-ev">
      <div className="pz-ev-main">
        {e.kind === 'media' ? (
          e.media ? (
            <MediaLine m={e.media} by={e.by.nickname} />
          ) : (
            <span className="pz-quote-by">Photo unavailable</span>
          )
        ) : e.kind === 'message' ? (
          e.message ? (
            <QuoteLine m={e.message} tz={tz} by={e.by.nickname} />
          ) : (
            <span className="pz-quote-by">Message removed</span>
          )
        ) : (
          <div className="pz-quote-wrap">
            <p className="pz-quote">
              <Quote size={14} aria-hidden="true" />
              <span>“{e.body}”</span>
            </p>
            <span className="pz-quote-by">Reason from {e.by.nickname}</span>
          </div>
        )}
      </div>
      {e.canRemove ? (
        <button
          type="button"
          className="icon-button pz-ev-remove"
          aria-label={`Remove this evidence for ${nominee}`}
          disabled={remove.isPending}
          onClick={() => remove.mutate()}
        >
          <X size={16} aria-hidden="true" />
        </button>
      ) : null}
    </li>
  );
}

/** A revealed category: the winners, then each nominee's votes and who cast them. */
function ResultCard({ result }: { result: PrizeResult }) {
  const top = result.rows[0]?.votes ?? 0;
  return (
    <section className="pz-card pz-result" aria-label="Result">
      <p className="pz-eyebrow">{result.winners.length > 1 ? 'Co-winners' : 'Winner'}</p>
      <p className="pz-result-winner">
        {result.winners.length
          ? result.winners.map((w) => nomineeTitle(w)).join(' and ')
          : result.rows.length
            ? 'No votes'
            : 'No nominees'}
      </p>
      <p className="pz-card-sub">
        {result.winners.length ? `${plural(top, 'vote')} · ` : ''}
        {result.note || plural(result.ballots, 'ballot')}
      </p>
      {result.rows.length ? (
        <ul className="pz-tally">
          {result.rows.map((r) => (
            <li key={r.nominee.id}>
              <span className="pz-tally-name">{nomineeTitle(r.nominee)}</span>
              <span className="pz-tally-votes">{plural(r.votes, 'vote')}</span>
              {r.voters.length ? (
                <span className="pz-tally-who">{r.voters.map((p) => p.nickname).join(', ')}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {result.skipped.length ? (
        <p className="pz-card-sub">Skipped: {result.skipped.map((p) => p.nickname).join(', ')}</p>
      ) : null}
    </section>
  );
}
