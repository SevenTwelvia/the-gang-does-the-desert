import { Suspense, lazy, useId, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  COVER_MAX_PX,
  ORGANIZERS_MAX,
  TRIP_DESCRIPTION_MAX,
  accentFrom,
  addDays,
  defaultVotingClose,
  formatCoordinates,
  parseCoordinates,
  tripDates,
  type PersonLite,
  type Trip,
  type TripSetupData,
} from '@dg/shared/client';
import {
  ChevronLeft,
  ChevronRight,
  ImagePlus,
  Images,
  Lock,
  Minus,
  Plus,
  Trash2,
} from 'lucide-react';
import { api, errorMessage, isApiError } from '../api/client';
import { mediaApi, mediaChanged, useMediaTimeline } from '../api/media';
import { prizesApi, viewChanged } from '../api/prizes';
import { keys, tripsChanged, useHome, usePeople, useTripSetup } from '../api/queries';
import { Avatar } from '../components/art';
import { Sheet } from '../components/Sheet';
import {
  Banner,
  Button,
  Field,
  FormError,
  NavBar,
  Row,
  RowButton,
  Section,
  Spinner,
} from '../components/ui';
import { preparePhoto } from '../lib/accent';
import { formatDateTime, listNames } from '../lib/format';
import { useOfflineSince } from '../lib/saved';
import { useMe, useNow } from '../session';
import {
  canEndEarlier,
  defaultLastDay,
  guestEndDate,
  guestEndRelative,
  guestWindowLine,
} from './guestWindow';
import { tileLabel } from './media/Tile';
import { closesText, stepClose } from './prizes/elsewhere';
import { campClock, campDay } from './prizes/text';
import { RsvpListSheet, rsvpLine, tripYear } from './trip/parts';

const MapView = lazy(() => import('./trip/MapView'));

interface Draft {
  name: string;
  startDate: string;
  endDate: string;
  description: string;
  offRampName: string;
  coordinates: string;
  organizerIds: string[];
}

function draftFrom(trip: Trip | null, meId: string): Draft {
  return {
    name: trip?.name ?? '',
    startDate: trip?.startDate ?? '',
    endDate: trip?.endDate ?? '',
    description: trip?.description ?? '',
    offRampName: trip?.offRamp?.name ?? '',
    coordinates: trip?.offRamp ? `${trip.offRamp.lat}, ${trip.offRamp.lon}` : '',
    organizerIds: trip ? trip.organizers.map((o) => o.id) : [meId],
  };
}

/** The off-ramp from the two boxes: none, a place, or a reason it can't be read. */
function readOffRamp(d: Draft): { lat: number; lon: number; name: string } | null | string {
  const name = d.offRampName.trim();
  const text = d.coordinates.trim();
  if (!name && !text) return null;
  if (!name) return 'Name the off-ramp, e.g. “Exit 42 · Old Mine Rd”.';
  const p = parseCoordinates(text);
  if (!p)
    return 'Paste coordinates like “34.8461, -116.3209” (long-press the spot in Google Maps).';
  return { ...p, name };
}

