// The map (MapLibre with OpenFreeMap tiles, all loaded through our server so the CSP can stay
// 'self'). This module and MapLibre load only when a map is first shown, and aren't saved for
// offline: the map needs signal.

import { useEffect, useRef, useState } from 'react';
import type { FeatureCollection } from 'geojson';
import { Map as MapLibre, setWorkerUrl, type GeoJSONSource } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';

setWorkerUrl(workerUrl);

type Point = { lat: number; lon: number };

const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] };

function pin(offRamp: Point): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {},
        geometry: { type: 'Point', coordinates: [offRamp.lon, offRamp.lat] },
      },
    ],
  };
}

function accentColour(): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  return /^#[0-9a-f]{6}$/i.test(v) ? v : '#bf5522';
}

export default function MapView({
  offRamp,
  label,
  zoom = 12,
}: {
  offRamp: Point;
  label: string;
  zoom?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibre | null>(null);
  /** Draws the pin; set by the effect below, run once the map has loaded. */
  const draw = useRef<(() => void) | null>(null);
  const ready = useRef(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!box.current) return;
    let m: MapLibre;
    try {
      m = new MapLibre({
        container: box.current,
        style: `${window.location.origin}/api/map/style.json`,
        center: [offRamp.lon, offRamp.lat],
        zoom,
        attributionControl: false,
        cooperativeGestures: true,
      });
    } catch {
      // No WebGL on this device: say so (after this render, not during it).
      const t = window.setTimeout(() => setFailed(true));
      return () => window.clearTimeout(t);
    }
    map.current = m;
    m.on('error', (e) => {
      // A missing tile isn't worth a message; a style that won't load is.
      if (!m.isStyleLoaded() && !m.loaded()) setFailed(Boolean(e.error));
    });
    m.on('load', () => {
      const accent = accentColour();
      m.addSource('pins', { type: 'geojson', data: EMPTY });
      m.addLayer({
        id: 'pins',
        type: 'circle',
        source: 'pins',
        paint: {
          'circle-radius': 9,
          'circle-color': accent,
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 3,
        },
      });
      ready.current = true;
      setFailed(false);
      draw.current?.();
    });
    return () => {
      m.remove();
      map.current = null;
      ready.current = false;
    };
    // The map is made once; its contents follow the props below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    draw.current = () => {
      const m = map.current;
      if (!m) return;
      (m.getSource('pins') as GeoJSONSource | undefined)?.setData(pin(offRamp));
      m.jumpTo({ center: [offRamp.lon, offRamp.lat], zoom });
    };
    if (ready.current) draw.current();
  }, [offRamp, zoom]);

  return (
    <div className="map-wrap">
      <div ref={box} className="map" role="img" aria-label={label} />
      {failed ? <p className="map-failed footnote">The map isn’t loading right now.</p> : null}
    </div>
  );
}
