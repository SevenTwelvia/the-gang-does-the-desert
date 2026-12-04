// Sun and moon for stargazing: sunrise, sunset, twilight, moon phase, moonrise and moonset.
// Worked out from the date and the off-ramp's position, so it needs no outside service and works
// for any date. The formulas are the standard low-precision ones (accurate to a minute or two),
// as published by Astronomy Answers (aa.quae.nl) and used by many apps.

const RAD = Math.PI / 180;
const DAY_MS = 86_400_000;
const J1970 = 2440588;
const J2000 = 2451545;
const OBLIQUITY = RAD * 23.4397;

const toJulian = (ms: number) => ms / DAY_MS - 0.5 + J1970;
const fromJulian = (j: number) => (j + 0.5 - J1970) * DAY_MS;
const toDays = (ms: number) => toJulian(ms) - J2000;

const rightAscension = (l: number, b: number) =>
  Math.atan2(Math.sin(l) * Math.cos(OBLIQUITY) - Math.tan(b) * Math.sin(OBLIQUITY), Math.cos(l));
const declination = (l: number, b: number) =>
  Math.asin(Math.sin(b) * Math.cos(OBLIQUITY) + Math.cos(b) * Math.sin(OBLIQUITY) * Math.sin(l));
const altitude = (H: number, phi: number, dec: number) =>
  Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
const siderealTime = (d: number, lw: number) => RAD * (280.16 + 360.9856235 * d) - lw;

function astroRefraction(h: number): number {
  const alt = h < 0 ? 0 : h;
  return 0.0002967 / Math.tan(alt + 0.00312536 / (alt + 0.08901179));
}

const solarMeanAnomaly = (d: number) => RAD * (357.5291 + 0.98560028 * d);
function eclipticLongitude(M: number): number {
  const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  return M + C + RAD * 102.9372 + Math.PI;
}
function sunCoords(d: number) {
  const L = eclipticLongitude(solarMeanAnomaly(d));
  return { dec: declination(L, 0), ra: rightAscension(L, 0) };
}

// ---- Sun times ----

const J0 = 0.0009;
const julianCycle = (d: number, lw: number) => Math.round(d - J0 - lw / (2 * Math.PI));
const approxTransit = (Ht: number, lw: number, n: number) => J0 + (Ht + lw) / (2 * Math.PI) + n;
const solarTransitJ = (ds: number, M: number, L: number) =>
  J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
function hourAngle(h: number, phi: number, d: number): number {
  return Math.acos((Math.sin(h) - Math.sin(phi) * Math.sin(d)) / (Math.cos(phi) * Math.cos(d)));
}

export interface SunTimes {
  /** Times as milliseconds since 1970; null when the sun doesn't cross that angle that day. */
  sunrise: number | null;
  sunset: number | null;
  /** End of civil twilight: too dark to set up a tent without a light. */
  civilDusk: number | null;
  /** End of astronomical twilight: properly dark skies (if the moon allows). */
  astroDusk: number | null;
  /** Start of astronomical twilight in the morning. */
  astroDawn: number | null;
  solarNoon: number;
}

/**
 * Sun times for the solar day nearest a moment. Pass local noon at camp (see `zonedTime`) to get
 * that calendar day's times.
 */
export function sunTimes(ms: number, lat: number, lon: number): SunTimes {
  const lw = RAD * -lon;
  const phi = RAD * lat;
  const d = toDays(ms);
  const n = julianCycle(d, lw);
  const ds = approxTransit(0, lw, n);
  const M = solarMeanAnomaly(ds);
  const L = eclipticLongitude(M);
  const dec = declination(L, 0);
  const Jnoon = solarTransitJ(ds, M, L);

  const pair = (angle: number): [number | null, number | null] => {
    const w = hourAngle(angle * RAD, phi, dec);
    if (Number.isNaN(w)) return [null, null];
    const a = approxTransit(w, lw, n);
    const Jset = solarTransitJ(a, M, L);
    const Jrise = Jnoon - (Jset - Jnoon);
    return [fromJulian(Jrise), fromJulian(Jset)];
  };
  const [sunrise, sunset] = pair(-0.833);
  const [, civilDusk] = pair(-6);
  const [astroDawn, astroDusk] = pair(-18);
  return { sunrise, sunset, civilDusk, astroDusk, astroDawn, solarNoon: fromJulian(Jnoon) };
}

// ---- Moon ----

