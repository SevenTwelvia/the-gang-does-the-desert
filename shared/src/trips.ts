import type { GuestWindow } from './chat';
import { contrastRatio, mix } from './people';
import { addDays, daysBetween, todayIn } from './dates';
import type { Person } from './types';
import type { WeatherAlert } from './weather';
import type { HomeMoney } from './money';
import type { HomeMedia } from './media';
import type { HomePrizes } from './prizes';

export type RsvpStatus = 'going' | 'not_going';
/** Where a trip is, by camp's calendar. */
export type TripStatus = 'upcoming' | 'during' | 'past';

export type PersonLite = Pick<
  Person,
  'id' | 'nickname' | 'firstName' | 'lastName' | 'color' | 'avatarUrl' | 'kind'
>;

/** The closest paved-road off-ramp to camp. No campsite pin is ever stored. */
export interface OffRamp {
  name: string;
  lat: number;
  lon: number;
}

export interface TripCover {
  url: string;
  /** The app's accent for this trip, taken from the photo and made easy to read. */
  accent: string;
  /** Accent text on light backgrounds, and on dark ones. */
  accentInk: string;
  accentInkDark: string;
  /** The photo's own colour needed darkening (or lightening) to be easy to read. */
  adjusted: boolean;
  /**
   * Where it comes from: uploaded in Trip setup, picked from the trip's Media, or (no cover set)
   * the trip's most-favorited photo, which only changes by favoriting.
   */
  source: 'upload' | 'media' | 'favorite';
  /** The Media item it shows ('media' and 'favorite'). */
  mediaId: string | null;
}

export interface TripSummary {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  timeZone: string;
  status: TripStatus;
  cover: TripCover | null;
  goingCount: number;
  /** Desert Olympics categories the ceremony has revealed that have a winner (0 before). */
  awardsCount: number;
}

export interface TripRsvps {
  mine: RsvpStatus | null;
  going: PersonLite[];
  notGoing: PersonLite[];
  /** Members (and invited guests) who haven't answered. Empty once the trip is over. */
  noAnswer: PersonLite[];
}

export interface Trip extends TripSummary {
  description: string;
  offRamp: OffRamp | null;
  organizers: PersonLite[];
  rsvp: TripRsvps;
  /** Organizers of this trip and admins. */
  canEdit: boolean;
  /** Members and this trip's guests, until it ends. */
  canRsvp: boolean;
  /**
   * The guest chat window (requirements §3): its last day (YYYY-MM-DD, camp time), whether an
   * admin moved it, and each guest's window. Null for guests.
   */
  guestChat: {
    lastDay: string;
    custom: boolean;
    guests: GuestWindow[];
    /** Admins move the last day. */
    canEdit: boolean;
  } | null;
  /** Day 2 of 4 during the trip; null otherwise. */
  dayNumber: number | null;
  dayCount: number;
  createdAt: number;
}

export interface TripChange {
  field: string;
  from: string;
  to: string;
}

export interface TripEdit {
  id: string;
  at: number;
  by: PersonLite | null;
  changes: TripChange[];
}

/** What Trip setup shows: the trip, its change log and who can be added. */
export interface TripSetupData {
  trip: Trip;
  edits: TripEdit[];
  /** This trip's guests (from guest invites, or added by an admin). */
  guests: PersonLite[];
  /** Members who can be made organizers. */
  candidates: PersonLite[];
  /** Guests from other trips an admin can add to this one. */
  otherGuests: PersonLite[];
  /** Photos and videos in the trip's Media (deleting the trip erases them; the confirmation says how many). */
  mediaCount: number;
  /**
   * Desert Olympics voting (requirements §9): opens on the start date; closes at closesAt
   * (moved: an organizer or admin changed it). canMove until the ceremony starts.
   */
  voting: { opensAt: number; closesAt: number; moved: boolean; latest: number; canMove: boolean };
}

export type HomeMode = 'none' | 'before' | 'during' | 'after';

export interface HomeData {
  /** The current trip: the latest one, until the next is created. */
  current: Trip | null;
  mode: HomeMode;
  /** Earlier trips, newest first. */
  past: TripSummary[];
  /** Admins, and organizers of the current trip. */
  canCreateTrip: boolean;
  /** NWS alerts for camp that this person hasn't hidden. */
  alerts: WeatherAlert[];
  /** Alerts this person hid (so "Undo" can show them again). */
  hiddenAlerts: WeatherAlert[];
  /** The money card (current trip) and the Money tab's badge; null with no trip. */
  money: HomeMoney | null;
  /** The current trip's Media (count and the top of Best of); null with no trip. */
  media: HomeMedia | null;
  /** The current trip's Desert Olympics (Vote on Home, the winners strip); null with no trip. */
  prizes: HomePrizes | null;
}

export interface RoutePreview {
  miles: number;
  minutes: number;
  /** [lon, lat] points along the way, simplified. */
  line: [number, number][];
}

