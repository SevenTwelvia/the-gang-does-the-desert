// STUB (wave 1, the core agent replaces this file): Media's part of the hourly maintenance
// (erasing the 30-day trash, deleted comments, dropped duplicates) and the daily digest job.
import type { JobDef } from '../jobs/runner';
import type { Services } from '../services';

export function runMediaMaintenance(s: Services): void {
  void s;
}

export function mediaDigestJob(s: Services): JobDef {
  void s;
  return { name: 'media-digest', everyMs: 60 * 60_000, run: () => undefined };
}
