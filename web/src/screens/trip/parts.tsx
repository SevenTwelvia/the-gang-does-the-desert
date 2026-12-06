import { useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  APP_NAME,
  shortRange,
  type HomeData,
  type PersonLite,
  type RsvpStatus,
  type Trip,
  type TripSummary,
  type WeatherAlert,
  type WeatherReport,
} from '@dg/shared/client';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { api, errorMessage } from '../../api/client';
import { keys, tripsChanged } from '../../api/queries';
import { Avatar, CoverArt } from '../../components/art';
import { Sheet } from '../../components/Sheet';
import { Banner, Button, FormError, Row, Segmented } from '../../components/ui';
import { campTime, deg, formatDate, plural } from '../../lib/format';
import { useOfflineSince } from '../../lib/saved';
import { useMe, useNow } from '../../session';

/** The trip's year, as people name trips: "2028 trip". */
export const tripYear = (t: Pick<TripSummary, 'startDate'>) => t.startDate.slice(0, 4);

export const WEATHER_CREDIT =
  'Weather: Open-Meteo (CC BY 4.0) · Warnings: National Weather Service';

/** Each cover photo's width over height, once loaded, so a revisit doesn't jump. */
const coverRatios = new Map<string, number>();

/**
 * The photo (or the app's sunset art) at the top of Home and a past trip. The cover takes the
 * photo's own shape (up to a height limit), so the photo isn't cropped on wide screens.
 */
export function TripCover({
  trip,
  back,
  children,
}: {
  trip: Pick<TripSummary, 'cover' | 'name'> | null;
  back?: { to: string; label: string };
  children: ReactNode;
}) {
  const me = useMe();
  const url = trip?.cover?.url ?? null;
  const [loaded, setLoaded] = useState<{ url: string; ratio: number } | null>(null);
  const ratio = url ? (coverRatios.get(url) ?? (loaded?.url === url ? loaded.ratio : null)) : null;
  const style = ratio ? ({ '--cover-ratio': ratio } as CSSProperties) : undefined;
  return (
    <div className="cover-frame" style={style}>
      <header className={ratio ? 'cover has-ratio' : 'cover'}>
        {url ? (
          <>
            {/* The whole photo shows; a blurred copy fills any space the photo's shape leaves. */}
            <img className="cover-photo-fill" src={url} alt="" aria-hidden="true" />
            <img
              className="cover-photo"
              src={url}
              alt=""
              onLoad={(e) => {
                const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
                if (!w || !h) return;
                coverRatios.set(url, w / h);
                setLoaded({ url, ratio: w / h });
              }}
            />
          </>
        ) : (
          <CoverArt />
        )}
        <div className="cover-bar">
          {back ? (
            <Link className="cover-back" to={back.to} aria-label={`Back to ${back.label}`}>
              <ChevronLeft size={24} aria-hidden="true" />
              {back.label}
            </Link>
          ) : (
            <span className="cover-name">{APP_NAME}</span>
          )}
          <Link to="/settings" className="cover-me" aria-label="You and settings">
            <Avatar person={me} size={40} />
          </Link>
        </div>
        <div className="cover-text">{children}</div>
      </header>
    </div>
  );
}

/** "Saved Jan 20, 6:10 AM · no connection" while the app shows what it saved for the drive. */
export function OfflineNote() {
  const since = useOfflineSince();
  const now = useNow();
  if (since === null) return null;
  return (
    <Banner tone="info" title="Showing what was saved on this phone">
      No connection right now. Trip info, weather and directions from {formatDate(since, now)},{' '}
      {new Date(since).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.
    </Banner>
  );
}

// ---- RSVP ----

/** Up to five faces, then "+9". */
export function Faces({ people, max = 5 }: { people: PersonLite[]; max?: number }) {
  const shown = people.slice(0, max);
  return (
    <span className="faces" aria-hidden="true">
      {shown.map((p) => (
        <Avatar key={p.id} person={p} size={30} />
      ))}
      {people.length > max ? <span className="faces-more">+{people.length - max}</span> : null}
    </span>
  );
}

export function rsvpLine(trip: Trip): string {
  const guests = trip.rsvp.going.filter((p) => p.kind === 'guest').length;
  const parts = [];
  if (guests) parts.push(`incl. ${plural(guests, 'guest')}`);
  if (trip.rsvp.notGoing.length) parts.push(`${trip.rsvp.notGoing.length} not`);
  if (trip.rsvp.noAnswer.length) parts.push(`${trip.rsvp.noAnswer.length} no answer`);
  return parts.join(' · ');
}

export function useRsvp(trip: Trip) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { status: RsvpStatus; userId?: string }) =>
      api.put<{ trip: Trip }>(`/api/trips/${trip.id}/rsvp`, input),
    onSuccess: (r) => {
      client.setQueryData(keys.trip(trip.id), r.trip);
      client.setQueryData<HomeData>(keys.home, (h) =>
        h?.current?.id === r.trip.id ? { ...h, current: r.trip } : h,
      );
      tripsChanged(client);
    },
  });
}

