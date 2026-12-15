import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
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
  type WeatherDay,
} from '@dg/shared/client';
import { ChevronDown, ChevronLeft, ChevronRight, Maximize2, X } from 'lucide-react';
import { api, errorMessage } from '../../api/client';
import { keys, tripsChanged } from '../../api/queries';
import { Avatar, CoverArt } from '../../components/art';
import { Sheet } from '../../components/Sheet';
import { Banner, Button, FormError, Row, Segmented, cx } from '../../components/ui';
import { campTime, formatDate, plural } from '../../lib/format';
import { useOfflineSince } from '../../lib/saved';
import { useMe, useNow } from '../../session';

/** The trip's year, as people name trips: "2028 trip". */
export const tripYear = (t: Pick<TripSummary, 'startDate'>) => t.startDate.slice(0, 4);

export const WEATHER_CREDIT =
  'Weather: Open-Meteo (CC BY 4.0) · Warnings: National Weather Service';
/** Once a trip is over there are no warnings to credit. */
export const PAST_WEATHER_CREDIT = 'Weather: Open-Meteo (CC BY 4.0)';

/** Each cover photo's width over height, once loaded, so a revisit doesn't jump. */
const coverRatios = new Map<string, number>();

/** Full-screen lightbox for inspecting the trip's cover photo. */
function CoverLightbox({
  url,
  alt,
  open,
  onClose,
}: {
  url: string;
  alt: string;
  open: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  if (!open) return null;
  return (
    <dialog
      ref={ref}
      className="cover-lightbox"
      aria-label={alt || 'Cover photo'}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <button
        type="button"
        className="cover-lightbox-close"
        onClick={onClose}
        aria-label="Close full photo"
      >
        <X size={24} aria-hidden="true" />
      </button>
      <img className="cover-lightbox-img" src={url} alt={alt} />
    </dialog>
  );
}

/**
 * The photo (or the app's sunset art) at the top of Home and a past trip. The cover takes the
 * photo's own shape up to a compact height cap, so the whole photo shows while keeping cards near
 * the fold.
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
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const ratio = url ? (coverRatios.get(url) ?? (loaded?.url === url ? loaded.ratio : null)) : null;
  const style = ratio ? ({ '--cover-ratio': ratio } as CSSProperties) : undefined;
  return (
    <div className="cover-frame" style={style}>
      <header
        className={cx('cover', ratio !== null && 'has-ratio', url && 'has-photo')}
        onClick={(e) => {
          if (!url) return;
          if ((e.target as HTMLElement).closest('a, button')) return;
          setLightboxOpen(true);
        }}
      >
        {url ? (
          <>
            {/* The whole photo shows; a blurred copy fills any spare room its shape leaves. */}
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
        <div className={cx('cover-bar', !back && 'is-home-bar')}>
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
        {url ? (
          <button
            type="button"
            className="cover-expand"
            onClick={() => setLightboxOpen(true)}
            aria-label="View full cover photo"
          >
            <Maximize2 size={16} aria-hidden="true" />
          </button>
        ) : null}
        <div className="cover-text">{children}</div>
      </header>
      {url ? (
        <CoverLightbox
          url={url}
          alt={trip?.name ? `${trip.name} cover photo` : 'Trip cover photo'}
          open={lightboxOpen}
          onClose={() => setLightboxOpen(false)}
        />
      ) : null}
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
export function RsvpCard({ trip, compact = false }: { trip: Trip; compact?: boolean }) {
  const rsvp = useRsvp(trip);
  const [listOpen, setListOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const going = trip.rsvp.going.length;
  const past = trip.status === 'past';
  const unanswered = trip.canRsvp && trip.rsvp.mine === null;
  const slim = compact && trip.canRsvp && trip.rsvp.mine !== null && !editing;
  return (
    <div
      className={cx('card rsvp-card', unanswered && 'is-unanswered', slim && 'is-compact')}
      aria-label="Your RSVP"
      role="group"
    >
      <div className="rsvp-top">
        <button type="button" className="rsvp-who" onClick={() => setListOpen(true)}>
          <Faces people={trip.rsvp.going} />
          <span className="row-main">
            <strong>
              {going} {past ? 'went' : 'going'}
            </strong>
            {rsvpLine(trip) ? <span className="row-sub">{rsvpLine(trip)}</span> : null}
          </span>
          {!slim ? <ChevronRight size={18} aria-hidden="true" className="row-chevron" /> : null}
        </button>
        {slim ? (
          <button
            type="button"
            className="rsvp-pill"
            onClick={() => setEditing(true)}
            aria-label={`Your RSVP: ${trip.rsvp.mine === 'going' ? 'Going' : 'Not going'}. Change answer`}
          >
            {trip.rsvp.mine === 'going' ? 'Going' : 'Not going'}
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {trip.canRsvp && !slim ? (
        <div className="rsvp-answer">
          {unanswered ? <p className="rsvp-prompt">Are you going? Tap to answer.</p> : null}
          <Segmented
            label="Are you going?"
            value={trip.rsvp.mine ?? 'none'}
            options={[
              { value: 'going', label: 'Going' },
              { value: 'not_going', label: 'Not going' },
            ]}
            onChange={(v) => {
              if (v === 'none') return;
              rsvp.mutate({ status: v });
              if (compact) setEditing(false);
            }}
          />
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

/** Severe or Extreme NWS warnings use danger (red); advisories and watches stay amber. */
function alertTone(a: WeatherAlert): 'danger' | 'warning' {
  return a.severity === 'Extreme' || a.severity === 'Severe' ? 'danger' : 'warning';
}

/** The warning's first two sentences, which say what to expect. */
function alertGist(a: WeatherAlert): string {
  const text = (a.description || a.headline).replace(/\s+/g, ' ').trim();
  const sentences = text.match(/[^.!?]+[.!?]+/g) ?? [text];
  const gist = sentences.slice(0, 2).join(' ').trim();
  return gist.length > 240 ? `${gist.slice(0, 237)}…` : gist;
}

/** Whether there is more warning text or safety guidance beyond the short gist. */
function alertHasMore(a: WeatherAlert, gist: string): boolean {
  const full = (a.description || a.headline).replace(/\s+/g, ' ').trim();
  return full.length > gist.length + 2 || Boolean(a.instruction?.trim());
}

/**
 * Warnings for camp. Each person can hide one; it comes back if the NWS upgrades it. Right after
 * hiding, an Undo stays for a moment.
 */
export function AlertBanners({ home }: { home: HomeData }) {
  const client = useQueryClient();
  const now = useNow();
  const [justHidden, setJustHidden] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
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
      {home.alerts.map((a) => {
        const gist = alertGist(a);
        const hasMore = alertHasMore(a, gist);
        const open = Boolean(expanded[a.id]);
        const fullText = (a.description || a.headline).trim();
        return (
          <Banner
            key={a.id}
            tone={alertTone(a)}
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
            <p className={open ? 'pre-line' : undefined}>{open ? fullText : gist}</p>
            {open && a.instruction?.trim() ? (
              <p className="alert-instruction pre-line">
                <strong>What to do:</strong> {a.instruction.trim()}
              </p>
            ) : null}
            <div className="alert-foot">
              {a.pushedAt ? (
                <span className="footnote">
                  Pushed to attendees {formatDate(a.pushedAt, now)}, {campTime(a.pushedAt, tz)}
                </span>
              ) : null}
              {hasMore ? (
                <button
                  type="button"
                  className="alert-more"
                  aria-expanded={open}
                  onClick={() => setExpanded((e) => ({ ...e, [a.id]: !e[a.id] }))}
                >
                  {open ? 'Show less' : 'Full warning'}
                  <ChevronDown size={14} aria-hidden="true" className={cx(open && 'is-rotated')} />
                </button>
              ) : null}
            </div>
          </Banner>
        );
      })}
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

/** A trip summary card with its cover, used for upcoming and past trips on Home. */
export function PastTripCard({ trip }: { trip: TripSummary }) {
  const statusLabel =
    trip.status === 'upcoming'
      ? 'Upcoming'
      : trip.status === 'during'
        ? 'Happening now'
        : 'Past trip';
  const countLabel =
    trip.status === 'past' ? `${trip.goingCount} went` : `${trip.goingCount} going`;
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
          {statusLabel} · {shortRange(trip.startDate, trip.endDate)} · {countLabel}
          {trip.awardsCount ? ` · ${plural(trip.awardsCount, 'award')}` : ''}
        </span>
      </span>
      <ChevronRight size={18} aria-hidden="true" className="row-chevron" />
    </Link>
  );
}

/** "Highs 59–66° · lows 33–38° · one windy day · 0.01 in of rain" for a trip's days. */
export function weatherLine(days: WeatherDay[]): string {
  const highs = days.map((d) => d.high).filter((n): n is number => n !== null);
  const lows = days.map((d) => d.low).filter((n): n is number => n !== null);
  if (!highs.length) return '';
  const range = (ns: number[]) => {
    const lo = Math.round(Math.min(...ns));
    const hi = Math.round(Math.max(...ns));
    return lo === hi ? `${lo}°` : `${lo}–${hi}°`;
  };
  const windy = days.filter((d) => d.gust !== null && d.gust >= 30).length;
  const rain = days.reduce((sum, d) => sum + (d.rain ?? 0), 0);
  const parts = [`Highs ${range(highs)}`, `lows ${range(lows)}`];
  if (windy) parts.push(windy === 1 ? 'one windy day' : `${windy} windy days`);
  parts.push(rain >= 0.01 ? `${Math.round(rain * 100) / 100} in of rain` : 'no rain');
  return parts.join(' · ');
}
