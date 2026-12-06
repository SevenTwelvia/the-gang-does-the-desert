// The Hall of Fame (/prizes/hall?trip=; mockup Hall-of-Fame): every revealed year (newest first,
// or the trip asked for), its winners in ceremony order with co-winners together, loser awards
// tagged, the winning photo (opening Media's viewer) and quote; each row opens to its ballots.
// Then the all-time leaderboard: the top five, "Show all", the reigning crown, each row opening
// that person's profile. A centered column on wide screens.

import { useId, useState } from 'react';
import { Link } from 'react-router';
import { ChevronDown, Crown, Trophy } from 'lucide-react';
import type { HallYear, LeaderboardRow, PrizeResult } from '@dg/shared/client';
import { useHallOfFame } from '../../api/ceremony';
import { Avatar } from '../../components/art';
import { Banner, NavBar, Segmented, Spinner, cx } from '../../components/ui';
import {
  ballotsLine,
  initialYear,
  leaderSummary,
  leaderboardRows,
  reignLabel,
  resultNote,
  resultQuote,
  resultTitle,
  revealedDay,
  yearLabel,
} from './ceremonyText';
import { BallotList } from './Stage';
import { CategoryEmoji, Faces, LoserTag, useTripParam, withTrip } from './parts';

export function HallOfFame() {
  const asked = useTripParam();
  const query = useHallOfFame();
  const hall = query.data;
  const [picked, setPicked] = useState<string | null>(null);
  const back = { to: withTrip('/prizes', asked), label: 'Prizes' };

  if (!hall) {
    return (
      <div className="page cer-hall">
        <NavBar back={back} title="Hall of Fame" />
        {query.error ? (
          <Banner tone="warning" title="Couldn’t load the Hall of Fame">
            <p>Check your connection, then try again.</p>
          </Banner>
        ) : (
          <Spinner label="Loading the Hall of Fame" />
        )}
      </div>
    );
  }

  const current = picked ?? initialYear(hall.years, asked);
  const year = hall.years.find((y) => y.trip.id === current) ?? hall.years[0];
  return (
    <div className="page cer-hall">
      <NavBar back={back} title="Hall of Fame" />
      {!year ? (
        <div className="empty pz-empty">
          <Trophy size={32} aria-hidden="true" className="muted" />
          <p className="pz-empty-title">No winners yet</p>
          <p className="muted">
            The Hall of Fame fills up after the first ceremony. Plenty of time to start a rivalry.
          </p>
        </div>
      ) : (
        <>
          {hall.years.length > 1 ? (
            <Segmented
              label="Year"
              value={year.trip.id}
              options={hall.years.map((y) => ({ value: y.trip.id, label: yearLabel(y) }))}
              onChange={setPicked}
            />
          ) : null}
          <Year key={year.trip.id} year={year} />
          <Leaderboard rows={hall.leaderboard} since={hall.since} />
        </>
      )}
    </div>
  );
}

function Year({ year }: { year: HallYear }) {
  const day = revealedDay(year);
  return (
    <section className="cer-hall-card" aria-label={`${year.trip.year} winners, ${day}`}>
      <div className="cer-hall-head">
        <h2 className="cer-hall-title">{year.trip.year} winners</h2>
        <span className="cer-hall-sub">
          {year.trip.name} · revealed {day}
        </span>
      </div>
      {year.results.length ? (
        <ul className="cer-hall-rows">
          {year.results.map((r) => (
            <HallRow key={r.categoryId} r={r} revealed={day} />
          ))}
        </ul>
      ) : (
        <p className="muted">No categories that year.</p>
      )}
    </section>
  );
}

function HallRow({ r, revealed }: { r: PrizeResult; revealed: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const note = resultNote(r);
  const quote = resultQuote(r);
  const photo = r.winners.length === 1 ? r.winners[0]!.media : null;
  const people = r.winners.flatMap((w) => (w.kind === 'writein' ? [] : w.people));
  const expandable = r.rows.length > 0;
  const main = (
    <>
      <span className="cer-hall-emoji">
        <CategoryEmoji emoji={r.emoji} />
      </span>
      <span className="cer-hall-main">
        <span className="cer-hall-cat">
          <span>{r.name}</span>
          {r.loser ? <LoserTag /> : null}
        </span>
        <span className="cer-hall-win">
          {resultTitle(r)}
          {note ? <span className="cer-hall-note"> · {note}</span> : null}
        </span>
        {quote ? <span className="cer-hall-quote">{quote}</span> : null}
      </span>
      {!photo && people.length ? <Faces people={people} size={28} /> : null}
    </>
  );
  return (
    <li className="cer-hall-row">
      <div className="cer-hall-line">
        {expandable ? (
          <button
            type="button"
            className="cer-hall-toggle"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen((o) => !o)}
          >
            {main}
            <ChevronDown
              size={16}
              className={cx('cer-hall-chev', open && 'is-open')}
              aria-hidden="true"
            />
          </button>
        ) : (
          <div className="cer-hall-toggle">{main}</div>
        )}
        {photo ? (
          photo.thumb ? (
            <Link
              to={`/media/item/${encodeURIComponent(photo.id)}`}
              className="cer-hall-photo"
              aria-label={`Open the photo${photo.caption ? `: ${photo.caption}` : ''}`}
            >
              <img src={photo.thumb} alt="" loading="lazy" />
            </Link>
          ) : (
            <span className="cer-hall-photo cer-hall-gone">Photo unavailable</span>
          )
        ) : null}
      </div>
      {expandable ? (
        <div id={id} hidden={!open} className="cer-hall-ballots">
          <BallotList result={r} />
          <p className="cer-hall-foot">{ballotsLine(r, revealed)}</p>
        </div>
      ) : null}
    </li>
  );
}

function Leaderboard({ rows, since }: { rows: LeaderboardRow[]; since: number | null }) {
  const [all, setAll] = useState(false);
  if (!rows.length) return null;
  const shown = leaderboardRows(rows, all);
  return (
    <section className="cer-hall-card" aria-labelledby="cer-lb">
      <div className="cer-hall-head">
        <div className="cer-hall-head-row">
          <h2 id="cer-lb" className="cer-hall-title">
            All-time leaderboard
          </h2>
          {since ? <span className="cer-hall-sub">since {since}</span> : null}
        </div>
        <p className="cer-hall-sub">Loser awards count too. Team wins and ties: one each.</p>
      </div>
      <ul className="cer-hall-rows">
        {shown.map((row) => {
          const crown = reignLabel(row);
          return (
            <li key={row.person.id}>
              <Link to={`/people/${encodeURIComponent(row.person.id)}`} className="cer-lb-row">
                <Avatar person={row.person} size={28} />
                <span className="cer-hall-main">
                  <span className="cer-lb-name">
                    {row.person.nickname}
                    {crown ? (
                      <span role="img" aria-label={crown} className="cer-lb-crown">
                        <Crown size={16} aria-hidden="true" />
                      </span>
                    ) : null}
                  </span>
                  <span className="cer-hall-sub">{leaderSummary(row)}</span>
                </span>
                <span
                  className="cer-lb-wins"
                  aria-label={`${row.wins} ${row.wins === 1 ? 'win' : 'wins'}`}
                >
                  {row.wins}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      {rows.length > 5 ? (
        <button
          type="button"
          className="link-button cer-hall-more"
          onClick={() => setAll((a) => !a)}
        >
          {all ? 'Show the top 5' : `Show all ${rows.length}`}
        </button>
      ) : null}
    </section>
  );
}