/** Who's going: faces and counts, with your own answer beside them. */
export function RsvpCard({ trip }: { trip: Trip }) {
  const rsvp = useRsvp(trip);
  const [listOpen, setListOpen] = useState(false);
  const going = trip.rsvp.going.length;
  const past = trip.status === 'past';
  return (
    <div className="card rsvp-card" aria-label="Your RSVP" role="group">
      <button type="button" className="rsvp-who" onClick={() => setListOpen(true)}>
        <Faces people={trip.rsvp.going} />
        <span className="row-main">
          <strong>
            {going} {past ? 'went' : 'going'}
          </strong>
          {rsvpLine(trip) ? <span className="row-sub">{rsvpLine(trip)}</span> : null}
        </span>
        <ChevronRight size={18} aria-hidden="true" className="row-chevron" />
      </button>
      {trip.canRsvp ? (
        <div className="rsvp-answer">
          <Segmented
            label="Are you going?"
            value={trip.rsvp.mine ?? 'none'}
            options={[
              { value: 'going', label: 'Going' },
              { value: 'not_going', label: 'Not going' },
            ]}
            onChange={(v) => v !== 'none' && rsvp.mutate({ status: v })}
          />
          {trip.rsvp.mine === null ? (
            <p className="footnote muted">Are you going? Tap to answer.</p>
          ) : null}
          <FormError message={rsvp.error ? errorMessage(rsvp.error) : null} />
        </div>
      ) : null}
      <RsvpListSheet trip={trip} open={listOpen} onClose={() => setListOpen(false)} />
    </div>
  );
}

/** Everyone's answer. Organizers and admins can fix anyone's (even after the trip). */
export function RsvpListSheet({
  trip,
  open,
  onClose,
}: {
  trip: Trip;
  open: boolean;
  onClose: () => void;
}) {
  const me = useMe();
  const rsvp = useRsvp(trip);
  const past = trip.status === 'past';
  const groups: Array<[string, PersonLite[]]> = [
    [past ? 'Went' : 'Going', trip.rsvp.going],
    [past ? 'Didn’t go' : 'Not going', trip.rsvp.notGoing],
    ['No answer', trip.rsvp.noAnswer],
  ];
  const name = (p: PersonLite) =>
    `${p.nickname}${p.id === me.id ? ' (you)' : ''}${p.kind === 'guest' ? ' · guest' : ''}`;
  return (
    <Sheet open={open} onClose={onClose} title="RSVP list" closeLabel="Done">
      <div className="stack">
        {trip.canEdit ? (
          <p className="footnote muted">
            As {me.isAdmin ? 'an admin' : 'an organizer'} you can fix anyone’s answer.
          </p>
        ) : null}
        {groups.map(([title, people]) =>
          people.length ? (
            <section key={title} className="stack-sm" aria-label={title}>
              <h3 className="section-title">
                {title} · {people.length}
              </h3>
              <div className="list">
                {people.map((p) => (
                  <Row
                    key={p.id}
                    leading={<Avatar person={p} size={32} />}
                    title={name(p)}
                    trailing={
                      trip.canEdit ? (
                        <select
                          className="input input-compact"
                          aria-label={`${p.nickname}’s answer`}
                          value={
                            trip.rsvp.going.some((x) => x.id === p.id)
                              ? 'going'
                              : trip.rsvp.notGoing.some((x) => x.id === p.id)
                                ? 'not_going'
                                : ''
                          }
                          onChange={(e) =>
                            e.target.value &&
                            rsvp.mutate({
                              status: e.target.value as RsvpStatus,
                              userId: p.id,
                            })
                          }
                        >
                          {title === 'No answer' ? <option value="">No answer</option> : null}
                          <option value="going">{past ? 'Went' : 'Going'}</option>
                          <option value="not_going">{past ? 'Didn’t go' : 'Not going'}</option>
                        </select>
                      ) : null
                    }
                  />
                ))}
              </div>
            </section>
          ) : null,
        )}
        <FormError message={rsvp.error ? errorMessage(rsvp.error) : null} />
      </div>
    </Sheet>
  );
}

