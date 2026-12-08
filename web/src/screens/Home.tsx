import { useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  addDays,
  dateRange,
  dayLabel,
  formatMiles,
  formatDuration,
  todayIn,
  tripDates,
  weekdayShort,
  type AppNotification,
  type HomeData,
  type HomeMedia,
  type HomePrizes,
  type RoutePreview,
  type Trip,
  type WeatherReport,
} from '@dg/shared/client';
import {
  BellRing,
  CalendarPlus,
  Car,
  ChevronRight,
  CloudUpload,
  Moon,
  Pencil,
  ShieldCheck,
  SquarePlus,
  UserPlus,
  X,
} from 'lucide-react';
import { api, errorMessage } from '../api/client';
import {
  keys,
  useAccountAlerts,
  useHome,
  useMoneyAlerts,
  usePeople,
  useWeather,
} from '../api/queries';
import { LinkAlertCard } from '../components/AlertCard';
import { Avatar } from '../components/art';
import { Banner, Button, ButtonLink, RowLink, Section, Spinner, cx } from '../components/ui';
import { alertText, isAccountAlert, moneyAlertCards } from '../lib/alerts';
import { campTime, deg, formatSpan, listNames, plural } from '../lib/format';
import { useMediaQueue } from '../lib/mediaQueue';
import { isIOS, isPhoneOrTablet, isStandalone } from '../lib/platform';
import { readSaved } from '../lib/saved';
import { useMe, useNow } from '../session';
import { useWide } from './chat/ui';
import { ChatCard, ChatTile, LiveLocations } from './HomeChat';
import { CeremonyLive, HomeWinners, VoteTile, votingTile } from './HomePrizes';
import { MediaTileLink, tileLabel } from './media/Tile';
import { photoAwards } from './prizes/elsewhere';
import { bestOfList } from './media/timeline';
import { UploadDropCard } from './media/uploadCard';
import { MoneyCard } from './money/HomeCard';
import { usePushControls } from './pushControls';
import { roleLine } from './shared';
import {
  AlertBanners,
  ForecastStrip,
  OfflineNote,
  PastTripCard,
  RsvpCard,
  TripCover,
  WEATHER_CREDIT,
  tripYear,
  weatherLine,
} from './trip/parts';

const INSTALL_DISMISSED = 'dg-install-dismissed';

function readDismissed(): boolean {
  try {
    return localStorage.getItem(INSTALL_DISMISSED) === '1';
  } catch {
    return false;
  }
}

/** An alert about the viewer's account: it stays on Home until they tap the X. */
function AlertCard({ n, now, onDone }: { n: AppNotification; now: number; onDone: () => void }) {
  const { title, body } = alertText(n, now);
  return (
    <Banner
      tone="warning"
      title={title}
      action={
        <button type="button" className="icon-button" onClick={onDone} aria-label="Dismiss">
          <X size={20} aria-hidden="true" />
        </button>
      }
    >
      {body}
    </Banner>
  );
}

function organizedBy(trip: Trip): string {
  const names = trip.organizers.map((o) => o.nickname);
  return names.length ? `organized by ${listNames(names).replace(' and ', ' & ')}` : '';
}

/** The headline over the cover photo, by mode. */
function CoverText({ home, now }: { home: HomeData; now: number }) {
  const me = useMe();
  const trip = home.current;
  if (!trip || home.mode === 'none') {
    return (
      <>
        <h1 className="title">Hi, {me.nickname}</h1>
        <p className="callout">The next trip shows here once it’s created.</p>
      </>
    );
  }
  if (home.mode === 'during') {
    const day = trip.dayNumber ?? 1;
    const nights = trip.dayCount - day;
    return (
      <>
        <p className="cover-eyebrow">
          {tripYear(trip)} · {trip.name}
        </p>
        <h1 className="large-title">
          Day {day} of {trip.dayCount}
        </h1>
        <p className="callout">
          {nights > 0 ? `${plural(nights, 'night')} to go` : 'Last day. Drive safe.'}
        </p>
        <DayStrip trip={trip} now={now} />
      </>
    );
  }
  if (home.mode === 'after') {
    const awards = home.prizes?.results?.filter((r) => r.winners.length > 0).length ?? 0;
    return (
      <>
        <p className="cover-eyebrow">
          {tripYear(trip)} · {trip.name}
        </p>
        <h1 className="large-title">That’s a wrap</h1>
        <p className="callout">{tripDates(trip.startDate, trip.endDate, { year: true })}</p>
        <p className="footnote">
          {trip.rsvp.going.length} went
          {home.media?.count ? ` · ${photosAndVideos(home.media.count)}` : ''}
          {awards ? ` · ${plural(awards, 'award')}` : ''}
        </p>
      </>
    );
  }
  const days = Math.max(
    0,
    Math.round(
      (Date.parse(`${trip.startDate}T00:00:00Z`) -
        Date.parse(`${todayIn(trip.timeZone, now)}T00:00:00Z`)) /
        86_400_000,
    ),
  );
  return (
    <>
      <p className="cover-eyebrow">{tripYear(trip)} trip</p>
      <h1 className="large-title">{trip.name}</h1>
      <p className="title">
        {days === 1 ? 'Tomorrow' : days === 0 ? 'Today' : `${days} days to go`}
      </p>
      <p className="footnote">
        {tripDates(trip.startDate, trip.endDate)}
        {organizedBy(trip) ? ` · ${organizedBy(trip)}` : ''}
      </p>
      {trip.canEdit ? (
        <Link to={`/trips/${trip.id}/setup`} className="cover-chip">
          <Pencil size={16} aria-hidden="true" /> Edit trip
        </Link>
      ) : null}
    </>
  );
}

