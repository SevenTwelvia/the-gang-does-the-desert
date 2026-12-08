import { Suspense, lazy, useState } from 'react';
import { useParams } from 'react-router';
import { formatCoordinates, mapLinks, type Trip } from '@dg/shared/client';
import { Copy, MapPin, Navigation } from 'lucide-react';
import { errorMessage } from '../api/client';
import { useTrip } from '../api/queries';
import { Banner, Button, NavBar, Spinner } from '../components/ui';
import { useOfflineSince } from '../lib/saved';
import { OfflineNote } from './trip/parts';

const MapView = lazy(() => import('./trip/MapView'));

function DirectionsBody({ trip }: { trip: Trip }) {
  const offRamp = trip.offRamp!;
  const offline = useOfflineSince() !== null;
  const [copied, setCopied] = useState(false);
  const links = mapLinks(offRamp);
  const coords = formatCoordinates(offRamp.lat, offRamp.lon);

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
      <section className="card map-card" aria-label="Map">
        {offline ? (
          <p className="map-offline callout muted">
            The map needs signal. The off-ramp and maps buttons below still work.
          </p>
        ) : (
          <Suspense fallback={<div className="map" />}>
            <MapView offRamp={offRamp} label={`Map of the area around ${offRamp.name}`} zoom={9} />
          </Suspense>
        )}
        <p className="footnote muted">
          © OpenStreetMap contributors · OpenFreeMap · loads through our server, nothing stored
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
