// The scrolling message list (role="log"): opens at the first unread message (or a message
// asked for, or the bottom), loads more as you scroll either way while keeping your place,
// follows new messages while you're at the bottom, offers "Jump to latest" and the "1 earlier
// message arrived" chip, and marks the chat read up to what's been on screen.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { ChatMessage } from '@dg/shared/client';
import {
  jumpToLatest,
  loadMore,
  markRead,
  readPoint,
  type ChatWindow,
  type ShownMessage,
} from '../../api/chat';
import { plural } from '../../lib/format';
import { useNow } from '../../session';
import { buildRows, newArrivals, readUpTo, seenTarget, typingText } from './layout';
import { MessageItem, messageDomId } from './Message';
import { useChatUi } from './ui';

/** Where an element sits within the scroller's content. */
function offsetIn(scroller: HTMLElement, el: Element): number {
  return el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
}

/** Briefly marks a message (one opened from a pin, a quote or a search result). */
export function flash(el: Element): void {
  el.classList.remove('is-flashing');
  // Restart the animation if it's already running.
  void (el as HTMLElement).offsetWidth;
  el.classList.add('is-flashing');
  window.setTimeout(() => el.classList.remove('is-flashing'), 2400);
}

/** Scrolls to a message that's already on the page and marks it. False when it isn't loaded. */
export function scrollToMessage(id: string, inThread: string | null = null): boolean {
  const el = document.getElementById(messageDomId(id, inThread));
  if (!el) return false;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  flash(el);
  return true;
}

const NEAR = 80;
const PRELOAD = 800;

