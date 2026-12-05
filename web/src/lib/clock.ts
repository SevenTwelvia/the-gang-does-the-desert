// The server's clock, as seen from this device: each /api/bootstrap measures how far ahead of
// this device's clock it is. Kept on the device too, so a cold start with no signal still
// stamps messages (lib/outbox.ts writtenAt) close to the server's time.

const KEY = 'dg-clock-skew';

function stored(): number {
  try {
    const n = Number(localStorage.getItem(KEY));
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

/** How far the server's clock is ahead of this device's, from the last bootstrap. */
let clockSkew = stored();

/** The server's idea of now: "recently confirmed", expiry times and when a message was written. */
export function serverNow(): number {
  return Date.now() + clockSkew;
}

/** A bootstrap answered: `serverTime` was the server's clock between `sent` and now. */
export function measureClock(serverTime: number, sent: number, received = Date.now()): void {
  clockSkew = serverTime - Math.round((sent + received) / 2);
  try {
    localStorage.setItem(KEY, String(clockSkew));
  } catch {
    // Blocked storage: the measure still holds while the app stays open.
  }
}
