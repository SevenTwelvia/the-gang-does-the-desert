import { Suspense, lazy, useState } from 'react';
import { useParams } from 'react-router';
import { useMutation } from '@tanstack/react-query';
import {
  formatCoordinates,
  formatDuration,
  formatMiles,
  mapLinks,
  milesBetween,
  type RoutePreview,
  type Trip,
} from '@dg/shared/client';
import { Copy, LocateFixed, MapPin, Navigation } from 'lucide-react';
import { api, errorMessage, isApiError } from '../api/client';
import { useTrip } from '../api/queries';
import { Banner, Button, FormError, NavBar, Spinner } from '../components/ui';
import { readSaved, useOfflineSince, withSaved } from '../lib/saved';
import { OfflineNote } from './trip/parts';

const MapView = lazy(() => import('./trip/MapView'));

type Point = { lat: number; lon: number };

function locate(): Promise<Point> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(new Error('This browser can’t share its location.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }),
      (e) =>
        reject(
          new Error(
            e.code === e.PERMISSION_DENIED
              ? 'Location is off for this app. Turn it on in your phone’s settings, or use a maps app below.'
              : 'We couldn’t find where you are. Try again in a moment.',
          ),
        ),
      { enableHighAccuracy: false, timeout: 15_000, maximumAge: 5 * 60_000 },
    );
  });
}

function DirectionsBody({ trip }: { trip: Trip }) {
  const offRamp = trip.offRamp!;
  const offline = useOfflineSince() !== null;
  const routeKey = `route:${trip.id}`;
  const [you, setYou] = useState<Point | null>(null);
  const [route, setRoute] = useState<RoutePreview | null>(
    () => readSaved<RoutePreview>(routeKey)?.data ?? null,
  );
  const [copied, setCopied] = useState(false);
  const links = mapLinks(offRamp);
  const coords = formatCoordinates(offRamp.lat, offRamp.lon);

  const find = useMutation({
    mutationFn: async () => {
      const here = await locate();
      setYou(here);
      try {
        const r = await withSaved(routeKey, () =>
          api
            .post<{ route: RoutePreview }>(`/api/trips/${trip.id}/route`, here)
            .then((x) => x.route),
        );
        setRoute(r);
        return null;
      } catch (err) {
        // The straight-line distance still shows; say why the route didn't.
        if (isApiError(err)) return errorMessage(err);
        throw err;
      }
    },
  });

  const straight = you ? milesBetween(you, offRamp) : null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${offRamp.lat}, ${offRamp.lon}`);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Some browsers block the clipboard; the coordinates are on screen to copy by hand.
    }
  };

  return (
    <>
      <OfflineNote />
      <section className="card map-card" aria-label="Route preview">
        {offline ? (
          <p className="map-offline callout muted">
            The map needs signal. The off-ramp and maps buttons below still work.
          </p>
        ) : (
          <Suspense fallback={<div className="map" />}>
            <MapView
              offRamp={offRamp}
              you={you}
              route={route?.line ?? null}
              label={`Map: ${route ? 'the route from where you are' : 'the area'} to ${offRamp.name}`}
              zoom={9}
            />
          </Suspense>
        )}
        <p className="footnote muted">
          © OpenStreetMap contributors · OpenFreeMap · loads through our server, nothing stored
        </p>
      </section>

      <section className="card stack" aria-label="Distance and destination">
        <div className="distance-grid">
          <div>
            <p className="footnote muted">Driving · you → {offRamp.name}</p>
            <p className="title">{route ? formatMiles(route.miles) : '–'}</p>
            <p className="footnote">
              {route ? `about ${formatDuration(route.minutes)}` : 'Tap “Use my location”'}
            </p>
          </div>
          <div>
            <p className="footnote muted">Straight line</p>
            <p className="title">{straight === null ? '–' : formatMiles(straight)}</p>
            <p className="footnote">works without signal</p>
          </div>
        </div>
        <Button
          variant="secondary"
          busy={find.isPending}
          onClick={() => find.mutate()}
          icon={<LocateFixed size={20} aria-hidden="true" />}
        >
          {route ? 'Update from my location' : 'Use my location'}
        </Button>
        {find.data ? <p className="footnote muted">{find.data}</p> : null}
        <FormError
          message={
            find.error
              ? isApiError(find.error)
                ? errorMessage(find.error)
                : find.error.message
              : null
          }
        />
        <p className="footnote muted">
          Only a rough location (about half a mile) goes to the route service, through our server.
        </p>
      </section>

      <section className="card offramp-card" aria-label="The off-ramp">
        <span className="row-icon">
          <MapPin size={20} aria-hidden="true" />
        </span>
        <span className="row-main">
          <strong>{offRamp.name}</strong>
          <span className="row-sub">Closest paved-road off-ramp · saved for offline</span>
          <span className="footnote">{coords}</span>
        </span>
        <Button
          small
          variant="quiet"
          onClick={() => void copy()}
          aria-label="Copy coordinates"
          icon={<Copy size={18} aria-hidden="true" />}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </section>

      <section className="stack-sm" aria-label="Open in your maps app">
        <h2 className="section-title">Open in your maps app</h2>
        <p className="footnote muted">Turn-by-turn to {offRamp.name}</p>
        <div className="maps-links">
          {(
            [
              ['Google Maps', links.google],
              ['Apple Maps', links.apple],
              ['Waze', links.waze],
            ] as const
          ).map(([name, href]) => (
            <a
              key={name}
              className="btn btn-secondary"
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`${name}, opens the app`}
            >
              <Navigation size={18} aria-hidden="true" />
              {name}
            </a>
          ))}
        </div>
      </section>

      <Banner tone="info" title="Directions end at the off-ramp">
        The last stretch to camp isn’t on any map: ask in the group if you’re unsure. Lose signal on
        the drive? {offRamp.name} is saved on this phone. Start directions, or save an offline area
        in your maps app, before you leave.
      </Banner>
    </>
  );
}

export function Directions() {
  const { id = '' } = useParams();
  const trip = useTrip(id);
  const t = trip.data;
  return (
    <div className="page">
      <NavBar
        back={{
          to: t?.status === 'past' ? `/trips/${id}` : '/',
          label: t?.status === 'past' ? t.name : 'Home',
        }}
        title="Getting there"
      />
      {t ? (
        t.offRamp ? (
          <DirectionsBody trip={t} />
        ) : (
          <Banner tone="info" title="No off-ramp yet">
            Directions show once the organizers add the off-ramp location.
          </Banner>
        )
      ) : trip.isPending ? (
        <Spinner label="Loading the trip" />
      ) : (
        <Banner tone="info" title="Directions aren’t loading">
          {errorMessage(trip.error)}
        </Banner>
      )}
    </div>
  );
}
