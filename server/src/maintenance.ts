import type { Services } from './services';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Hourly tidy-up of expired sign-in data and old logs. */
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
}

export function startMaintenance(s: Services): () => void {
  runMaintenance(s);
  const timer = setInterval(() => runMaintenance(s), HOUR);
  timer.unref();
  return () => clearInterval(timer);
}
