// What every message on a chat screen can reach: the viewer, the chat's state, and the actions
// (open the actions sheet, react, reply, jump to a message…). The chat and the thread screen
// each provide one, so a bubble looks and behaves the same in both.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type {
  ChatAttachment,
  ChatMessage,
  ChatState,
  PersonLite,
  Reaction,
} from '@dg/shared/client';
import { catchUp, chatApi, chatStateChanged, putMessage } from '../../api/chat';
import { errorMessage } from '../../api/client';
import { mediaApi, mediaChanged } from '../../api/media';
import { setViewing } from '../../lib/live';
import { useToast } from '../../session';
import type { ChatExtras } from './extras';

/** Changes to a message, each showing a short note if it fails. */
export function useMessageActions() {
  const client = useQueryClient();
  const toast = useToast();
  const run = useCallback(
    async (call: () => Promise<ChatMessage>, done?: string): Promise<ChatMessage | null> => {
      try {
        const m = await call();
        putMessage(client, m);
        if (done) toast(done);
        return m;
      } catch (err) {
        toast(errorMessage(err));
        return null;
      }
    },
    [client, toast],
  );
  return useMemo(
    () => ({
      react: (m: ChatMessage, emoji: string, on: boolean) =>
        run(() => chatApi.react(m.id, emoji, on)),
      vote: (m: ChatMessage, optionId: string | null) => run(() => chatApi.vote(m.id, optionId)),
      closePoll: (m: ChatMessage) => run(() => chatApi.closePoll(m.id), 'Poll closed'),
      pin: async (m: ChatMessage, on: boolean) => {
        const r = await run(() => chatApi.pin(m.id, on), on ? 'Pinned' : 'Unpinned');
        chatStateChanged(client);
        return r;
      },
      setTitle: async (m: ChatMessage, title: string | null) => {
        const r = await run(
          () => chatApi.setTitle(m.id, title),
          title ? 'Title saved' : 'Title removed',
        );
        if (r) chatStateChanged(client);
        return r;
      },
      bookmark: async (m: ChatMessage, on: boolean) => {
        const r = await run(
          () => chatApi.bookmark(m.id, on),
          on ? 'Bookmarked' : 'Bookmark removed',
        );
        chatStateChanged(client);
        return r;
      },
      setBookmarkTitle: async (m: ChatMessage, title: string | null) => {
        const r = await run(
          () => chatApi.setBookmarkTitle(m.id, title),
          title ? 'Bookmark title saved' : 'Bookmark title removed',
        );
        if (r) chatStateChanged(client);
        return r;
      },
      /** Unsends your own message, or removes someone else's (admins). */
      remove: async (m: ChatMessage) => {
        const r = await run(() => chatApi.remove(m.id));
        chatStateChanged(client);
        return r;
      },
      restore: async (m: ChatMessage) => {
        const r = await run(() => chatApi.restore(m.id), 'Restored');
        chatStateChanged(client);
        return r;
      },
      deleteTranscript: (m: ChatMessage) =>
        run(() => chatApi.deleteTranscript(m.id), 'Transcript deleted'),
      stopLocation: (m: ChatMessage) => run(() => chatApi.stopLocation(m.id)),
      /** The author adds a sent message's photos and videos to Media. */
      addToMedia: async (m: ChatMessage) => {
        const r = await run(() => mediaApi.addChatToMedia(m.id), 'Added to Media');
        if (r) mediaChanged(client);
        return r;
      },
    }),
    [run, client],
  );
}

export type MessageActions = ReturnType<typeof useMessageActions>;

export interface ChatUi {
  meId: string;
  me: PersonLite;
  state: ChatState | undefined;
  /** Custom emoji: shortcode → picture. */
  emoji: ReadonlyMap<string, string>;
  /** Guests outside their window read but don't post, react, vote or pin. */
  canPost: boolean;
  wide: boolean;
  /** Home's current trip, so automatic posts about it open Home. */
  currentTripId: string | null;
  /** On the thread screen: the thread shown. */
  inThread: string | null;
  actions: MessageActions;
  /** What the second wave adds (the live location mini map, stickers…). */
  extras: ChatExtras;
  openActions: (m: ChatMessage) => void;
  openReactPicker: (m: ChatMessage) => void;
  openThread: (id: string) => void;
  jumpTo: (id: string) => void;
  openViewer: (a: ChatAttachment) => void;
  openReactors: (m: ChatMessage, r: Reaction) => void;
  openSeen: (m: ChatMessage) => void;
  openTitle: (m: ChatMessage, kind: 'shared' | 'bookmark') => void;
  /** "Nominate for Quote of the Trip" / "Use as prize evidence" (Prizes' sheet). */
  openPrize: (m: ChatMessage, mode: 'nominate' | 'evidence') => void;
  reply: (m: ChatMessage) => void;
  edit: (m: ChatMessage) => void;
  /** Unsends and removes made just now, which show "Undo" for a little while. */
  undoable: ReadonlySet<string>;
  markUndoable: (id: string) => void;
  /** Outbox controls for pending messages. */
  retry: (clientId: string) => void;
  discard: (clientId: string) => void;
  online: boolean;
  /** User IDs currently online in chat. */
  onlineIds: ReadonlySet<string>;
}

