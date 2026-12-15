import { useParams, useSearchParams } from 'react-router';
import { inAlertWindow, type Trip } from '@dg/shared/client';
import { ShieldCheck } from 'lucide-react';
import { errorMessage } from '../api/client';
import { useHome, useTrip, useWeather } from '../api/queries';
import { Banner, NavBar, Spinner } from '../components/ui';
import { tripPhase } from '../lib/weatherWords';
import { useNow } from '../session';
import { AlertBanners, OfflineNote, PAST_WEATHER_CREDIT, WEATHER_CREDIT } from './trip/parts';
import { WeatherView } from './weather/parts';

function WeatherBody({ trip }: { trip: Trip }) {
  const [params] = useSearchParams();
  const initialDay = params.get('day');
  const now = useNow();
  const home = useHome();
  const weather = useWeather(trip.offRamp ? trip.id : undefined);
  const r = weather.data;
  const phase = tripPhase(trip, now);
  // Warnings come with Home's data, for the trip Home is about.
  const homeData = phase !== 'after' && home.data?.current?.id === trip.id ? home.data : null;
  const warned = Boolean(homeData?.alerts.length);

  return (
    <>
      <NavBar
        back={{
          to: phase === 'after' ? `/trips/${trip.id}` : '/',
          label: phase === 'after' ? trip.name : 'Home',
        }}
        title="Weather"
      />
      <OfflineNote />
      {!trip.offRamp ? (
        <Banner tone="info" title="No off-ramp yet">
          Weather shows once the trip has an off-ramp location.
        </Banner>
      ) : !r ? (
        weather.isPending ? (
          <Spinner label="Loading the weather" />
        ) : (
          <Banner tone="info" title="Weather isn’t loading">
            {errorMessage(weather.error)}
          </Banner>
        )
      ) : (
        <>
          {homeData ? <AlertBanners home={homeData} /> : null}
          <WeatherView trip={trip} report={r} now={now} initialDay={initialDay} />
          {phase !== 'after' && !warned ? (
            <p className="wx-safe">
              <ShieldCheck size={18} aria-hidden="true" />
              {inAlertWindow(trip, now)
                ? 'No weather warnings for camp.'
                : 'Weather warnings for camp show here from 2 weeks before the trip.'}
            </p>
          ) : null}
          <p className="footnote wx-credit">
            {phase === 'after' ? PAST_WEATHER_CREDIT : WEATHER_CREDIT}
          </p>
        </>
      )}
    </>
  );
}

export function Weather() {
  const { id = '' } = useParams();
  const trip = useTrip(id);
  return (
    <div className="page page-weather">
      {trip.data ? (
        <WeatherBody trip={trip.data} />
      ) : trip.isPending ? (
        <Spinner label="Loading the trip" />
      ) : (
        <>
          <NavBar back={{ to: '/', label: 'Home' }} title="Weather" />
          <Banner tone="info" title="Weather isn’t loading">
            {errorMessage(trip.error)}
          </Banner>
        </>
      )}
    </div>
  );
}
