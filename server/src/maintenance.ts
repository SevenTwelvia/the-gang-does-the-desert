import { mediaJob, voiceJob } from './chat/media';
import { mediaPhotosJob, mediaVideosJob } from './media/jobs';
import { mediaDigestJob, runMediaMaintenance } from './media/maintenance';
import { dropOrphanPreviews, retryPendingPreviews } from './chat/previews';
import { endExpiredLocations } from './chat/repo';
import { eraseChatTrash } from './chat/trash';
import { sendMoneyReminders } from './money/reminders';
import { prizeRemindersJob } from './prizes/jobs';
import { purgeDeletedComments, purgeDeletedPools } from './money/repo';
import type { Services } from './services';
import { sendTripReminders } from './trips/reminders';
import { purgeUploads } from './uploads/repo';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/**
 * Hourly tidy-up of expired sign-in data and old logs, emptying the 30-day trash (pools,
 * comments, chat messages), ending live locations and dropping stale uploads.
 */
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
  // Chat: the 30-day trash, live locations that ran out, and uploads nobody finished or used.
  eraseChatTrash(s);
  endExpiredLocations(s);
  purgeUploads(db, s.files, now);
  // Link previews no message shows anymore (an edit took the link out), and those left
  // waiting when the server stopped mid-fetch.
  dropOrphanPreviews(s);
  retryPendingPreviews(s);
  // Media: the 30-day trash, deleted comments and dropped duplicates.
  runMediaMaintenance(s);
}

/**
 * The recurring jobs, on the built-in job queue: tidying, the weather (forecast refresh and
 * warning checks), trip reminders (and the chat countdown), money reminders, and chat media
 * (videos, voice notes and transcripts). Call `s.jobs.start()` to run them.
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
  // Pay-by dates, last calls, unpaid debts and payments waiting to be confirmed.
  s.jobs.register({ name: 'money-reminders', everyMs: HOUR, run: () => sendMoneyReminders(s) });
  // Prizes: voting opens (alert and post), the closing-day post, the closed post; and TV
  // sign-ins that ran out.
  s.jobs.register(prizeRemindersJob(s));
  // Converting chat videos and voice notes, and transcripts: kicked when one is sent, and every
  // few minutes in case a kick was missed (a restart mid-way, a failure to try again).
  s.jobs.register(mediaJob(s));
  s.jobs.register(voiceJob(s));
  // Media: photos (and chat items' thumbnails) and uploaded videos, each in its own lane, and
  // the daily digest of new photos and videos.
  s.jobs.register(mediaPhotosJob(s));
  s.jobs.register(mediaVideosJob(s));
  s.jobs.register(mediaDigestJob(s));
}