/** Thu 27 · Fri 28 (today) · Sat 29 · Sun 30. */
function DayStrip({ trip, now }: { trip: Trip; now: number }) {
  const today = todayIn(trip.timeZone, now);
  const days = dateRange(trip.startDate, trip.endDate);
  const label = days
    .map((d) =>
      d < today
        ? `${weekdayShort(d)} done`
        : d === today
          ? `today is ${dayLabel(d)}`
          : weekdayShort(d),
    )
    .join(', ');
  return (
    <ol className="day-strip" aria-label={`Day ${trip.dayNumber} of ${trip.dayCount}: ${label}`}>
      {days.map((d) => (
        <li
          key={d}
          className={cx(d < today && 'is-done', d === today && 'is-today')}
          aria-hidden="true"
        >
          {weekdayShort(d)} {Number(d.slice(8))}
          {d === today ? ' · today' : ''}
        </li>
      ))}
    </ol>
  );
}

/** The forecast card, or why there isn't one yet. */
function TripForecast({ trip }: { trip: Trip }) {
  const weather = useWeather(trip.offRamp ? trip.id : undefined);
  if (!trip.offRamp) {
    return (
      <div className="card stack-sm">
        <strong>Trip forecast</strong>
        <p className="callout muted">
          Weather shows here once the organizers add the off-ramp location.
        </p>
      </div>
    );
  }
  if (weather.isPending) return <Spinner label="Loading the forecast" />;
  if (!weather.data) {
    return (
      <Banner tone="info" title="Weather isn’t loading">
        {errorMessage(weather.error)}
      </Banner>
    );
  }
  return <ForecastStrip report={weather.data} to={`/trips/${trip.id}/weather`} />;
}

/** Getting there: the off-ramp, and the drive time if it was worked out on Directions. */
function GettingThere({ trip }: { trip: Trip }) {
  if (!trip.offRamp) return null;
  const route = readSaved<RoutePreview>(`route:${trip.id}`)?.data;
  return (
    <Link
      to={`/trips/${trip.id}/directions`}
      className="card getting-there"
      aria-label="Getting there"
    >
      <span className="row-icon">
        <Car size={20} aria-hidden="true" />
      </span>
      <span className="row-main">
        <strong>Getting there</strong>
        <span className="row-sub">
          {route
            ? `${formatMiles(route.miles)} · ${formatDuration(route.minutes)} to ${trip.offRamp.name}`
            : `${trip.offRamp.name}, the paved off-ramp · saved for the drive`}
        </span>
      </span>
      <span className="card-link">
        Directions <ChevronRight size={16} aria-hidden="true" />
      </span>
    </Link>
  );
}