function moonCoords(d: number) {
  const L = RAD * (218.316 + 13.176396 * d);
  const M = RAD * (134.963 + 13.064993 * d);
  const F = RAD * (93.272 + 13.22935 * d);
  const l = L + RAD * 6.289 * Math.sin(M);
  const b = RAD * 5.128 * Math.sin(F);
  const dt = 385001 - 20905 * Math.cos(M);
  return { ra: rightAscension(l, b), dec: declination(l, b), dist: dt };
}

function moonAltitude(ms: number, lat: number, lon: number): number {
  const lw = RAD * -lon;
  const phi = RAD * lat;
  const d = toDays(ms);
  const c = moonCoords(d);
  const H = siderealTime(d, lw) - c.ra;
  const h = altitude(H, phi, c.dec);
  return h + astroRefraction(h);
}

export interface MoonInfo {
  /** 0 to 1: how much of the moon is lit. */
  illumination: number;
  /** 0 = new, 0.25 = first quarter, 0.5 = full, 0.75 = last quarter. */
  phase: number;
  name: string;
}

export function moonInfo(ms: number): MoonInfo {
  const d = toDays(ms);
  const s = sunCoords(d);
  const m = moonCoords(d);
  const sdist = 149598000;
  const phi = Math.acos(
    Math.sin(s.dec) * Math.sin(m.dec) + Math.cos(s.dec) * Math.cos(m.dec) * Math.cos(s.ra - m.ra),
  );
  const inc = Math.atan2(sdist * Math.sin(phi), m.dist - sdist * Math.cos(phi));
  const angle = Math.atan2(
    Math.cos(s.dec) * Math.sin(s.ra - m.ra),
    Math.sin(s.dec) * Math.cos(m.dec) - Math.cos(s.dec) * Math.sin(m.dec) * Math.cos(s.ra - m.ra),
  );
  const illumination = (1 + Math.cos(inc)) / 2;
  const phase = 0.5 + (0.5 * inc * (angle < 0 ? -1 : 1)) / Math.PI;
  return { illumination, phase, name: moonPhaseName(phase) };
}

export function moonPhaseName(phase: number): string {
  const p = ((phase % 1) + 1) % 1;
  if (p < 0.03 || p > 0.97) return 'New moon';
  if (p < 0.22) return 'Waxing crescent';
  if (p < 0.28) return 'First quarter';
  if (p < 0.47) return 'Waxing gibbous';
  if (p < 0.53) return 'Full moon';
  if (p < 0.72) return 'Waning gibbous';
  if (p < 0.78) return 'Last quarter';
  return 'Waning crescent';
}

/**
 * Moonrise and moonset in the 24 hours from `startMs` (pass midnight at camp). Either can be
 * null: some days the moon only rises, or only sets.
 */
export function moonTimes(
  startMs: number,
  lat: number,
  lon: number,
): { rise: number | null; set: number | null } {
  const hc = 0.133 * RAD;
  const hourMs = 3_600_000;
  let h0 = moonAltitude(startMs, lat, lon) - hc;
  let rise: number | null = null;
  let set: number | null = null;
  for (let i = 1; i <= 24; i += 2) {
    const h1 = moonAltitude(startMs + i * hourMs, lat, lon) - hc;
    const h2 = moonAltitude(startMs + (i + 1) * hourMs, lat, lon) - hc;
    // A parabola through the three points finds where the altitude crosses the horizon.
    const a = (h0 + h2) / 2 - h1;
    const b = (h2 - h0) / 2;
    const xe = -b / (2 * a);
    const ye = (a * xe + b) * xe + h1;
    const disc = b * b - 4 * a * h1;
    let roots = 0;
    let x1 = 0;
    let x2 = 0;
    if (disc >= 0) {
      const dx = Math.sqrt(disc) / (Math.abs(a) * 2);
      x1 = xe - dx;
      x2 = xe + dx;
      if (Math.abs(x1) <= 1) roots++;
      if (Math.abs(x2) <= 1) roots++;
      if (x1 < -1) x1 = x2;
    }
    if (roots === 1) {
      if (h0 < 0) rise ??= startMs + (i + x1) * hourMs;
      else set ??= startMs + (i + x1) * hourMs;
    } else if (roots === 2) {
      rise ??= startMs + (i + (ye < 0 ? x2 : x1)) * hourMs;
      set ??= startMs + (i + (ye < 0 ? x1 : x2)) * hourMs;
    }
    if (rise !== null && set !== null) break;
    h0 = h2;
  }
  return { rise, set };
}

/** Straight-line distance in miles (works with no signal). */
export function milesBetween(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const R = 3958.8;
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
