import { useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { keys, moneyChanged, signedOut, tripsChanged } from '../api/queries';

type LiveEvent =
  | { type: 'hello'; userId: string; serverTime: number }
  | { type: 'notification'; id: string }
  | { type: 'signed-out' }
  | { type: 'me-changed' }
  | { type: 'people-changed' }
  | { type: 'trips-changed' }
  | { type: 'money-changed'; tripId: string };

function handle(client: QueryClient, event: LiveEvent): void {
  switch (event.type) {
    case 'notification':
      void client.invalidateQueries({ queryKey: keys.notifications });
      break;
    case 'me-changed':
      void client.invalidateQueries({ queryKey: keys.bootstrap });
      break;
    case 'people-changed':
      // Someone's nickname or role changed (maybe yours).
      void client.invalidateQueries({ queryKey: keys.people });
      void client.invalidateQueries({ queryKey: keys.admin });
      void client.invalidateQueries({ queryKey: keys.bootstrap });
      break;
    case 'trips-changed':
      tripsChanged(client);
      break;
    case 'money-changed':
      // A pledge, payment or edit on some trip: money screens and Home's card catch up.
      moneyChanged(client);
      break;
    case 'signed-out':
      signedOut(client);
      break;
    default:
      break;
  }
}

const RETRY_MS = [1000, 2000, 5000, 10_000, 30_000];

/**
 * Keeps one live connection open while the app is signed in, so alerts and changes show up
 * without a refresh. Reconnects after drops and catches up on what it missed.
 */
export function useLiveUpdates(userId: string): void {
  const client = useQueryClient();
  useEffect(() => {
    let socket: WebSocket | null = null;
    let attempts = 0;
    let timer: number | undefined;
    let stopped = false;

    const connect = () => {
      if (stopped || document.visibilityState === 'hidden') return;
      const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
      socket = new WebSocket(`${scheme}://${window.location.host}/api/live`);
      socket.onmessage = (msg) => {
        try {
          const event = JSON.parse(String(msg.data)) as LiveEvent;
          if (event.type === 'hello') {
            // Anything that changed while we were away.
            if (attempts > 0) {
              void client.invalidateQueries({ queryKey: keys.bootstrap });
              void client.invalidateQueries({ queryKey: keys.notifications });
              tripsChanged(client);
            }
            attempts = 0;
          }
          handle(client, event);
        } catch {
          // Ignore anything we can't read.
        }
      };
      socket.onclose = (ev) => {
        socket = null;
        if (stopped) return;
        // 4001: signed out; 4003: not allowed. Check who we are instead of retrying.
        if (ev.code === 4001 || ev.code === 4003) {
          void client.invalidateQueries({ queryKey: keys.bootstrap });
          return;
        }
        const wait = RETRY_MS[Math.min(attempts, RETRY_MS.length - 1)] ?? 30_000;
        attempts++;
        timer = window.setTimeout(connect, wait);
      };
    };

    // Phones pause hidden apps; reconnect as soon as the app is back on screen.
    const onVisible = () => {
      if (document.visibilityState === 'visible' && !socket) {
        window.clearTimeout(timer);
        connect();
      }
    };

    connect();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
      socket?.close(1000);
    };
  }, [client, userId]);
}