/** During the trip: conditions at camp first, then the quick actions (`tiles`). */
function RightNow({ trip, now, tiles }: { trip: Trip; now: number; tiles: ReactNode }) {
  const weather = useWeather(trip.offRamp ? trip.id : undefined);
  const r = weather.data;
  if (!trip.offRamp || !r) {
    return (
      <>
        {trip.offRamp && weather.isPending ? (
          <Spinner label="Loading the weather" />
        ) : (
          <TripForecast trip={trip} />
        )}
        {tiles}
      </>
    );
  }
  const today = todayIn(trip.timeZone, now);
  const day = r.days.find((d) => d.date === today);
  const tomorrow = r.days.find((d) => d.date === addDays(today, 1));
  const c = r.current;
  const sunset = day?.sun.sunset;
  return (
    <>
      <Link to={`/trips/${trip.id}/weather`} className="card now-card">
        <span className="now-top">
          <span className="now-temp">{deg(c?.temp ?? day?.high)}</span>
          <span className="row-main">
            <span className="footnote muted">
              Right now at camp{c ? ` · ${campTime(c.time, trip.timeZone)}` : ''}
            </span>
            <strong>{c?.summary ?? day?.summary}</strong>
            <span className="footnote">
              High {deg(day?.high)} · low tonight {deg(tomorrow?.low ?? day?.low)}
            </span>
          </span>
          <span className="card-link">
            Details <ChevronRight size={16} aria-hidden="true" />
          </span>
        </span>
        <span className="now-grid">
          <span>
            <span className="footnote muted">Wind</span>
            <span>
              {c?.wind ?? day?.wind ?? '–'} mph
              {(c?.gust ?? day?.gust) ? ` gusts ${Math.round((c?.gust ?? day?.gust)!)}` : ''}
            </span>
          </span>
          {(c?.aqi ?? day?.aqi) !== null && (c?.aqi ?? day?.aqi) !== undefined ? (
            <span>
              <span className="footnote muted">Dust · AQI</span>
              <span>{Math.round((c?.aqi ?? day?.aqi)!)}</span>
            </span>
          ) : null}
          {(c?.uv ?? day?.uv) !== null && (c?.uv ?? day?.uv) !== undefined ? (
            <span>
              <span className="footnote muted">UV</span>
              <span>{Math.round((c?.uv ?? day?.uv)!)}</span>
            </span>
          ) : null}
          {sunset ? (
            <span>
              <span className="footnote muted">Sunset</span>
              <span>
                {campTime(sunset, trip.timeZone)}
                {sunset > now ? ` in ${formatSpan(sunset - now)}` : ''}
              </span>
            </span>
          ) : null}
        </span>
      </Link>
      {tiles}
      {day ? (
        <div className="list" aria-label="Tonight and tomorrow">
          <RowLink
            to={`/trips/${trip.id}/weather`}
            icon={<Moon size={18} aria-hidden="true" />}
            title="Tonight"
            sub={tonightText(day, trip.timeZone)}
            value={deg(tomorrow?.low ?? day.low)}
          />
          {tomorrow ? (
            <RowLink
              to={`/trips/${trip.id}/weather`}
              title={`Tomorrow · ${dayLabel(tomorrow.date)}`}
              sub={tomorrow.summary}
              value={`${deg(tomorrow.high)} ${deg(tomorrow.low)}`}
            />
          ) : null}
        </div>
      ) : null}
      <p className="footnote muted center">{WEATHER_CREDIT}</p>
    </>
  );
}

function tonightText(day: WeatherReport['days'][number], tz: string): string {
  const parts = [];
  if (day.sun.astroDusk) parts.push(`dark sky after ${campTime(day.sun.astroDusk, tz)}`);
  const moon = `moon ${Math.round(day.moon.illumination * 100)}%`;
  // Only what the moon does after dark matters for the night sky.
  const dusk = day.sun.sunset ?? 0;
  if (day.moon.set && day.moon.set > dusk)
    parts.push(`${moon}, sets ${campTime(day.moon.set, tz)}`);
  else if (day.moon.rise && day.moon.rise > dusk)
    parts.push(`${moon}, rises ${campTime(day.moon.rise, tz)}`);
  else parts.push(moon);
  return parts.join(' · ');
}

/** After the trip: the recap, until the next trip is created. */
function Recap({ home, trip }: { home: HomeData; trip: Trip }) {
  const weather = useWeather(trip.offRamp ? trip.id : undefined);
  const line = weather.data ? weatherLine(weather.data) : '';
  return (
    <>
      <Link to={`/trips/${trip.id}`} className="card stack-sm recap-card">
        <span className="card-head">
          <strong>{tripYear(trip)} recap</strong>
          <span className="card-link">
            Open <ChevronRight size={16} aria-hidden="true" />
          </span>
        </span>
        <span className="callout">
          {plural(trip.rsvp.going.length, 'person', 'people')} went
          {line ? ` · ${line}` : ''}
        </span>
        <span className="footnote muted">Desert Wrapped arrives with that part of the app.</span>
      </Link>
      <CeremonyLive prizes={home.prizes} />
      {/* Voting can stay open after the trip (the close moved up to a week later). */}
      {votingTile(home.prizes) ? (
        <section className="home-tiles" aria-label="Quick actions">
          <VoteTile prizes={home.prizes} timeZone={trip.timeZone} />
        </section>
      ) : null}
      <HomeWinners prizes={home.prizes} year={tripYear(trip)} timeZone={trip.timeZone} />
      {home.media ? (
        <HomeBestOf media={home.media} prizes={home.prizes} year={tripYear(trip)} />
      ) : null}
      <MoneyCard home={home} />
      <NextTrip home={home} />
    </>
  );
}

