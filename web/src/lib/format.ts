const DAY = 24 * 60 * 60 * 1000;

const dateFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const dateYearFmt = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const monthYearFmt = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

/** "2028 · Golden Hour": a trip with its year (trip names come back from year to year). */
export const tripLabel = (t: { startDate: string; name: string }) =>
  `${t.startDate.slice(0, 4)} · ${t.name}`;

/** "Jan 15" this year, "Jan 15, 2026" otherwise. */
export function formatDate(ms: number, now: number): string {
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  return (sameYear ? dateFmt : dateYearFmt).format(ms);
}

/** "Jan 2027", as in "set by Rattler, Jan 2027". */
export function formatMonthYear(ms: number): string {
  return monthYearFmt.format(ms);
}

/** "Today, 6:02 PM", "Yesterday, 9:15 AM", "Jan 3, 6:02 PM". */
export function formatDateTime(ms: number, now: number): string {
  const d = new Date(ms);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const time = timeFmt.format(d);
  if (ms >= today.getTime()) return `Today, ${time}`;
  if (ms >= today.getTime() - DAY) return `Yesterday, ${time}`;
  return `${formatDate(ms, now)}, ${time}`;
}

/** "in 7 days", "in 5 hours", "in 20 minutes". */
export function formatIn(ms: number, now: number): string {
  const diff = Math.max(0, ms - now);
  if (diff >= 2 * DAY) return `in ${Math.round(diff / DAY)} days`;
  const hours = Math.round(diff / (60 * 60 * 1000));
  if (hours >= 2) return `in ${hours} hours`;
  const minutes = Math.max(1, Math.round(diff / 60000));
  return minutes >= 60 ? 'in an hour' : `in ${minutes} minute${minutes === 1 ? '' : 's'}`;
}

/** "just now", "5 minutes ago", "3 days ago", "Jan 3". */
export function formatAgo(ms: number, now: number): string {
  const diff = Math.max(0, now - ms);
  if (diff < 60_000) return 'just now';
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`;
  return formatDate(ms, now);
}

/** Joins names the way people say them: "Dusty", "Dusty and Mike", "Dusty, Mike and Jess". */
export function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

const campTimeFmts = new Map<string, Intl.DateTimeFormat>();

/** "2:15 PM" at camp (trip times always use camp's time zone). */
export function campTime(ms: number, timeZone: string): string {
  let fmt = campTimeFmts.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' });
    campTimeFmts.set(timeZone, fmt);
  }
  return fmt.format(ms);
}

/** "9a", "12p", "12a": the hour labels on the weather table. */
export function campHour(ms: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hour12: true })
    .formatToParts(ms)
    .reduce<Record<string, string>>((acc, p) => ({ ...acc, [p.type]: p.value }), {});
  return `${parts.hour ?? ''}${(parts.dayPeriod ?? '').toLowerCase().startsWith('p') ? 'p' : 'a'}`;
}

/** "3 h 3 min", "40 min": how long until something. */
export function formatSpan(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** "68°", or a dash when there's no number. */
export function deg(n: number | null | undefined): string {
  return n === null || n === undefined ? '–' : `${Math.round(n)}°`;
}
