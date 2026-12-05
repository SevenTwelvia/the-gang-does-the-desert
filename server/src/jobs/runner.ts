import { AsyncLocalStorage } from 'node:async_hooks';
import type { FastifyBaseLogger } from 'fastify';
import type { DB } from '../db';

/**
 * The built-in job queue (requirements §13). Recurring jobs are kept in the database by name,
 * with when each runs next, so a restart picks up where it left off. Jobs run one at a time in
 * each lane, each with a timeout, and failures back off without stopping the others.
 *
 * Weather refreshes, warning checks, reminders and tidying are light network and database work
 * sharing the 'light' lane. Heavy jobs (video conversion; voice notes and transcripts) start
 * their own low-priority processes and each get a lane of their own, so a long video never
 * holds up a voice note or the rest.
 */
/** 'light' (the default) or a heavy job's own lane name. */
export type JobLane = string;

const laneOfRun = new AsyncLocalStorage<JobLane>();

/**
 * The lane of the job this code is running in, or null outside the job queue. The media tools
 * use it to run each lane's tools as a different user (media/tools.ts), so tools running side by
 * side can't look into each other's work.
 */
export function currentLane(): JobLane | null {
  return laneOfRun.getStore() ?? null;
}

export interface JobDef {
  name: string;
  everyMs: number;
  run: () => Promise<void> | void;
  timeoutMs?: number;
  /** Wait this long after startup before the first run (default: run at once). */
  firstDelayMs?: number;
  /** Default 'light'. Each lane runs its jobs one at a time, the lanes side by side. */
  lane?: JobLane;
}

interface JobRow {
  name: string;
  next_run_at: number;
  last_run_at: number | null;
  last_ok_at: number | null;
  last_error: string | null;
  failures: number;
}

const TICK_MS = 30_000;
const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];

export class JobRunner {
  private readonly jobs = new Map<string, JobDef>();
  private readonly running = new Map<JobLane, Promise<void>>();
  private timer: NodeJS.Timeout | null = null;
  private soon: NodeJS.Timeout | null = null;
  private stopped = true;

  constructor(
    private readonly db: DB,
    private readonly log: FastifyBaseLogger,
    private readonly now: () => number,
  ) {}

  register(def: JobDef): void {
    this.jobs.set(def.name, def);
    this.db
      .prepare('INSERT OR IGNORE INTO jobs (name, next_run_at) VALUES (?, ?)')
      .run(def.name, this.now() + (def.firstDelayMs ?? 0));
  }

  /** Runs a job at the next chance (e.g. the weather once a trip's off-ramp is set). */
  kick(name: string): void {
    this.db.prepare('UPDATE jobs SET next_run_at = ? WHERE name = ?').run(this.now(), name);
    if (this.stopped || this.soon) return;
    this.soon = setTimeout(() => {
      this.soon = null;
      void this.runDue();
    }, 1000);
    this.soon.unref();
  }

  start(): () => void {
    this.stopped = false;
    // Each tick starts whichever lanes are idle; a busy lane carries on undisturbed.
    const loop = () => {
      void this.runDue();
      if (this.stopped) return;
      this.timer = setTimeout(loop, TICK_MS);
      this.timer.unref();
    };
    loop();
    return () => this.stop();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.soon) clearTimeout(this.soon);
    this.timer = this.soon = null;
  }

  /**
   * Runs every job that's due, one at a time in each lane, the lanes side by side. Safe to call
   * while a run is going on (a busy lane isn't started twice).
   */
  runDue(): Promise<void> {
    const lanes = new Set([...this.jobs.values()].map((d) => d.lane ?? 'light'));
    return Promise.all([...lanes].map((lane) => this.runLane(lane))).then(() => undefined);
  }

  private runLane(lane: JobLane): Promise<void> {
    let run = this.running.get(lane);
    if (!run) {
      run = this.runAll(lane).finally(() => this.running.delete(lane));
      this.running.set(lane, run);
    }
    return run;
  }

  /** Runs one job now, whether or not it's due (tests, and the console tool). */
  async runNow(name: string): Promise<void> {
    const def = this.jobs.get(name);
    if (!def) throw new Error(`No job called ${name}`);
    await this.runOne(def);
  }

  status(): JobRow[] {
    return this.db.prepare('SELECT * FROM jobs ORDER BY name').all() as JobRow[];
  }

  private async runAll(lane: JobLane): Promise<void> {
    const due = this.db
      .prepare('SELECT name FROM jobs WHERE next_run_at <= ? ORDER BY next_run_at')
      .all(this.now()) as { name: string }[];
    for (const { name } of due) {
      const def = this.jobs.get(name);
      if (def && (def.lane ?? 'light') === lane) await this.runOne(def);
    }
  }

  private async runOne(def: JobDef): Promise<void> {
    const started = this.now();
    this.db.prepare('UPDATE jobs SET last_run_at = ? WHERE name = ?').run(started, def.name);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        laneOfRun.run(def.lane ?? 'light', () => Promise.resolve().then(def.run)),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`timed out after ${def.timeoutMs ?? 120_000} ms`)),
            def.timeoutMs ?? 120_000,
          );
          timer.unref();
        }),
      ]);
      this.db
        .prepare(
          `UPDATE jobs SET next_run_at = ?, last_ok_at = ?, last_error = NULL, failures = 0
           WHERE name = ?`,
        )
        .run(this.now() + def.everyMs, this.now(), def.name);
    } catch (err) {
      const row = this.db.prepare('SELECT failures FROM jobs WHERE name = ?').get(def.name) as {
        failures: number;
      };
      const failures = row.failures + 1;
      const wait = Math.min(def.everyMs, BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1]!);
      this.log.warn({ job: def.name, failures, err: (err as Error).message }, 'Job failed');
      this.db
        .prepare('UPDATE jobs SET next_run_at = ?, last_error = ?, failures = ? WHERE name = ?')
        .run(this.now() + wait, String((err as Error).message).slice(0, 500), failures, def.name);
    } finally {
      clearTimeout(timer);
    }
  }
}