function NextTrip({ home }: { home: HomeData }) {
  const trip = home.current;
  const year = trip ? Number(tripYear(trip)) + 1 : new Date().getFullYear();
  return (
    <div className="card stack-sm">
      <strong>Next trip: not announced yet</strong>
      <p className="callout muted">
        {trip
          ? `Home keeps this recap and uploads go to ${trip.name} until it’s created; then Home counts down to it.`
          : 'Once a trip is created, Home counts down to it with the forecast and directions.'}
      </p>
      {home.canCreateTrip ? (
        <>
          <ButtonLink to="/trips/new" icon={<CalendarPlus size={20} aria-hidden="true" />}>
            Create the {year} trip
          </ButtonLink>
          <p className="footnote muted">
            {trip ? `Admins and ${tripYear(trip)} organizers see this.` : 'Admins see this.'}
          </p>
        </>
      ) : (
        <p className="footnote muted">An admin or this trip’s organizers create it.</p>
      )}
    </div>
  );
}

/** "1 photo or video", "486 photos & videos". */
function photosAndVideos(n: number): string {
  return n === 1 ? '1 photo or video' : `${n.toLocaleString('en-US')} photos & videos`;
}

/** During the trip: "Upload · 3 waiting to upload" among the quick actions. */
function UploadTile({ media }: { media: HomeMedia }) {
  const queue = useMediaQueue();
  const waiting = queue.waiting;
  return (
    <Link
      to={`/media/upload?trip=${encodeURIComponent(media.tripId)}`}
      className="card home-tile"
      aria-label={waiting ? `Upload · ${waiting} waiting to upload` : 'Upload photos and videos'}
    >
      <span className="home-tile-title">
        <CloudUpload size={20} aria-hidden="true" className="accent" />
        Upload
      </span>
      {waiting ? (
        <span className="home-tile-sub home-tile-lines is-unread">
          <span>{waiting} waiting</span>
          <span>to upload</span>
        </span>
      ) : (
        <span className="home-tile-sub">
          {media.count ? `${media.count.toLocaleString('en-US')} so far` : 'Photos & videos'}
        </span>
      )}
    </Link>
  );
}

/** After the trip: the top of Best of (Home-After mockup), "See all" opening Best of. */
function HomeBestOf({
  media,
  prizes,
  year,
}: {
  media: HomeMedia;
  prizes: HomePrizes | null;
  year: string;
}) {
  const location = useLocation();
  if (!media.bestOf.length) return null;
  // The photo that won Photo of the Trip wears it (Home-After mockup).
  const awards = photoAwards(prizes?.tripId === media.tripId ? prizes.results : null);
  // The viewer steps through Best of, and Close comes back here (requirements §12).
  const list = bestOfList(media.bestOf, location.pathname + location.search);
  return (
    <section className="best-strip" aria-labelledby="home-best-h">
      <div className="best-strip-head">
        <div>
          <h2 id="home-best-h">Best of {year}</h2>
          <span className="footnote muted">Most-favorited photos & videos</span>
        </div>
        <Link
          to={`/media/best?trip=${encodeURIComponent(media.tripId)}`}
          className="card-link best-strip-link"
          aria-label={`See all of Best of ${year}`}
        >
          See all <ChevronRight size={18} aria-hidden="true" />
        </Link>
      </div>
      <div className="best-strip-row">
        {media.bestOf.slice(0, 4).map((t, i) => {
          const award = awards.get(t.id);
          return (
            <MediaTileLink
              key={t.id}
              tile={t}
              state={list}
              className={i === 0 ? 'best-tile-wide' : 'best-tile'}
              award={award}
              label={tileLabel(t, { favoritesCount: true, award })}
            />
          );
        })}
      </div>
    </section>
  );
}

