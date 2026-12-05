// The small map inside a live location bubble (design/mockups/Chat.dc.html): where the sharer
// is, and the current trip's off-ramp when there is one. Not interactive. Loaded only when an
// active share is on screen (like screens/trip/MapView.tsx, MapLibre comes with it and isn't
// saved for offline).

import { useEffect, useRef, useState } from 'react';
import type { FeatureCollection } from 'geojson';
import { LngLatBounds, Map as MapLibre, setWorkerUrl, type GeoJSONSource } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { ChatMessage } from '@dg/shared/client';
import { MapPin } from 'lucide-react';
import { useHome } from '../../api/queries';

setWorkerUrl(workerUrl);

type Point = { lat: number; lon: number };

function pins(here: Point, offRamp: Point | null): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: [
      ...(offRamp
        ? [
            {
              type: 'Feature' as const,
              properties: { kind: 'offramp' },
              geometry: { type: 'Point' as const, coordinates: [offRamp.lon, offRamp.lat] },
            },
          ]
        : []),
      {
        type: 'Feature' as const,
        properties: { kind: 'here' },
        geometry: { type: 'Point' as const, coordinates: [here.lon, here.lat] },
      },
    ],
  };
}

function accentColour(): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  return /^#[0-9a-f]{6}$/i.test(v) ? v : '#bf5522';
}

export default function LocationMap({ m }: { m: ChatMessage }) {
  const loc = m.location!;
  const home = useHome();
  const trip = home.data && home.data.mode !== 'none' ? home.data.current : null;
  const offRamp = trip?.offRamp ?? null;
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibre | null>(null);
  const ready = useRef(false);
  const draw = useRef<(() => void) | null>(null);
  const [failed, setFailed] = useState(false);
  const here = loc.lat !== null && loc.lon !== null ? { lat: loc.lat, lon: loc.lon } : null;
  const name = m.author?.nickname ?? 'Someone';
  const label = `Map: ${name}${
    loc.milesToOffRamp !== null && offRamp
      ? `, ${Math.round(loc.milesToOffRamp)} miles from the ${offRamp.name} off-ramp`
      : ''
  }`;

  useEffect(() => {
    if (!box.current || !here) return;
    let mapInstance: MapLibre;
    try {
      mapInstance = new MapLibre({
        container: box.current,
        style: `${window.location.origin}/api/map/style.json`,
        center: [here.lon, here.lat],
        zoom: 11,
        interactive: false,
        attributionControl: false,
      });
    } catch {
      const t = window.setTimeout(() => setFailed(true));
      return () => window.clearTimeout(t);
    }
    const mm = mapInstance;
    map.current = mm;
    mm.on('error', (e) => {
      if (!mm.isStyleLoaded() && !mm.loaded()) setFailed(Boolean(e.error));
    });
    mm.on('load', () => {
      mm.addSource('pins', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      mm.addLayer({
        id: 'pins',
        type: 'circle',
        source: 'pins',
        paint: {
          'circle-radius': ['match', ['get', 'kind'], 'here', 6, 5],
          'circle-color': ['match', ['get', 'kind'], 'here', '#2563eb', accentColour()],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2,
        },
      });
      ready.current = true;
      draw.current?.();
    });
    return () => {
      mm.remove();
      map.current = null;
      ready.current = false;
    };
    // The map is made once; the pins follow the position below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [here === null]);

  const lat = here?.lat;
  const lon = here?.lon;
  const rampLat = offRamp?.lat;
  const rampLon = offRamp?.lon;
  useEffect(() => {
    draw.current = () => {
      const mm = map.current;
      if (!mm || lat === undefined || lon === undefined) return;
      const ramp =
        rampLat !== undefined && rampLon !== undefined ? { lat: rampLat, lon: rampLon } : null;
      (mm.getSource('pins') as GeoJSONSource | undefined)?.setData(pins({ lat, lon }, ramp));
      // Close enough to the off-ramp: both show; far away: just the sharer.
      if (ramp && (loc.milesToOffRamp ?? Infinity) < 60) {
        const bounds = new LngLatBounds([lon, lat], [lon, lat]).extend([ramp.lon, ramp.lat]);
        mm.fitBounds(bounds, { padding: 14, animate: false, maxZoom: 12 });
      } else {
        mm.jumpTo({ center: [lon, lat], zoom: 11 });
      }
    };
    if (ready.current) draw.current();
  }, [lat, lon, rampLat, rampLon, loc.milesToOffRamp]);

  if (!here || failed) return <MapPin size={28} aria-hidden="true" />;
  return <div ref={box} className="location-minimap" role="img" aria-label={label} />;
}
