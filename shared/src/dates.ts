// Calendar dates ("2028-01-27") and camp-local time, without dependencies.
// Trips are kept as calendar dates in camp's time zone, so a trip is the same days for everyone.

export const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Whether the string is a real calendar date (2028-02-30 isn't). */
export function isDate(s: string): boolean {
  if (!DATE_PATTERN.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function utc(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

export function addDays(date: string, n: number): string {
  return new Date(utc(date) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from a to b (b later = positive). */
export function daysBetween(a: string, b: string): number {
  return Math.round((utc(b) - utc(a)) / DAY_MS);
}

/** Every date from `from` to `to`, inclusive. */
export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** 0 = Sunday … 6 = Saturday. */
export function weekday(date: string): number {
  return new Date(utc(date)).getUTCDay();
}

const partsCache = new Map<string, Intl.DateTimeFormat>();
function partsFormat(timeZone: string): Intl.DateTimeFormat {
  let f = partsCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    partsCache.set(timeZone, f);
  }
  return f;
}

/** Whether the name is a time zone this JavaScript engine knows. */
export function isTimeZone(tz: string): boolean {
  try {
    partsFormat(tz);
    return true;
  } catch {
    return false;
  }
}

/** The wall-clock date and time in a time zone at a moment. */
export function zonedParts(
  ms: number,
  timeZone: string,
): { date: string; hour: number; minute: number; second: number } {
  const p: Record<string, string> = {};
  for (const part of partsFormat(timeZone).formatToParts(ms)) p[part.type] = part.value;
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    hour: Number(p.hour),
    minute: Number(p.minute),
    second: Number(p.second),
  };
}

/** Today's date at camp. */
export function todayIn(timeZone: string, now: number): string {
  return zonedParts(now, timeZone).date;
}

/** Minutes the zone is ahead of UTC at a moment (Pacific in winter: -480). */
export function zoneOffsetMinutes(ms: number, timeZone: string): number {
  const p = zonedParts(ms, timeZone);
  const asUtc = utc(p.date) + ((p.hour * 60 + p.minute) * 60 + p.second) * 1000;
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
}

/** The moment a wall-clock time happens in a zone (e.g. midnight at camp on the start date). */
export function zonedTime(date: string, minutesOfDay: number, timeZone: string): number {
  const guess = utc(date) + minutesOfDay * 60_000;
  // Two passes settle daylight-saving changes.
  let t = guess - zoneOffsetMinutes(guess, timeZone) * 60_000;
  t = guess - zoneOffsetMinutes(t, timeZone) * 60_000;
  return t;
}

/** "Thu" */
export function weekdayShort(date: string): string {
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][weekday(date)]!;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Jan 27" */
export function monthDay(date: string): string {
  return `${MONTHS[Number(date.slice(5, 7)) - 1]} ${Number(date.slice(8, 10))}`;
}

/** "Thu, Jan 27" */
export function dayLabel(date: string): string {
  return `${weekdayShort(date)}, ${monthDay(date)}`;
}

/**
 * A trip's dates the way people say them: "Thu, Jan 27 – Sun, Jan 30", with the year when asked
 * for or when the trip crosses into a new year.
 */
export function tripDates(start: string, end: string, opts: { year?: boolean } = {}): string {
  const crossesYear = start.slice(0, 4) !== end.slice(0, 4);
  const startText = dayLabel(start) + (crossesYear ? `, ${start.slice(0, 4)}` : '');
  const endText = dayLabel(end) + (opts.year || crossesYear ? `, ${end.slice(0, 4)}` : '');
  return start === end ? endText : `${startText} – ${endText}`;
}

/** "Jan 28 – 31" (same month) or "Jan 30 – Feb 2". */
export function shortRange(start: string, end: string): string {
  if (start === end) return monthDay(start);
  if (start.slice(0, 7) === end.slice(0, 7)) return `${monthDay(start)} – ${Number(end.slice(8))}`;
  return `${monthDay(start)} – ${monthDay(end)}`;
}