function TextArea({
  label,
  value,
  onChange,
  hint,
  error,
  maxLength,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string;
  error?: string | null;
  maxLength: number;
}) {
  const id = useId();
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <textarea
        id={id}
        className="input textarea"
        rows={3}
        value={value}
        maxLength={maxLength}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={hint ? `${id}-hint` : undefined}
      />
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {hint ? (
        <p className="hint" id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** 1 to 3 organizers, picked from the members. */
function OrganizerPicker({
  candidates,
  value,
  onChange,
}: {
  candidates: PersonLite[];
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const me = useMe();
  const full = value.length >= ORGANIZERS_MAX;
  return (
    <fieldset className="stack-sm organizer-picker">
      <legend className="label">Organizers</legend>
      <div className="list">
        {candidates.map((p) => {
          const checked = value.includes(p.id);
          return (
            <label key={p.id} className="row">
              <Avatar person={p} size={32} />
              <span className="row-main">
                <span className="row-title">
                  {p.nickname}
                  {p.id === me.id ? ' (you)' : ''}
                </span>
              </span>
              <input
                type="checkbox"
                className="check"
                checked={checked}
                disabled={!checked && full}
                onChange={(e) =>
                  onChange(e.target.checked ? [...value, p.id] : value.filter((x) => x !== p.id))
                }
              />
            </label>
          );
        })}
      </div>
      <p className="hint">
        1 to 3 per trip. {full ? 'No spots left.' : `${ORGANIZERS_MAX - value.length} left.`} They
        edit the trip and, later, run its Desert Olympics and manage its pools.
      </p>
    </fieldset>
  );
}

function TripForm({
  trip,
  candidates,
  onSaved,
}: {
  trip: Trip | null;
  candidates: PersonLite[];
  onSaved: (t: Trip) => void;
}) {
  const me = useMe();
  const offline = useOfflineSince() !== null;
  const [d, setD] = useState<Draft>(() => draftFrom(trip, me.id));
  const [saved, setSaved] = useState(false);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setSaved(false);
    setD((x) => ({ ...x, [k]: v }));
  };
  const offRamp = readOffRamp(d);
  const save = useMutation({
    mutationFn: async () => {
      if (typeof offRamp === 'string') throw new Error(offRamp);
      if (!d.organizerIds.length) throw new Error('Pick at least one organizer.');
      if (!trip) {
        return (
          await api.post<{ trip: Trip }>('/api/trips', {
            name: d.name,
            startDate: d.startDate,
            endDate: d.endDate,
            description: d.description,
            organizerIds: d.organizerIds,
            ...(offRamp ? { offRamp } : {}),
          })
        ).trip;
      }
      const before = draftFrom(trip, me.id);
      const body: Record<string, unknown> = {};
      if (d.name !== before.name) body.name = d.name;
      if (d.startDate !== before.startDate) body.startDate = d.startDate;
      if (d.endDate !== before.endDate) body.endDate = d.endDate;
      if (d.description !== before.description) body.description = d.description;
      if (d.offRampName !== before.offRampName || d.coordinates !== before.coordinates) {
        body.offRamp = offRamp;
      }
      if (d.organizerIds.join() !== before.organizerIds.join()) body.organizerIds = d.organizerIds;
      return (await api.patch<{ trip: Trip }>(`/api/trips/${trip.id}`, body)).trip;
    },
    onSuccess: (t) => {
      setSaved(true);
      onSaved(t);
    },
  });
  const err = save.error;
  const fieldError = (f: string) => (isApiError(err) && err.field === f ? err.message : null);
  const generalError =
    err &&
    !(isApiError(err) && ['name', 'startDate', 'endDate', 'description'].includes(err.field ?? ''))
      ? isApiError(err)
        ? errorMessage(err)
        : err.message
      : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  const mapPoint = offRamp && typeof offRamp !== 'string' ? offRamp : null;

  return (
    <form className="stack-lg" onSubmit={submit} noValidate>
      <Section title="Trip details">
        <div className="card stack">
          <Field
            label="Name or theme"
            value={d.name}
            onChange={(e) => set('name', e.target.value)}
            maxLength={60}
            required
            error={fieldError('name')}
            placeholder="Golden Hour"
          />
          <div className="field-pair">
            <Field
              label="Starts"
              type="date"
              value={d.startDate}
              onChange={(e) => {
                const start = e.target.value;
                setD((x) => ({
                  ...x,
                  startDate: start,
                  // A new trip usually runs Thursday to Sunday: suggest an end date.
                  endDate: !x.endDate && start ? addDays(start, 3) : x.endDate,
                }));
                setSaved(false);
              }}
              required
              error={fieldError('startDate')}
            />
            <Field
              label="Ends"
              type="date"
              value={d.endDate}
              min={d.startDate || undefined}
              onChange={(e) => set('endDate', e.target.value)}
              required
              error={fieldError('endDate')}
            />
          </div>
          {d.startDate && d.endDate && d.endDate >= d.startDate ? (
            <p className="footnote muted">{tripDates(d.startDate, d.endDate, { year: true })}</p>
          ) : null}
          <TextArea
            label="Description"
            value={d.description}
            onChange={(v) => set('description', v)}
            maxLength={TRIP_DESCRIPTION_MAX}
            error={fieldError('description')}
            hint="Optional. Shows on Home below the cover photo."
          />
        </div>
      </Section>

      <Section
        title="Off-ramp location"
        foot="Only the off-ramp is saved, never the campsite. Directions and weather use it."
      >
        <div className="card stack">
          <Field
            label="Off-ramp name"
            value={d.offRampName}
            onChange={(e) => set('offRampName', e.target.value)}
            maxLength={80}
            placeholder="Exit 42 · Old Mine Rd"
          />
          <Field
            label="Coordinates"
            value={d.coordinates}
            onChange={(e) => set('coordinates', e.target.value)}
            inputMode="text"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="34.8461, -116.3209"
            hint={
              mapPoint
                ? formatCoordinates(mapPoint.lat, mapPoint.lon)
                : 'In Google Maps, long-press the off-ramp and copy the numbers.'
            }
            error={typeof offRamp === 'string' && d.coordinates.trim() ? offRamp : null}
          />
          {mapPoint && !offline ? (
            <Suspense fallback={<div className="map map-small" />}>
              <MapView offRamp={mapPoint} label={`Map around ${mapPoint.name}`} zoom={12} />
              <p className="footnote muted">© OpenStreetMap contributors · OpenFreeMap</p>
            </Suspense>
          ) : null}
        </div>
      </Section>

      <OrganizerPicker
        candidates={candidates}
        value={d.organizerIds}
        onChange={(ids) => set('organizerIds', ids)}
      />

      <FormError message={generalError} />
      <Button type="submit" busy={save.isPending}>
        {trip ? 'Save changes' : 'Create trip'}
      </Button>
      {saved && trip ? (
        <p className="field-ok" role="status">
          Saved and logged
        </p>
      ) : null}
      {trip ? (
        <p className="footnote muted center">
          Changes are logged. People going get a “details changed” alert for a new name, dates or
          off-ramp.
        </p>
      ) : null}
    </form>
  );
}

/** "Pick from Media": the trip's photos (ready, not hidden), newest first. */
function MediaCoverSheet({
  trip,
  open,
  onClose,
  onPicked,
}: {
  trip: Trip;
  open: boolean;
  onClose: () => void;
  onPicked: (t: Trip) => void;
}) {
  const timeline = useMediaTimeline(trip.id, { enabled: open });
  const pick = useMutation({
    mutationFn: (mediaId: string) => mediaApi.setCover(trip.id, mediaId),
    onSuccess: (t) => {
      onPicked(t);
      onClose();
    },
  });
  const photos = (timeline.data?.items ?? [])
    .filter((i) => i.type === 'photo' && i.status === 'ready' && !i.hidden && i.thumb)
    .reverse();
  return (
    <Sheet open={open} onClose={onClose} title="Pick a cover">
      {timeline.data ? (
        photos.length ? (
          <div className="stack-sm">
            <ul className="cover-media-grid" aria-label={`Photos in ${trip.name}`}>
              {photos.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className="cover-media-tile"
                    aria-label={`Use as cover: ${tileLabel(p)}`}
                    disabled={pick.isPending}
                    onClick={() => pick.mutate(p.id)}
                  >
                    <img src={p.thumb!} alt="" loading="lazy" decoding="async" />
                  </button>
                </li>
              ))}
            </ul>
            <FormError message={pick.error ? errorMessage(pick.error) : null} />
          </div>
        ) : (
          <p className="callout muted">
            No photos in {trip.name}’s Media yet. Upload some, then pick one here.
          </p>
        )
      ) : timeline.isPending ? (
        <Spinner label="Loading the photos" />
      ) : (
        <Banner tone="info" title="Photos aren’t loading">
          {errorMessage(timeline.error)}
        </Banner>
      )}
    </Sheet>
  );
}

/** The cover: picked on the phone, resized (which also drops the photo's location). */
function CoverSection({ trip }: { trip: Trip }) {
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<{ url: string; accent: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const saved = (t: Trip) => {
    client.setQueryData<TripSetupData>(keys.tripSetup(trip.id), (s) => (s ? { ...s, trip: t } : s));
    void client.invalidateQueries({ queryKey: keys.tripSetup(trip.id) });
    tripsChanged(client);
    // The photo is in use now (it can't be deleted), and the one before isn't.
    mediaChanged(client);
  };
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const photo = await preparePhoto(file, COVER_MAX_PX);
      setPreview({ url: photo.url, accent: photo.colour });
      const q = new URLSearchParams({ accent: photo.colour });
      return (await api.putFile<{ trip: Trip }>(`/api/trips/${trip.id}/cover?${q}`, photo.blob))
        .trip;
    },
    onSuccess: (t) => {
      client.setQueryData<TripSetupData>(keys.tripSetup(trip.id), (s) =>
        s ? { ...s, trip: t } : s,
      );
      tripsChanged(client);
      setPreview(null);
    },
  });
  const remove = useMutation({
    mutationFn: () => api.patch<{ trip: Trip }>(`/api/trips/${trip.id}`, { removeCover: true }),
    onSuccess: (r) => {
      client.setQueryData<TripSetupData>(keys.tripSetup(trip.id), (s) =>
        s ? { ...s, trip: r.trip } : s,
      );
      tripsChanged(client);
    },
  });
  const shown = preview?.url ?? trip.cover?.url ?? null;
  const colours = trip.cover ?? (preview ? { ...accentFrom(preview.accent) } : null);
  // No cover set: the trip shows its most-favorited photo, which only favorites change.
  const automatic = !preview && trip.cover?.source === 'favorite';
  const chosen = !!trip.cover && !automatic;
  return (
    <Section
      title="Cover photo"
      foot="The app takes its accent colour from the photo. No cover? The most-favorited photo is used."
    >
      <div className="card stack">
        <div className="cover-pick">
          <span className="cover-thumb">
            {shown ? (
              <img src={shown} alt="This trip’s cover photo" />
            ) : (
              <ImagePlus size={28} aria-hidden="true" />
            )}
          </span>
          <span className="row-main">
            <strong>
              {automatic ? 'Most-favorited photo' : shown ? 'Cover photo' : 'No cover yet'}
            </strong>
            {automatic ? (
              <span className="footnote muted">Shown until you pick a cover</span>
            ) : null}
            {colours ? (
              <span className="cluster">
                <span
                  className="swatch"
                  aria-hidden="true"
                  style={{ background: colours.accent }}
                />
                <span className="footnote">
                  Colour from this photo ·{' '}
                  {colours.adjusted ? 'adjusted to be easy to read' : 'easy to read'}
                </span>
              </span>
            ) : (
              <span className="footnote muted">
                Home uses the sunset art until there’s a photo.
              </span>
            )}
          </span>
        </div>
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/heic"
          className="visually-hidden"
          aria-label="Choose a cover photo"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) upload.mutate(file);
          }}
        />
        <div className="cluster">
          <Button
            small
            variant="secondary"
            onClick={() => setPicking(true)}
            icon={<Images size={18} aria-hidden="true" />}
          >
            Pick from Media
          </Button>
          <Button
            small
            variant="secondary"
            busy={upload.isPending}
            onClick={() => input.current?.click()}
            icon={<ImagePlus size={18} aria-hidden="true" />}
          >
            {chosen ? 'Change photo' : 'Upload a photo'}
          </Button>
          {chosen ? (
            <Button small variant="quiet" busy={remove.isPending} onClick={() => remove.mutate()}>
              Remove
            </Button>
          ) : null}
        </div>
        <FormError
          message={
            upload.error
              ? isApiError(upload.error)
                ? errorMessage(upload.error)
                : 'That photo couldn’t be read. Try a JPEG or PNG.'
              : remove.error
                ? errorMessage(remove.error)
                : null
          }
        />
      </div>
      <MediaCoverSheet
        trip={trip}
        open={picking}
        onClose={() => setPicking(false)}
        onPicked={saved}
      />
    </Section>
  );
}

