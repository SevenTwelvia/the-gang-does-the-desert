import { sendMoneyReminders } from './money/reminders';
import { purgeDeletedComments, purgeDeletedPools } from './money/repo';
import type { Services } from './services';
import { sendTripReminders } from './trips/reminders';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Hourly tidy-up of expired sign-in data and old logs, and emptying the 30-day trash. */
export function runMaintenance(s: Services): void {
  const now = s.now();
  const { db } = s;
  db.prepare('DELETE FROM webauthn_challenges WHERE expires_at <= ?').run(now);
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  db.prepare('DELETE FROM recovery_codes WHERE expires_at <= ?').run(now - 30 * DAY);
  db.prepare('DELETE FROM blocked_addresses WHERE expires_at <= ?').run(now - 30 * DAY);
  db.prepare('DELETE FROM security_events WHERE created_at <= ?').run(now - 180 * DAY);
  db.prepare('DELETE FROM notifications WHERE read_at IS NOT NULL AND created_at <= ?').run(
    now - 180 * DAY,
  );
  db.prepare('DELETE FROM known_devices WHERE last_seen_at <= ?').run(now - 400 * DAY);
  s.blocker.sweep();
  s.limits.sweep(DAY);
  purgeDeletedPools(db, s.files, now);
  purgeDeletedComments(db, now);
}

/**
 * The recurring jobs, on the built-in job queue: tidying, the weather (forecast refresh and
 * warning checks), trip reminders and money reminders. Call `s.jobs.start()` to run them.
 */
export function registerJobs(s: Services): void {
  s.jobs.register({ name: 'maintenance', everyMs: HOUR, run: () => runMaintenance(s) });
  // Every 15 minutes: the forecast refreshes when it's an hour old, and NWS warnings are
  // checked from two weeks before the trip through its end.
  s.jobs.register({
    name: 'weather',
    everyMs: 15 * 60 * 1000,
    run: () => s.weather.refresh(),
    firstDelayMs: 10_000,
  });
  s.jobs.register({ name: 'trip-reminders', everyMs: HOUR, run: () => sendTripReminders(s) });
  // Pay-by dates, last calls, unpaid debts and payments waiting for Got it.
  s.jobs.register({ name: 'money-reminders', everyMs: HOUR, run: () => sendMoneyReminders(s) });
}
