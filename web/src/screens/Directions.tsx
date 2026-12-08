import { useParams } from 'react-router';
import { mapLinks, type Trip } from '@dg/shared/client';
import { Navigation } from 'lucide-react';
import { errorMessage } from '../api/client';
import { useTrip } from '../api/queries';
import { Banner, NavBar, Spinner } from '../components/ui';
import { OfflineNote } from './trip/parts';

function DirectionsBody({ trip }: { trip: Trip }) {
  const offRamp = trip.offRamp!;
  const links = mapLinks(offRamp);

  return (
    <>
      <OfflineNote />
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
