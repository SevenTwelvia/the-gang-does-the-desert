/**
 * In-memory sliding-window counters. The app is one process, so memory is the right place;
 * blocks that must survive a restart are written to the database by the Blocker.
 */
export class SlidingWindow {
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Records a hit and returns how many hits the key has inside the window. */
  hit(key: string, windowMs: number): number {
    const t = this.now();
    const list = this.prune(key, windowMs, t);
    list.push(t);
    this.hits.set(key, list);
    return list.length;
  }

  count(key: string, windowMs: number): number {
    const list = this.prune(key, windowMs, this.now());
    if (list.length === 0) this.hits.delete(key);
    return list.length;
  }

  /** Milliseconds until the oldest hit in the window expires (0 if none). */
  retryAfter(key: string, windowMs: number): number {
    const t = this.now();
    const list = this.prune(key, windowMs, t);
    return list.length ? Math.max(0, list[0]! + windowMs - t) : 0;
  }

  clear(key: string): void {
    this.hits.delete(key);
  }

  /** Drops keys with no hits inside maxWindowMs. Call now and then. */
  sweep(maxWindowMs: number): void {
    const t = this.now();
    for (const [key, list] of this.hits) {
      if (!list.length || list[list.length - 1]! <= t - maxWindowMs) this.hits.delete(key);
    }
  }

  private prune(key: string, windowMs: number, t: number): number[] {
    const list = this.hits.get(key) ?? [];
    const cutoff = t - windowMs;
    let i = 0;
    while (i < list.length && list[i]! <= cutoff) i++;
    return i ? list.slice(i) : list;
  }
}