export const TRIP_NAME_MAX = 60;
export const TRIP_DESCRIPTION_MAX = 5000;
export const OFFRAMP_NAME_MAX = 80;
export const TRIP_DAYS_MAX = 21;
export const ORGANIZERS_MIN = 1;
export const ORGANIZERS_MAX = 3;
/** Covers are resized on the phone to this many pixels on the long side. */
export const COVER_MAX_PX = 2000;
export const COVER_MAX_BYTES = 4 * 1024 * 1024;
/** Weather warnings are pushed from this many days before a trip through its end. */
export const ALERT_PUSH_DAYS_BEFORE = 14;
/** The date picker on Weather looks at up to this many days at once. */
export const WEATHER_RANGE_MAX = 14;

/** Upcoming, during or past, by camp's calendar. */
export function tripStatus(
  t: { startDate: string; endDate: string; timeZone: string },
  now: number,
): TripStatus {
  const today = todayIn(t.timeZone, now);
  if (today < t.startDate) return 'upcoming';
  if (today > t.endDate) return 'past';
  return 'during';
}

/** Days from today to the start date at camp. */
export function daysUntil(t: { startDate: string; timeZone: string }, now: number): number {
  return daysBetween(todayIn(t.timeZone, now), t.startDate);
}

/** Whether NWS warnings are pushed now: from 2 weeks before the trip through its last day. */
export function inAlertWindow(
  t: { startDate: string; endDate: string; timeZone: string },
  now: number,
): boolean {
  const today = todayIn(t.timeZone, now);
  return today >= addDays(t.startDate, -ALERT_PUSH_DAYS_BEFORE) && today <= t.endDate;
}

/**
 * The trip's accent from its cover photo's colour. Buttons put white text on `accent`, and
 * accent text sits on the light or dark page, so each is moved just far enough to read easily
 * (WCAG 4.5:1).
 */
export function accentFrom(hex: string): Omit<TripCover, 'url' | 'source' | 'mediaId'> {
  const base = /^#[0-9a-f]{6}$/i.test(hex) ? hex.toLowerCase() : '#bf5522';
  const toward = (target: string, against: string) => {
    for (let i = 0; i <= 20; i++) {
      const c = mix(base, 1 - i / 20, target);
      if (contrastRatio(c, against) >= 4.5) return { c, moved: i > 0 };
    }
    return { c: target, moved: true };
  };
  const accent = toward('#000000', '#ffffff');
  const ink = toward('#000000', '#f5f3f0');
  const inkDark = toward('#ffffff', '#1c1917');
  return {
    accent: accent.c,
    accentInk: ink.c,
    accentInkDark: inkDark.c,
    adjusted: accent.moved,
  };
}

/** US bounds, roughly (Hawaii to Maine, Florida Keys to Alaska). Camp is always in the US. */
export function inUS(lat: number, lon: number): boolean {
  return lat >= 18 && lat <= 72 && lon >= -180 && lon <= -64;
}

/**
 * Reads coordinates as people paste them: "34.8461, -116.3209" (Google Maps) or
 * "34.8461° N, 116.3209° W".
 */
export function parseCoordinates(input: string): { lat: number; lon: number } | null {
  const s = input.trim().replace(/[()]/g, '');
  const dir = s.match(/^(-?\d+(?:\.\d+)?)\s*°?\s*([NS])?[\s,]+(-?\d+(?:\.\d+)?)\s*°?\s*([EW])?$/i);
  if (!dir) return null;
  let lat = Number(dir[1]);
  let lon = Number(dir[3]);
  if (dir[2]?.toUpperCase() === 'S') lat = -Math.abs(lat);
  if (dir[4]?.toUpperCase() === 'W') lon = -Math.abs(lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat: round(lat, 5), lon: round(lon, 5) };
}

export function round(n: number, places: number): number {
  const f = 10 ** places;
  return Math.round(n * f) / f;
}

/** "34.8461° N, 116.3209° W" */
export function formatCoordinates(lat: number, lon: number): string {
  return `${Math.abs(lat).toFixed(4)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(4)}° ${
    lon >= 0 ? 'E' : 'W'
  }`;
}

/** Turn-by-turn in the phone's own maps app. */
export function mapLinks(p: { lat: number; lon: number }): {
  google: string;
  apple: string;
  waze: string;
} {
  const ll = `${p.lat},${p.lon}`;
  return {
    google: `https://www.google.com/maps/dir/?api=1&destination=${ll}&travelmode=driving`,
    apple: `https://maps.apple.com/?daddr=${ll}&dirflg=d`,
    waze: `https://waze.com/ul?ll=${ll}&navigate=yes`,
  };
}

/** "4 h 40 min", "35 min". */
export function formatDuration(minutes: number): string {
  const m = Math.round(minutes);
  if (m < 60) return `${Math.max(1, m)} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/** "287 mi", "12 mi", "0.4 mi". */
export function formatMiles(miles: number): string {
  if (miles < 10) return `${Math.round(miles * 10) / 10} mi`;
  return `${Math.round(miles).toLocaleString('en-US')} mi`;
}