/** Computers: drop photos and videos on Home's upload card (Desktop-Home mockup). */
function HomeUploadCard({ home }: { home: HomeData }) {
  const navigate = useNavigate();
  const wide = useWide();
  const trip = home.current;
  if (!wide || !home.media || !trip || home.mode === 'none') return null;
  return (
    <UploadDropCard
      trip={{ id: home.media.tripId, name: trip.name, startDate: trip.startDate }}
      onChosen={(t) => void navigate(`/media/upload?trip=${encodeURIComponent(t.id)}`)}
    />
  );
}

/**
 * Counting down to the next trip while the last one's Desert Olympics haven't finished (the close
 * was moved later, or the ceremony hasn't happened): its Vote tile, "Winners revealed at the
 * ceremony" and "The ceremony is live", in that trip's time zone and year.
 */
function EarlierPrizes({ home, trip }: { home: HomeData; trip: Trip }) {
  const prizes = home.prizes;
  if (!prizes) return null;
  const earlier = prizes.tripId !== trip.id ? home.past.find((t) => t.id === prizes.tripId) : null;
  const pending = earlier && (prizes.phase === 'voting' || prizes.phase === 'closed');
  return (
    <>
      <CeremonyLive prizes={prizes} />
      {pending && votingTile(prizes) ? (
        <section className="home-tiles" aria-label="Quick actions">
          <VoteTile prizes={prizes} timeZone={earlier.timeZone} />
        </section>
      ) : null}
      {pending ? (
        <HomeWinners prizes={prizes} year={tripYear(earlier)} timeZone={earlier.timeZone} />
      ) : null}
    </>
  );
}

function TripContent({ home, now }: { home: HomeData; now: number }) {
  const trip = home.current;
  // Computers show the newest chat messages in a card; phones have the Chat tab and tile.
  const wide = useWide();
  if (!trip || home.mode === 'none') return <NextTrip home={home} />;
  if (home.mode === 'during') {
    const vote = votingTile(home.prizes) ? (
      <VoteTile prizes={home.prizes} timeZone={trip.timeZone} />
    ) : null;
    return (
      <>
        <CeremonyLive prizes={home.prizes} />
        <RightNow
          trip={trip}
          now={now}
          tiles={
            wide ? (
              vote ? (
                <section className="home-tiles" aria-label="Quick actions">
                  {vote}
                </section>
              ) : null
            ) : (
              <ChatTile
                before={
                  <>
                    {vote}
                    {home.media ? <UploadTile media={home.media} /> : null}
                  </>
                }
              />
            )
          }
        />
        <GettingThere trip={trip} />
        <LiveLocations />
        {wide ? <ChatCard /> : null}
        <RsvpCard trip={trip} />
      </>
    );
  }
  if (home.mode === 'after') return <Recap home={home} trip={trip} />;
  return (
    <>
      <EarlierPrizes home={home} trip={trip} />
      <RsvpCard trip={trip} />
      <TripForecast trip={trip} />
      <GettingThere trip={trip} />
      {wide ? <ChatCard /> : null}
      <MoneyCard home={home} />
    </>
  );
}

