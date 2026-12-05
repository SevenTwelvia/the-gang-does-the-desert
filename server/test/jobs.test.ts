import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { currentLane } from '../src/jobs/runner';
import { makeApp, type TestApp } from './helpers';

// The job queue (requirements §13): heavy jobs each run in a lane of their own, so a long video
// conversion never holds up a voice note or the light jobs (reminders, tidying, weather).

let t: TestApp;
beforeEach(async () => {
  t = await makeApp();
});
afterEach(async () => {
  await t.close();
});

describe('job lanes', () => {
  it('runs light jobs and other heavy lanes while one heavy job is busy', async () => {
    const ran: string[] = [];
    let finishVideo!: () => void;
    const video = new Promise<void>((done) => (finishVideo = done));
    const now = t.clock.now();
    t.s.jobs.register({
      name: 'test-video',
      everyMs: 60_000,
      lane: 'test-video',
      run: async () => {
        ran.push('video started');
        await video;
        ran.push('video done');
      },
    });
    t.s.jobs.register({
      name: 'test-voice',
      everyMs: 60_000,
      lane: 'test-voice',
      run: () => void ran.push('voice'),
    });
    t.s.jobs.register({ name: 'test-light', everyMs: 60_000, run: () => void ran.push('light') });
    const due = (name: string) =>
      t.db.prepare('UPDATE jobs SET next_run_at = ? WHERE name = ?').run(now, name);
    // Only these three are due.
    t.db.prepare('UPDATE jobs SET next_run_at = ?').run(now + 3_600_000);
    for (const name of ['test-video', 'test-voice', 'test-light']) due(name);

    const first = t.s.jobs.runDue();
    await new Promise((r) => setTimeout(r, 20));
    expect(ran.sort()).toEqual(['light', 'video started', 'voice']);

    // While the video is still going, the others run again when due.
    due('test-voice');
    due('test-light');
    void t.s.jobs.runDue();
    await new Promise((r) => setTimeout(r, 20));
    expect(ran.filter((x) => x === 'voice')).toHaveLength(2);
    expect(ran.filter((x) => x === 'light')).toHaveLength(2);
    expect(ran).not.toContain('video done');

    finishVideo();
    await first;
    expect(ran).toContain('video done');
  });

  it('tells code running in a job which lane it is in (the media tools pick their user by it)', async () => {
    const seen: Array<string | null> = [];
    t.s.jobs.register({
      name: 'test-lane',
      everyMs: 60_000,
      lane: 'test-heavy',
      run: async () => {
        seen.push(currentLane());
        await Promise.resolve();
        seen.push(currentLane());
      },
    });
    t.s.jobs.register({
      name: 'test-light-lane',
      everyMs: 60_000,
      run: () => void seen.push(currentLane()),
    });
    await t.s.jobs.runNow('test-lane');
    await t.s.jobs.runNow('test-light-lane');
    expect(seen).toEqual(['test-heavy', 'test-heavy', 'light']);
    expect(currentLane()).toBe(null);
  });
});