// ---- NWS warnings ----

/** "until 10:00 PM" today, "until Sat 10:00 PM" on another day (camp time). */
function alertWhen(a: WeatherAlert, tz: string, now: number): string {
  if (!a.ends) return '';
  const day = (ms: number) => new Date(ms).toLocaleDateString('en-US', { timeZone: tz });
  const weekday = new Date(a.ends).toLocaleDateString('en-US', { timeZone: tz, weekday: 'short' });
  return `until ${day(a.ends) === day(now) ? '' : `${weekday} `}${campTime(a.ends, tz)}`;
}

/** The warning's first two sentences, which say what to expect. */
function alertGist(a: WeatherAlert): string {
  const text = (a.description || a.headline).replace(/\s+/g, ' ').trim();
  const sentences = text.match(/[^.!?]+[.!?]+/g) ?? [text];
  const gist = sentences.slice(0, 2).join(' ').trim();
  return gist.length > 240 ? `${gist.slice(0, 237)}…` : gist;
}

/**
 * Warnings for camp. Each person can hide one; it comes back if the NWS upgrades it. Right after
 * hiding, an Undo stays for a moment.
 */
export function AlertBanners({ home }: { home: HomeData }) {
  const client = useQueryClient();
  const now = useNow();
  const [justHidden, setJustHidden] = useState<string[]>([]);
  const tz = home.current?.timeZone ?? 'America/Los_Angeles';
  const hide = useMutation({
    mutationFn: ({ id, undo }: { id: string; undo?: boolean }) =>
      undo ? api.del(`/api/alerts/${id}/hide`) : api.post(`/api/alerts/${id}/hide`),
    onSuccess: (_r, { id, undo }) => {
      setJustHidden((ids) => (undo ? ids.filter((x) => x !== id) : [...ids, id]));
      void client.invalidateQueries({ queryKey: keys.home });
    },
  });
  const undoable = home.hiddenAlerts.filter((a) => justHidden.includes(a.id));
  if (!home.alerts.length && !undoable.length) return null;
  return (
    <div className="stack-sm">
      {home.alerts.map((a) => (
        <Banner
          key={a.id}
          tone="warning"
          title={`NWS ${a.event} ${alertWhen(a, tz, now)}`.trim()}
          action={
            <button
              type="button"
              className="icon-button"
              aria-label="Hide this warning for me. It comes back if the alert is upgraded."
              onClick={() => hide.mutate({ id: a.id })}
              disabled={hide.isPending}
            >
              <X size={20} aria-hidden="true" />
            </button>
          }
        >
          <p>{alertGist(a)}</p>
          {a.pushedAt ? (
            <p className="footnote">
              Pushed to attendees {formatDate(a.pushedAt, now)}, {campTime(a.pushedAt, tz)}
            </p>
          ) : null}
        </Banner>
      ))}
      {undoable.map((a) => (
        <div key={a.id} className="card undo-card" role="status">
          <span className="row-main">
            <strong>{a.event} hidden for you</strong>
            <span className="row-sub">It comes back if the NWS upgrades it</span>
          </span>
          <Button small variant="quiet" onClick={() => hide.mutate({ id: a.id, undo: true })}>
            Undo
          </Button>
        </div>
      ))}
      <FormError message={hide.error ? errorMessage(hide.error) : null} />
    </div>
  );
}

// ---- Weather bits ----