export function Home() {
  const me = useMe();
  const client = useQueryClient();
  const now = useNow();
  const home = useHome();
  const people = usePeople();
  const accountAlerts = useAccountAlerts();
  // Money alerts have their own list, so other alerts can't push them out; muting Money hides
  // them here too.
  const moneyList = useMoneyAlerts({ enabled: me.notify.money });
  const push = usePushControls();
  const [installDismissed, setInstallDismissed] = useState(readDismissed);
  const markRead = useMutation({
    mutationFn: ({ ids, kind }: { ids: string[]; kind: 'account' | 'money' }) =>
      api.post<{ notifications: AppNotification[] }>(`/api/notifications/read?kind=${kind}`, {
        ids,
      }),
    // It goes at once; the list is fetched again afterwards, so quick taps can't undo each other.
    onMutate: async ({ ids, kind }) => {
      const key = kind === 'account' ? keys.accountAlerts : keys.moneyAlerts;
      await client.cancelQueries({ queryKey: key, exact: true });
      client.setQueryData<AppNotification[]>(key, (list) =>
        list?.map((x) => (ids.includes(x.id) ? { ...x, readAt: x.readAt ?? Date.now() } : x)),
      );
    },
    onSettled: (_r, _e, { kind }) =>
      client.invalidateQueries({
        queryKey: kind === 'account' ? keys.accountAlerts : keys.moneyAlerts,
        exact: true,
      }),
  });

  const unread = (accountAlerts.data ?? []).filter((n) => !n.readAt && isAccountAlert(n));
  // The newest three unread (the list is newest first), one card for repeats about the same
  // thing, unless Money is muted.
  const moneyAlerts = me.notify.money ? moneyAlertCards(moneyList.data ?? []) : [];
  const gang = (people.data ?? []).filter((p) => p.status === 'active');
  const showInstall = isPhoneOrTablet() && !isStandalone() && !installDismissed;
  const showPush = !showInstall && push.state === 'off';
  const data = home.data;
  const trip = data?.current ?? null;

  return (
    <>
      <TripCover trip={data?.mode === 'none' ? null : trip}>
        {data ? <CoverText home={data} now={now} /> : <h1 className="title">Hi, {me.nickname}</h1>}
      </TripCover>
      <div className="page page-after-cover">
        <OfflineNote />
        {data?.mode === 'before' && trip?.description ? (
          <div className="card" aria-label="About this trip">
            <p className="callout pre-line">{trip.description}</p>
          </div>
        ) : null}
        {unread.map((n) => (
          <AlertCard
            key={n.id}
            n={n}
            now={now}
            onDone={() => markRead.mutate({ ids: [n.id], kind: 'account' })}
          />
        ))}
        {data ? <AlertBanners home={data} /> : null}
        {moneyAlerts.length ? (
          <section className="stack-sm" aria-label="Money alerts">
            {moneyAlerts.map(({ n, ids }) => (
              <LinkAlertCard
                key={n.id}
                n={n}
                now={now}
                onDone={() => markRead.mutate({ ids, kind: 'money' })}
              />
            ))}
          </section>
        ) : null}

        {showInstall ? (
          <div className="card install-card">
            <SquarePlus size={22} aria-hidden="true" className="accent" />
            <Link to="/settings/install" className="row-main install-link">
              <span className="row-title">
                <strong>Add to Home Screen</strong>
              </span>
              <span className="row-sub">
                {isIOS()
                  ? 'Get notifications on this iPhone'
                  : 'Opens full screen, like a regular app'}
              </span>
            </Link>
            <button
              type="button"
              className="icon-button"
              aria-label="Hide this reminder"
              onClick={() => {
                try {
                  localStorage.setItem(INSTALL_DISMISSED, '1');
                } catch {
                  // Fine: it just shows again next time.
                }
                setInstallDismissed(true);
              }}
            >
              <X size={20} aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {showPush ? (
          <div className="card stack-sm">
            <div className="cluster">
              <BellRing size={20} aria-hidden="true" className="accent" />
              <strong>Turn on notifications?</strong>
            </div>
            <p className="callout muted">
              So you hear about trip changes, weather warnings and money, and chat later.
            </p>
            <Button small variant="secondary" busy={push.busy} onClick={push.turnOn}>
              Turn on
            </Button>
            {push.error ? (
              <p className="field-error" role="alert">
                {push.error}
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="home-grid">
          <div className="home-main">
            {data ? (
              <TripContent home={data} now={now} />
            ) : home.isPending ? (
              <Spinner label="Loading the trip" />
            ) : (
              <Banner tone="info" title="The trip isn’t loading">
                {errorMessage(home.error)}
              </Banner>
            )}
          </div>

          <div className="home-side">
            {data?.past.length ? (
              <Section title="Past trips">
                <div className="stack-sm">
                  {data.past.map((t) => (
                    <PastTripCard key={t.id} trip={t} />
                  ))}
                </div>
              </Section>
            ) : null}

            <Section
              title="The gang"
              aside={gang.length ? <span className="footnote">{gang.length} so far</span> : null}
              foot="Tap someone to see their profile or give them a new nickname."
            >
              {people.isPending ? (
                <Spinner label="Loading the gang" />
              ) : (
                <div className="list">
                  {gang.map((p) => (
                    <RowLink
                      key={p.id}
                      to={`/people/${p.id}`}
                      leading={<Avatar person={p} size={40} />}
                      title={p.id === me.id ? `${p.nickname} (you)` : p.nickname}
                      sub={roleLine(p)}
                    />
                  ))}
                </div>
              )}
            </Section>

            {me.isAdmin ? (
              <ButtonLink
                to="/admin/members"
                variant="secondary"
                icon={<UserPlus size={20} aria-hidden="true" />}
              >
                Invite someone
              </ButtonLink>
            ) : null}
          </div>
        </div>

        {data ? <HomeUploadCard home={data} /> : null}

        <p className="footnote center home-note">
          <ShieldCheck size={14} aria-hidden="true" className="inline-icon" /> Private to the gang.
          Nothing here is shared outside the group.
        </p>
      </div>
    </>
  );
}