export function MessageList({
  shown,
  win,
  label,
  typing,
}: {
  shown: ShownMessage[];
  win: ChatWindow;
  label: string;
  typing: readonly string[];
}) {
  const client = useQueryClient();
  const ui = useChatUi();
  const now = useNow(60_000);
  const scroller = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const rows = useMemo(
    () => buildRows(shown, { readSeq: win.readSeqAtOpen, meId: ui.meId, now }),
    [shown, win.readSeqAtOpen, ui.meId, now],
  );
  const seenId = useMemo(() => seenTarget(shown, ui.meId), [shown, ui.meId]);

  const [showJump, setShowJump] = useState(false);
  const [earlier, setEarlier] = useState<{ id: string; count: number } | null>(null);
  /** Following the newest messages (the list stays at the bottom as they arrive). */
  const atBottom = useRef(true);
  /** On the way down after "Jump to latest": messages arriving meanwhile don't stop it. */
  const following = useRef(false);
  /** The first message on screen and how far below the top it was, to keep it there. */
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const placed = useRef(0);
  const known = useRef<Set<string>>(new Set());
  /** Messages that have been on screen (what marking read may count). */
  const seen = useRef<Set<string>>(new Set());
  const hadAfter = useRef(win.hasAfter);
  /** The top of the loaded stretch, to tell an older page loading from late messages arriving. */
  const topEdge = useRef<{ first: ChatMessage | undefined; hasBefore: boolean }>({
    first: undefined,
    hasBefore: false,
  });
  const frame = useRef(0);

  const winRef = useRef(win);
  const shownRef = useRef(shown);
  useEffect(() => {
    winRef.current = win;
    shownRef.current = shown;
  }, [win, shown]);

  /** Remembers the first message on screen, so new content above doesn't move it. */
  const saveAnchor = () => {
    const el = scroller.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    for (const row of el.querySelectorAll<HTMLElement>('[data-row]')) {
      const r = row.getBoundingClientRect();
      if (r.bottom > top) {
        anchor.current = { id: row.dataset.row!, top: r.top - top };
        return;
      }
    }
  };

  const restoreAnchor = () => {
    const el = scroller.current;
    const a = anchor.current;
    if (!el || !a) return;
    const row = el.querySelector(`[data-row="${CSS.escape(a.id)}"]`);
    if (!row) return;
    el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - a.top;
  };

  /**
   * Notes the messages on screen now, and marks the chat read as far as what's been seen
   * allows (layout.ts readUpTo: a late message high up doesn't mark the unseen ones below it).
   */
  const markShown = () => {
    const el = scroller.current;
    if (!el || document.visibilityState !== 'visible') return;
    const box = el.getBoundingClientRect();
    for (const row of el.querySelectorAll<HTMLElement>('[data-seq]')) {
      const r = row.getBoundingClientRect();
      if (r.top >= box.bottom) break;
      if (r.bottom > box.top && row.dataset.row) seen.current.add(row.dataset.row);
    }
    const upTo = readUpTo(shownRef.current, {
      readSeq: readPoint(client),
      seen: seen.current,
      meId: ui.meId,
      hasAfter: winRef.current.hasAfter,
    });
    if (upTo) markRead(client, upTo);
  };

  /** Loads more when close to either end. */
  const loadNear = () => {
    const el = scroller.current;
    const w = winRef.current;
    if (!el) return;
    const below = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (w.hasBefore && el.scrollTop < PRELOAD) void loadMore(client, 'before');
    if (w.hasAfter && below < PRELOAD) void loadMore(client, 'after');
  };

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const below = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (below < NEAR) following.current = false;
    atBottom.current = following.current || below < NEAR;
    setShowJump(!following.current && (below > el.clientHeight / 2 || winRef.current.hasAfter));
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      saveAnchor();
      markShown();
      loadNear();
      // The chip goes once the message it points to is on screen.
      setEarlier((e) => {
        if (!e) return e;
        const target = document.getElementById(`m-${e.id}`);
        if (!target) return null;
        const r = target.getBoundingClientRect();
        const s = el.getBoundingClientRect();
        return r.bottom > s.top && r.top < s.bottom ? null : e;
      });
    });
  };

  // Places the list when a new stretch of the chat loads, and keeps it in place as it changes.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (placed.current !== win.epoch) {
      placed.current = win.epoch;
      known.current = new Set(shown.map((s) => s.m.id));
      hadAfter.current = win.hasAfter;
      topEdge.current = { first: win.messages[0], hasBefore: win.hasBefore };
      const focus = win.focus;
      const target = focus ? document.getElementById(`m-${focus.id}`) : null;
      if (focus && target) {
        if (focus.highlight) {
          el.scrollTop = offsetIn(el, target) - el.clientHeight / 2 + target.clientHeight / 2;
          flash(target);
        } else {
          // The first unread: the "New messages" line near the top.
          const line = el.querySelector('.new-line') ?? target;
          el.scrollTop = offsetIn(el, line) - 8;
        }
      } else {
        el.scrollTop = el.scrollHeight;
      }
      const below = el.scrollHeight - el.scrollTop - el.clientHeight;
      atBottom.current = below < NEAR;
      following.current = false;
      saveAnchor();
      requestAnimationFrame(() => {
        setShowJump(below > el.clientHeight / 2 || winRef.current.hasAfter);
        setEarlier(null);
        markShown();
        loadNear();
      });
      return;
    }
    // Same stretch, new or changed messages. Sending one of your own while reading older
    // messages takes you down to it.
    const sentNow = shown.some((s) => s.pending && !known.current.has(s.m.id));
    if (
      ((atBottom.current || sentNow) && !hadAfter.current) ||
      (following.current && !win.hasAfter)
    ) {
      el.scrollTop = el.scrollHeight;
      atBottom.current = true;
    } else restoreAnchor();
    hadAfter.current = win.hasAfter;
    // Messages that just arrived above what's on screen (late ones) get the chip.
    const fresh = newArrivals(shown, { known: known.current, top: topEdge.current, meId: ui.meId });
    shown.forEach((s) => known.current.add(s.m.id));
    topEdge.current = { first: win.messages[0], hasBefore: win.hasBefore };
    const top = el.getBoundingClientRect().top;
    const above = fresh.filter((s) => {
      const node = document.getElementById(`m-${s.m.id}`);
      return node && node.getBoundingClientRect().bottom < top;
    });
    saveAnchor();
    requestAnimationFrame(() => {
      if (above.length) {
        setEarlier((e) => ({ id: above[0]!.m.id, count: (e?.count ?? 0) + above.length }));
      }
      const below = el.scrollHeight - el.scrollTop - el.clientHeight;
      setShowJump(!following.current && (below > el.clientHeight / 2 || winRef.current.hasAfter));
      markShown();
      loadNear();
    });
  }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pictures and previews load after the text: stay at the bottom, or keep the place.
  useEffect(() => {
    const inner = log.current;
    if (!inner || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const el = scroller.current;
      if (!el) return;
      if (atBottom.current && !winRef.current.hasAfter) el.scrollTop = el.scrollHeight;
      else restoreAnchor();
    });
    ro.observe(inner);
    return () => ro.disconnect();
  }, []);

  // Coming back to the app marks read what's on screen. (Re-subscribes each render, so it
  // always sees the latest list.)
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') markShown();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  });

  const jumpLatest = async () => {
    const el = scroller.current;
    if (!el) return;
    if (await jumpToLatest(client)) return;
    const below = el.scrollHeight - el.scrollTop - el.clientHeight;
    atBottom.current = true;
    setShowJump(false);
    if (below < NEAR) {
      following.current = false;
      el.scrollTop = el.scrollHeight;
    } else {
      following.current = true;
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    }
  };
  /** Scrolling by hand on the way down stops following. */
  const stopFollowing = () => {
    following.current = false;
  };

  return (
    <div className="chat-list-wrap">
      <div
        className="chat-scroll"
        ref={scroller}
        onScroll={onScroll}
        onWheel={stopFollowing}
        onTouchStart={stopFollowing}
      >
        <div className="chat-log-inner" ref={log}>
          {win.hasBefore ? (
            <div className="log-edge" role="status">
              <span className="spinner" aria-hidden="true" />
              <span className="visually-hidden">Loading earlier messages</span>
            </div>
          ) : (
            <p className="log-start">The start of the chat</p>
          )}
          <div role="log" aria-label={label} className="chat-log">
            {rows.map((row) =>
              row.type === 'day' ? (
                <div key={row.key} className="day-line" data-row={row.key}>
                  <span>{row.label}</span>
                </div>
              ) : row.type === 'new' ? (
                <div key={row.key} className="new-line" data-row="new">
                  <span>New messages</span>
                </div>
              ) : (
                <div
                  key={row.key}
                  className="log-row"
                  data-row={row.shown.m.id}
                  data-seq={row.shown.pending ? undefined : row.shown.m.seq}
                >
                  <MessageItem
                    shown={row.shown}
                    head={row.head}
                    tail={row.tail}
                    seen={row.shown.m.id === seenId}
                  />
                </div>
              ),
            )}
          </div>
          {win.hasAfter ? (
            <div className="log-edge" role="status">
              <span className="spinner" aria-hidden="true" />
              <span className="visually-hidden">Loading newer messages</span>
            </div>
          ) : null}
          <TypingLine names={typing} />
        </div>
      </div>
      <div className="chat-float">
        {earlier ? (
          <button
            type="button"
            className="chat-chip"
            onClick={() => {
              const id = earlier.id;
              setEarlier(null);
              ui.jumpTo(id);
            }}
          >
            <ArrowUp size={14} aria-hidden="true" />
            {earlier.count === 1
              ? '1 earlier message arrived'
              : `${plural(earlier.count, 'earlier message')} arrived`}
          </button>
        ) : null}
        {showJump ? (
          <button type="button" className="chat-chip" onClick={() => void jumpLatest()}>
            <ArrowDown size={14} aria-hidden="true" />
            Jump to latest
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** "Sandy is typing…", at the bottom of the chat or a thread. */
export function TypingLine({ names }: { names: readonly string[] }) {
  const text = typingText(names);
  if (!text) return null;
  return (
    <div className="typing-line" aria-live="polite">
      <span className="typing-dots" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span>{text}</span>
    </div>
  );
}
