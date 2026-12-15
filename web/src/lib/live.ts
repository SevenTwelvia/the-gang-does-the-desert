import { useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { LiveClientMessage } from '@dg/shared/client';
import {
  catchUp,
  chatChanged,
  chatKeys,
  chatRead,
  clearOnlineUsers,
  presenceChanged,
  setOnlineUsers,
  typingStarted,
} from '../api/chat';
import { mediaChanged, mediaKeys } from '../api/media';
import { prizeKeys, prizesChanged } from '../api/prizes';
import { keys, moneyChanged, signedOut, tripsChanged } from '../api/queries';

type LiveEvent =
  | { type: 'hello'; userId: string; serverTime: number; online?: string[] }
  | { type: 'presence'; userId: string; online: boolean }
  | { type: 'notification'; id: string }
  | { type: 'signed-out' }
  | { type: 'me-changed' }
  | { type: 'people-changed' }
  | { type: 'trips-changed' }
  | { type: 'money-changed'; tripId: string }
  | { type: 'chat'; rev: number }
  | { type: 'typing'; userId: string; nickname: string; threadId: string | null }
  | { type: 'chat-read'; userId: string; seq: number }
  | { type: 'chat-assets' }
  | { type: 'media-changed'; tripId: string }
  | { type: 'prizes-changed'; tripId: string };

// ---- Sending over the open connection ----

let openSocket: WebSocket | null = null;
/** The chat is on screen: said again after a reconnect, so pushes stay quiet meanwhile. */
let viewing = false;

/** Sends a message to the server over the live connection, if it's open (else it's dropped). */
export function sendLive(message: LiveClientMessage): boolean {
  if (openSocket?.readyState !== WebSocket.OPEN) return false;
  try {
    openSocket.send(JSON.stringify(message));
    return true;
  } catch {
    return false;
  }
}

/** Tells the server whether the chat (or a thread) is on screen now. */
export function setViewing(on: boolean): void {
  if (viewing === on) return;
  viewing = on;
  sendLive({ type: 'viewing', chat: on });
}

/** Refreshes cached screens that display people's names, roles or profile photos. */
export function peopleChanged(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: keys.people });
  void client.invalidateQueries({ queryKey: keys.admin });
  void client.invalidateQueries({ queryKey: keys.bootstrap });
  void client.invalidateQueries({ queryKey: keys.home });
  void client.invalidateQueries({ queryKey: keys.trips });
  void client.invalidateQueries({ queryKey: keys.moneyAll });
  void client.invalidateQueries({ queryKey: chatKeys.members });
  void client.invalidateQueries({ queryKey: chatKeys.window });
  void client.invalidateQueries({ queryKey: chatKeys.threads });
  void client.invalidateQueries({ queryKey: chatKeys.threadList });
  void client.invalidateQueries({ queryKey: chatKeys.pins });
  void client.invalidateQueries({ queryKey: chatKeys.bookmarks });
  void client.invalidateQueries({ queryKey: mediaKeys.all });
  // An admin runs every trip's Prizes like an organizer, so a role change changes those tools.
  void client.invalidateQueries({ queryKey: prizeKeys.all });
}

export function handle(client: QueryClient, event: LiveEvent, meId: string): void {
  switch (event.type) {
    case 'hello':
      if (event.online) setOnlineUsers(event.online);
      break;
    case 'presence':
      presenceChanged(event.userId, event.online);
      break;
    case 'notification':
      void client.invalidateQueries({ queryKey: keys.notifications });
      break;
    case 'me-changed':
      void client.invalidateQueries({ queryKey: keys.bootstrap });
      break;
    case 'people-changed':
      // Someone's nickname, photo or role changed (maybe yours).
      peopleChanged(client);
      break;
    case 'trips-changed':
      tripsChanged(client);
      void client.invalidateQueries({ queryKey: chatKeys.state });
      void client.invalidateQueries({ queryKey: chatKeys.members });
      break;
    case 'money-changed':
      // A pledge, payment or edit on some trip: money screens and Home's card catch up.
      moneyChanged(client);
      break;
    case 'signed-out':
      signedOut(client);
      break;
    case 'chat':
      // A message arrived or changed: the open chat fetches what changed; badges recount.
      chatChanged(client);
      break;
    case 'chat-assets':
      // Someone added or removed a custom emoji, sticker or house GIF.
      void client.invalidateQueries({ queryKey: chatKeys.assets });
      break;
    case 'media-changed':
      // Someone added, changed or removed a photo or video on a trip this person can see.
      mediaChanged(client);
      break;
    case 'prizes-changed':
      // The list, a nominee, someone's vote (turnout), the close time or a ceremony step.
      prizesChanged(client);
      break;
    case 'typing':
      typingStarted(event);
      break;
    case 'chat-read':
      chatRead(client, meId, event.userId);
      break;
    default:
      break;
  }
}

/** Back after a drop (or a server restart): refetch what live events may have changed meanwhile. */
export function refreshAfterReconnect(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: keys.bootstrap });
  void client.invalidateQueries({ queryKey: keys.notifications });
  tripsChanged(client);
  // Photos that finished processing, items others added, the Media badge.
  mediaChanged(client);
  // A ceremony may have moved on meanwhile.
  prizesChanged(client);
  void client.invalidateQueries({ queryKey: chatKeys.badge });
  void catchUp(client);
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
      const ws = new WebSocket(`${scheme}://${window.location.host}/api/live`);
      socket = ws;
      ws.onopen = () => {
        openSocket = ws;
        if (viewing) sendLive({ type: 'viewing', chat: true });
      };
      ws.onmessage = (msg) => {
        try {
          const event = JSON.parse(String(msg.data)) as LiveEvent;
          if (event.type === 'hello') {
            // Anything that changed while we were away.
            if (attempts > 0) refreshAfterReconnect(client);
            attempts = 0;
          }
          handle(client, event, userId);
        } catch {
          // Ignore anything we can't read.
        }
      };
      ws.onclose = (ev) => {
        socket = null;
        if (openSocket === ws) {
          openSocket = null;
          clearOnlineUsers();
        }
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