/** The forecast for the trip's days, on one card. */
export function ForecastStrip({ report, to }: { report: WeatherReport; to: string }) {
  const typical = report.days.every((d) => d.source === 'typical');
  return (
    <Link to={to} className="card forecast-card" aria-label="Trip forecast, open weather details">
      <span className="card-head">
        <strong>{typical ? 'Typical weather' : 'Trip forecast'}</strong>
        <span className="card-link">
          Details <ChevronRight size={16} aria-hidden="true" />
        </span>
      </span>
      <span className="forecast-days">
        {report.days.map((d) => (
          <span key={d.date} className="forecast-day">
            <span className="forecast-name">{dayShort(d.date)}</span>
            <span className="forecast-temps">
              <strong>{deg(d.high)}</strong> <span className="muted">{deg(d.low)}</span>
            </span>
            {d.gust !== null && d.gust >= 30 ? (
              <span className="forecast-note">gusts {Math.round(d.gust)}</span>
            ) : d.rainChance ? (
              <span className="forecast-note">rain {Math.round(d.rainChance)}%</span>
            ) : null}
          </span>
        ))}
      </span>
      <span className="footnote muted">{forecastFoot(report)}</span>
    </Link>
  );
}

const dayShort = (date: string) =>
  ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(`${date}T12:00:00Z`).getUTCDay()];

function forecastFoot(r: WeatherReport): string {
  const parts: string[] = [];
  if (r.days.every((d) => d.source === 'typical')) {
    parts.push('Too far out for a forecast: last 10 years');
  }
  const dusty = r.days.find((d) => d.aqi !== null && d.aqi > 50);
  if (dusty) parts.push(`Dust ${dusty.aqi! > 100 ? 'high' : 'moderate'} ${dayShort(dusty.date)}`);
  const uv = Math.max(...r.days.map((d) => d.uv ?? 0));
  if (uv > 0) parts.push(`UV ${Math.round(uv)}`);
  const lit = r.days.map((d) => Math.round(d.moon.illumination * 100));
  if (Math.max(...lit) <= 10) parts.push('new moon, dark skies');
  else if (Math.min(...lit) >= 90) parts.push('full moon, bright nights');
  else parts.push(`moon ${Math.min(...lit)}–${Math.max(...lit)}% lit`);
  parts.push('Open-Meteo, NWS');
  return parts.join(' · ');
}

/** A past trip, as a card with its cover. */
export function PastTripCard({ trip }: { trip: TripSummary }) {
  return (
    <Link to={`/trips/${trip.id}`} className="card past-card">
      <span className="past-thumb" aria-hidden="true">
        {trip.cover ? <img src={trip.cover.url} alt="" /> : <CoverArt />}
      </span>
      <span className="row-main">
        <strong>
          {tripYear(trip)} · {trip.name}
        </strong>
        <span className="row-sub">
          Past trip · {shortRange(trip.startDate, trip.endDate)} · {trip.goingCount} went
          {trip.awardsCount ? ` · ${plural(trip.awardsCount, 'award')}` : ''}
        </span>
      </span>
      <ChevronRight size={18} aria-hidden="true" className="row-chevron" />
    </Link>
  );
}

/** "Highs 59–66° · lows 33–38° · one windy day · 0.01 in of rain" for days that happened. */
export function weatherLine(r: WeatherReport): string {
  const highs = r.days.map((d) => d.high).filter((n): n is number => n !== null);
  const lows = r.days.map((d) => d.low).filter((n): n is number => n !== null);
  if (!highs.length) return '';
  const range = (ns: number[]) => {
    const lo = Math.round(Math.min(...ns));
    const hi = Math.round(Math.max(...ns));
    return lo === hi ? `${lo}°` : `${lo}–${hi}°`;
  };
  const windy = r.days.filter((d) => d.gust !== null && d.gust >= 30).length;
  const rain = r.days.reduce((sum, d) => sum + (d.rain ?? 0), 0);
  const parts = [`Highs ${range(highs)}`, `lows ${range(lows)}`];
  if (windy) parts.push(windy === 1 ? 'one windy day' : `${windy} windy days`);
  parts.push(rain >= 0.01 ? `${Math.round(rain * 100) / 100} in of rain` : 'no rain');
  return parts.join(' · ');
}