function PeopleSection({ data }: { data: TripSetupData }) {
  const me = useMe();
  const client = useQueryClient();
  const [rsvpOpen, setRsvpOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const { trip } = data;
  const refresh = () => {
    void client.invalidateQueries({ queryKey: keys.tripSetup(trip.id) });
    tripsChanged(client);
  };
  const addGuest = useMutation({
    mutationFn: (userId: string) => api.post(`/api/trips/${trip.id}/guests`, { userId }),
    onSuccess: () => {
      setAdding(false);
      refresh();
    },
  });
  const removeGuest = useMutation({
    mutationFn: (userId: string) => api.del(`/api/trips/${trip.id}/guests/${userId}`),
    onSuccess: refresh,
  });
  return (
    <Section title="People" foot="Guest invites (for this trip) are made in Members.">
      <div className="list">
        <RowButton
          title="RSVP list"
          sub={`${trip.rsvp.going.length} ${trip.status === 'past' ? 'went' : 'going'}${
            rsvpLine(trip) ? ` · ${rsvpLine(trip)}` : ''
          }`}
          chevron
          onClick={() => setRsvpOpen(true)}
        />
        {data.guests.map((g) => {
          // A guest who went on a trip that has started keeps it (and their share of its money).
          const went = trip.status !== 'upcoming' && trip.rsvp.going.some((p) => p.id === g.id);
          return (
            <Row
              key={g.id}
              leading={<Avatar person={g} size={32} />}
              title={`${g.nickname} · guest`}
              sub={
                went
                  ? `${trip.status === 'past' ? 'Went on' : 'On'} this trip, so stays on it`
                  : 'Sees this trip, and keeps it after if they went'
              }
              trailing={
                me.isAdmin && !went ? (
                  <Button
                    small
                    variant="quiet"
                    busy={removeGuest.isPending && removeGuest.variables === g.id}
                    aria-label={`Remove ${g.nickname} from this trip`}
                    onClick={() => removeGuest.mutate(g.id)}
                  >
                    Remove
                  </Button>
                ) : null
              }
            />
          );
        })}
        {me.isAdmin && data.otherGuests.length ? (
          <RowButton
            title="Add a guest from another trip"
            chevron
            onClick={() => setAdding(true)}
          />
        ) : null}
      </div>
      <FormError
        message={
          removeGuest.error
            ? errorMessage(removeGuest.error)
            : addGuest.error
              ? errorMessage(addGuest.error)
              : null
        }
      />
      <RsvpListSheet trip={trip} open={rsvpOpen} onClose={() => setRsvpOpen(false)} />
      <Sheet open={adding} onClose={() => setAdding(false)} title="Add a guest">
        <div className="list">
          {data.otherGuests.map((g) => (
            <RowButton
              key={g.id}
              leading={<Avatar person={g} size={32} />}
              title={g.nickname}
              sub={`${g.firstName} ${g.lastName}`}
              onClick={() => addGuest.mutate(g.id)}
              disabled={addGuest.isPending}
            />
          ))}
        </div>
      </Sheet>
    </Section>
  );
}

/**
 * The guest chat window (admins move its last day; others see it): guests see the chat from
 * their RSVP to a week after the trip, unless an admin moves the end.
 */
function GuestChatSection({ trip, onSaved }: { trip: Trip; onSaved: (t: Trip) => void }) {
  const g = trip.guestChat;
  const save = useMutation({
    mutationFn: (guestChatEnd: string | null) =>
      api.put<{ trip: Trip }>(`/api/trips/${trip.id}/guest-chat`, { guestChatEnd }),
    onSuccess: (r) => onSaved(r.trip),
  });
  if (!g) return null;
  const lastDay = save.isPending && save.variables ? save.variables : g.lastDay;
  const usual = defaultLastDay(trip.endDate);
  const move = (days: number) => {
    const next = addDays(lastDay, days);
    save.mutate(next === usual ? null : next);
  };
  return (
    <Section title="Guest chat window">
      <div className="list guest-window">
        <p className="guest-window-intro">From each guest’s RSVP to a week after the trip</p>
        <div className="row guest-window-end">
          <span className="row-main">
            <span className="row-sub">{guestEndRelative(lastDay, trip.endDate)}</span>
            <span className="row-title guest-window-date" aria-live="polite">
              {guestEndDate(lastDay)}
            </span>
          </span>
          {g.canEdit ? (
            <span className="guest-window-steppers">
              <button
                type="button"
                className="stepper-button"
                aria-label="End one day earlier"
                disabled={!canEndEarlier(lastDay, trip.startDate) || save.isPending}
                onClick={() => move(-1)}
              >
                <ChevronLeft size={18} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="stepper-button"
                aria-label="End one day later"
                disabled={save.isPending}
                onClick={() => move(1)}
              >
                <ChevronRight size={18} aria-hidden="true" />
              </button>
            </span>
          ) : null}
        </div>
        {g.canEdit && g.custom ? (
          <div className="row guest-window-reset">
            <Button
              small
              variant="quiet"
              disabled={save.isPending}
              onClick={() => save.mutate(null)}
            >
              Back to a week after
            </Button>
          </div>
        ) : null}
        {g.guests.map((w) => (
          <Row
            key={w.person.id}
            leading={<Avatar person={w.person} size={28} />}
            title={
              <>
                {w.person.nickname} <span className="muted">· guest</span>
              </>
            }
            sub={guestWindowLine(w)}
          />
        ))}
      </div>
      <FormError message={save.error ? errorMessage(save.error) : null} />
      {!g.canEdit ? <p className="section-foot">Admins set the guest chat window.</p> : null}
    </Section>
  );
}

/**
 * Desert Olympics voting (Trip-Setup mockup): opens on the start date (fixed); organizers and
 * admins move the close time half an hour at a time, or back to the default (10 PM the night
 * before the end; on a one-day trip, 10 PM that day). Each move goes in the change log
 * ("Voting closes").
 */
function VotingSection({ data }: { data: TripSetupData }) {
  const client = useQueryClient();
  const now = useNow();
  const v = data.voting;
  const tz = data.trip.timeZone;
  // Like Prizes' Move close time: a one-day trip's vote closes that evening (requirements §12).
  const multiDay = data.trip.endDate > data.trip.startDate;
  const fallback = defaultVotingClose(data.trip);
  const save = useMutation({
    mutationFn: (closesAt: number | null) => prizesApi.moveClose(data.trip.id, closesAt),
    // Stays pending until Trip setup has the new time, so the next step starts from it (not
    // from the time before, while the refetch is still on its way).
    onSuccess: (view) => {
      viewChanged(client, view, data.trip.id);
      return client.invalidateQueries({ queryKey: keys.tripSetup(data.trip.id) });
    },
  });
  // Shows the new time while it saves, like the guest chat window.
  const closesAt = save.isPending && save.variables ? save.variables : v.closesAt;
  const shown = { ...v, closesAt };
  const earlier = stepClose(shown, -1, now);
  const later = stepClose(shown, 1, now);
  return (
    <Section title="Desert Olympics voting">
      <div className="list guest-window">
        <p className="guest-window-intro">
          Opens on the start date; closes {multiDay ? 'the night before the end' : 'that evening'}.
        </p>
        <div className="row">
          <span className="row-main">
            <span className="row-sub">Opens</span>
            <span className="row-title guest-window-date">
              {campDay(v.opensAt, tz)} · trip start
            </span>
          </span>
          <span className="muted voting-lock" role="img" aria-label="Fixed to the start date">
            <Lock size={18} aria-hidden="true" />
          </span>
        </div>
        <div className="row">
          <span className="row-main">
            <span className="row-sub">Closes · camp time</span>
            <span className="row-title guest-window-date" aria-live="polite">
              {closesText(closesAt, tz)}
            </span>
          </span>
          {v.canMove ? (
            <span className="guest-window-steppers">
              <button
                type="button"
                className="stepper-button"
                aria-label="Close 30 minutes earlier"
                disabled={earlier === null || save.isPending}
                onClick={() => earlier !== null && save.mutate(earlier)}
              >
                <Minus size={18} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="stepper-button"
                aria-label="Close 30 minutes later"
                disabled={later === null || save.isPending}
                onClick={() => later !== null && save.mutate(later)}
              >
                <Plus size={18} aria-hidden="true" />
              </button>
            </span>
          ) : null}
        </div>
        {v.canMove && v.moved && fallback > now ? (
          <div className="row guest-window-reset">
            <Button
              small
              variant="quiet"
              disabled={save.isPending}
              onClick={() => save.mutate(null)}
            >
              Back to {campClock(fallback, tz)} {multiDay ? 'the night before' : 'that day'}
            </Button>
          </div>
        ) : null}
      </div>
      <FormError message={save.error ? errorMessage(save.error) : null} />
      {!v.canMove ? (
        <p className="section-foot">
          {closesAt <= now
            ? 'Voting has closed.'
            : 'Organizers and admins can move the close time.'}
        </p>
      ) : null}
    </Section>
  );
}

function ChangeLog({ data }: { data: TripSetupData }) {
  const now = useNow();
  const [all, setAll] = useState(false);
  if (!data.edits.length) return null;
  const shown = all ? data.edits : data.edits.slice(0, 5);
  return (
    <Section title="Change log" foot="Every change to the trip is kept here.">
      <div className="list">
        {shown.map((e) => (
          <Row
            key={e.id}
            title={e.changes
              .map((c) =>
                c.field === 'Trip'
                  ? c.to
                  : c.field === 'Description'
                    ? 'Description changed'
                    : `${c.field}: ${c.to || 'none'}`,
              )
              .join(' · ')}
            sub={`${e.by?.nickname ?? 'Someone'} · ${formatDateTime(e.at, now)}`}
          />
        ))}
        {data.edits.length > 5 && !all ? (
          <RowButton title={`Show all ${data.edits.length} changes`} onClick={() => setAll(true)} />
        ) : null}
      </div>
    </Section>
  );
}

/** "and its 12 photos and videos" for the deletion confirmation. */
function mediaGoes(n: number): string {
  if (!n) return '';
  return n === 1 ? ', and its one photo or video' : `, and its ${n} photos and videos`;
}

function DeleteTrip({ trip, mediaCount }: { trip: Trip; mediaCount: number }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState(false);
  const del = useMutation({
    mutationFn: () => api.del(`/api/trips/${trip.id}`),
    onSuccess: () => {
      tripsChanged(client);
      void navigate('/', { replace: true });
    },
  });
  if (trip.status !== 'upcoming') return null;
  return (
    <>
      <Button
        variant="danger"
        icon={<Trash2 size={20} aria-hidden="true" />}
        onClick={() => {
          del.reset();
          setConfirm(true);
        }}
      >
        Delete this trip
      </Button>
      <Sheet open={confirm} onClose={() => setConfirm(false)} title="Delete this trip?">
        <div className="stack">
          <p className="callout">
            {trip.name} goes away for good, with everyone’s RSVPs, its pools and payments
            {mediaGoes(mediaCount)}. Only trips that haven’t started can be deleted, and not once a
            payment on the trip is confirmed: refund or forgive in Money instead.
          </p>
          <FormError message={del.error ? errorMessage(del.error) : null} />
          <Button variant="danger" busy={del.isPending} onClick={() => del.mutate()}>
            Delete {trip.name}
          </Button>
        </div>
      </Sheet>
    </>
  );
}

/** Edit a trip: organizers and admins. Edits to past trips are logged too. */
export function TripSetup() {
  const { id } = useParams();
  const client = useQueryClient();
  const setup = useTripSetup(id);
  const data = setup.data;
  return (
    <div className="page">
      <NavBar back={{ to: '/', label: 'Home' }} title="Trip setup" heading={false} />
      {!data ? (
        setup.isPending ? (
          <Spinner label="Loading the trip" />
        ) : (
          <Banner tone="info" title="Trip setup isn’t loading">
            {errorMessage(setup.error)}
          </Banner>
        )
      ) : (
        <>
          <div className="stack-sm">
            <p className="footnote muted">{tripYear(data.trip)} trip</p>
            <h1 className="large-title">{data.trip.name}</h1>
            <p className="callout muted">
              Organized by {listNames(data.trip.organizers.map((o) => o.nickname))}. Organizers and
              admins edit this trip.
              {data.trip.guestChat ? ' Admins set the guest chat window.' : ''}
            </p>
          </div>
          <TripForm
            key={data.trip.id}
            trip={data.trip}
            candidates={data.candidates}
            onSaved={(t) => {
              client.setQueryData<TripSetupData>(keys.tripSetup(t.id), (s) =>
                s ? { ...s, trip: t } : s,
              );
              void client.invalidateQueries({ queryKey: keys.tripSetup(t.id) });
              tripsChanged(client);
            }}
          />
          <CoverSection trip={data.trip} />
          <PeopleSection data={data} />
          <VotingSection data={data} />
          <GuestChatSection
            trip={data.trip}
            onSaved={(t) => {
              client.setQueryData<TripSetupData>(keys.tripSetup(t.id), (s) =>
                s ? { ...s, trip: t } : s,
              );
              void client.invalidateQueries({ queryKey: keys.tripSetup(t.id) });
              tripsChanged(client);
            }}
          />
          <ChangeLog data={data} />
          <DeleteTrip trip={data.trip} mediaCount={data.mediaCount} />
        </>
      )}
    </div>
  );
}

/** Create the next trip: admins, and the current trip's organizers. */
export function NewTrip() {
  const navigate = useNavigate();
  const client = useQueryClient();
  const home = useHome();
  const people = usePeople();
  const candidates = (people.data ?? [])
    .filter((p) => p.status === 'active' && p.kind === 'member')
    .map((p) => p as PersonLite);
  const allowed = home.data?.canCreateTrip;
  return (
    <div className="page">
      <NavBar back={{ to: '/', label: 'Home' }} title="New trip" />
      {!home.data || people.isPending ? (
        <Spinner />
      ) : !allowed ? (
        <Banner tone="info" title="Admins create trips">
          Admins and the current trip’s organizers create the next trip.
        </Banner>
      ) : (
        <>
          <p className="callout muted">
            Everyone in the gang gets an alert to answer going or not going. Add a cover photo and
            guests once it’s created.
          </p>
          <TripForm
            trip={null}
            candidates={candidates}
            onSaved={(t) => {
              tripsChanged(client);
              void navigate(`/trips/${t.id}/setup`, { replace: true });
            }}
          />
        </>
      )}
    </div>
  );
}