const ChatUiContext = createContext<ChatUi | null>(null);
export const ChatUiProvider = ChatUiContext.Provider;

export function useChatUi(): ChatUi {
  const ui = useContext(ChatUiContext);
  if (!ui) throw new Error('useChatUi() outside a chat screen');
  return ui;
}

/** Messages just unsent or removed by the viewer: "Undo" shows on them for 10 seconds. */
export function useUndoable(): [ReadonlySet<string>, (id: string) => void] {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set());
  const mark = useCallback((id: string) => {
    setIds((s) => new Set(s).add(id));
    window.setTimeout(
      () =>
        setIds((s) => {
          const next = new Set(s);
          next.delete(id);
          return next;
        }),
      10_000,
    );
  }, []);
  return [ids, mark];
}

/** The browser thinks it has a connection ("Waiting for signal" otherwise). */
export function useOnline(): boolean {
  return useSyncExternalStore(
    (l) => {
      window.addEventListener('online', l);
      window.addEventListener('offline', l);
      return () => {
        window.removeEventListener('online', l);
        window.removeEventListener('offline', l);
      };
    },
    () => navigator.onLine,
  );
}

/** Wide screens get the desktop chat: a side panel, hover toolbars, Enter to send. */
export function useWide(): boolean {
  return useSyncExternalStore(
    (l) => {
      const q = window.matchMedia('(min-width: 1024px)');
      q.addEventListener('change', l);
      return () => q.removeEventListener('change', l);
    },
    () => window.matchMedia('(min-width: 1024px)').matches,
  );
}

/**
 * While a chat screen is on screen and the app is in front, the server holds back pushes for
 * it; coming back to the front catches up on what changed meanwhile.
 */
export function useViewingChat(): void {
  const client = useQueryClient();
  useEffect(() => {
    const update = () => {
      const on = document.visibilityState === 'visible';
      setViewing(on);
      if (on) void catchUp(client);
    };
    update();
    document.addEventListener('visibilitychange', update);
    return () => {
      document.removeEventListener('visibilitychange', update);
      setViewing(false);
    };
  }, [client]);
}

function findVerticalScroller(
  target: EventTarget | null,
  boundary: HTMLElement,
): HTMLElement | null {
  let node = target instanceof Element ? target : null;
  while (node && node !== boundary) {
    if (node instanceof HTMLElement) {
      const oy = window.getComputedStyle(node).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && node.scrollHeight - node.clientHeight > 1) {
        return node;
      }
    }
    node = node.parentElement;
  }
  return null;
}

/**
 * Prevents Safari / iOS WebKit from rubber-banding or pulling the chat screen upward when a
 * touch drag hits the bottom (or top) of the message list, or starts on non-scrolling chrome.
 */
export function attachChatOverscrollLock(root: HTMLElement): () => void {
  let lastX = 0;
  let lastY = 0;
  let active = false;

  const onTouchStart = (e: TouchEvent) => {
    if (e.touches.length !== 1) {
      active = false;
      return;
    }
    const t = e.touches[0]!;
    lastX = t.clientX;
    lastY = t.clientY;
    active = true;
  };

  const onTouchMove = (e: TouchEvent) => {
    if (!active || e.touches.length !== 1) return;
    const t = e.touches[0]!;
    const dx = t.clientX - lastX;
    const dy = t.clientY - lastY;
    lastX = t.clientX;
    lastY = t.clientY;

    if (!e.cancelable || dy === 0 || Math.abs(dx) > Math.abs(dy)) return;
    // Sheets/dialogs rendered inside a chat screen (e.g. Thread) manage their own scroll.
    if (e.target instanceof Element && e.target.closest('[role="dialog"], .sheet-backdrop')) return;

    const scroller = findVerticalScroller(e.target, root);
    if (!scroller) {
      e.preventDefault();
      return;
    }
    const atTop = scroller.scrollTop <= 0.5;
    const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
    if ((dy > 0 && atTop) || (dy < 0 && atBottom)) {
      e.preventDefault();
    }
  };

  const reset = () => {
    active = false;
  };

  root.addEventListener('touchstart', onTouchStart, { passive: true });
  root.addEventListener('touchmove', onTouchMove, { passive: false });
  root.addEventListener('touchend', reset, { passive: true });
  root.addEventListener('touchcancel', reset, { passive: true });

  return () => {
    root.removeEventListener('touchstart', onTouchStart);
    root.removeEventListener('touchmove', onTouchMove);
    root.removeEventListener('touchend', reset);
    root.removeEventListener('touchcancel', reset);
  };
}

/** Keeps the chat screen from being pulled past its scroll edges on Safari. */
export function useChatOverscrollLock(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return attachChatOverscrollLock(el);
  }, [ref]);
}
