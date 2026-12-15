// A thread (design/mockups/Chat-Thread.dc.html, and the desktop side panel's Thread tab): the
// first message, its replies, and a reply box with "Also send to chat". Replies only show here
// unless also sent to the chat.

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { MessageSquareText, Pencil } from 'lucide-react';
import type { ChatMessage } from '@dg/shared/client';
import {
  pendingFor,
  useChatState,
  useOutbox,
  useThread,
  useTyping,
  withPending,
} from '../../api/chat';
import { isApiError } from '../../api/client';
import { NavBar, Spinner } from '../../components/ui';
import { useMe, useNow } from '../../session';
import { Composer } from './Composer';
import { useChatController } from './controller';
import { useChatExtras } from './extras';
import { buildRows, dayKey, seenTarget, type Row } from './layout';
import { MessageItem, messageDomId } from './Message';
import { TypingLine, flash, scrollToMessage } from './MessageList';
import { TitleSheet } from './TitleSheet';
import { ChatUiProvider, useChatOverscrollLock, useViewingChat } from './ui';
import { plural } from '../../lib/format';

/** "Replies notify Chef and people in this thread" (the switch's line on computers). */
function notifyLine(root: ChatMessage, meId: string): string {
  return root.author && root.author.id !== meId
    ? `Replies notify ${root.author.nickname} and people in this thread`
    : 'Replies notify people in this thread';
}

/** The root, a "3 replies" line, then the replies grouped like the chat. */
function threadRows(
  root: ChatMessage,
  rootHidden: boolean,
  rows: Row[],
  now: number,
): Array<Row | { type: 'count'; key: string } | { type: 'hidden'; key: string }> {
  // A guest who sees replies from their window, but not the first message (written before it).
  const rootRows: Array<Row | { type: 'hidden'; key: string }> = rootHidden
    ? [{ type: 'hidden', key: 'hidden-root' }]
    : buildRows([{ m: root, pending: null }], { readSeq: null, meId: '', now });
  // The replies' first day line repeats the root's day: drop it.
  const replies =
    !rootHidden && rows[0]?.type === 'day' && rows[0].key === `day-${dayKey(root.writtenAt)}`
      ? rows.slice(1)
      : rows;
  return [...rootRows, { type: 'count', key: 'count' }, ...replies];
}

/**
 * The thread itself, for its own screen and the side panel. `onJumpOut` opens a quoted message
 * that isn't in this thread (in the chat).
 */
export function ThreadPane({
  id,
  focusId = null,
  onJumpOut,
  panel = false,
}: {
  id: string;
  focusId?: string | null;
  onJumpOut: (messageId: string) => void;
  panel?: boolean;
}) {
  const me = useMe();
  const now = useNow(60_000);
  const thread = useThread(id);
  const state = useChatState();
  const { items } = useOutbox(me.id);
  const typing = useTyping(id, me.id);
  const [reply, setReply] = useState<ChatMessage | null>(null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const placed = useRef<string | null>(null);

  const clearReply = useCallback(() => setReply(null), []);
  const extras = useChatExtras({
    threadId: id,
    state: state.data,
    replyTo: reply,
    onSent: clearReply,
  });
  const jumpTo = useCallback(
    (to: string) => {
      if (!scrollToMessage(to, id)) onJumpOut(to);
    },
    [id, onJumpOut],
  );
  const noThread = useCallback(() => undefined, []);
  const startEdit = useCallback((m: ChatMessage) => {
    setReply(null);
    setEditing(m);
  }, []);
  const { ui, sheets } = useChatController({
    inThread: id,
    extras,
    reply: setReply,
    edit: startEdit,
    openThread: noThread,
    jumpTo,
  });

  const view = thread.data;
  const shown = useMemo(
    () => (view ? withPending(view.replies, pendingFor(items, id), ui.me) : []),
    [view, items, id, ui.me],
  );
  const rows = useMemo(
    () =>
      view
        ? threadRows(
            view.root,
            view.rootHidden === true,
            buildRows(shown, { readSeq: null, meId: me.id, now }),
            now,
          )
        : [],
    [view, shown, me.id, now],
  );
  const seenId = useMemo(() => seenTarget(shown, me.id), [shown, me.id]);

  // Opens at the message asked for (a pin or search result), else at the newest reply; then
  // stays at the bottom as replies come in, unless scrolled up.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !view) return;
    if (placed.current !== id) {
      placed.current = id;
      const target = focusId ? document.getElementById(messageDomId(focusId, id)) : null;
      if (target) {
        target.scrollIntoView({ block: 'center' });
        flash(target);
      } else {
        el.scrollTop = el.scrollHeight;
      }
      return;
    }
    if (atBottom.current) el.scrollTop = el.scrollHeight;
  }, [rows, id, focusId, view]);

  if (thread.error) {
    const gone = isApiError(thread.error) && thread.error.status === 404;
    return (
      <div className="thread-pane">
        <p className="pins-empty muted">
          {gone
            ? 'This thread isn’t available anymore.'
            : 'Couldn’t load this thread. Try again in a moment.'}
        </p>
      </div>
    );
  }
  if (!view) return <Spinner label="Loading the thread" />;

  const count = view.replies.length;
  return (
    <ChatUiProvider value={ui}>
      <div className={panel ? 'thread-pane is-panel' : 'thread-pane'}>
        <div
          className="thread-scroll"
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
        >
          <div role="log" aria-label="Thread" className="chat-log thread-log">
            {rows.map((row) =>
              row.type === 'day' ? (
                <div key={row.key} className="day-line">
                  <span>{row.label}</span>
                </div>
              ) : row.type === 'hidden' ? (
                <div key={row.key} className="thread-count-line">
                  <span>Started before your chat window</span>
                </div>
              ) : row.type === 'count' ? (
                <div key={row.key} className="thread-count-line">
                  <span>
                    {count
                      ? plural(count, 'reply', 'replies')
                      : 'No replies yet. Start the thread below.'}
                  </span>
                </div>
              ) : row.type === 'msg' ? (
                <div key={row.key} className="log-row">
                  <MessageItem
                    shown={row.shown}
                    head={row.head}
                    tail={row.tail}
                    seen={row.shown.m.id === seenId}
                  />
                </div>
              ) : null,
            )}
          </div>
          <TypingLine names={typing} />
        </div>
        <Composer
          key={editing?.id ?? 'new'}
          threadId={id}
          reply={reply}
          onCancelReply={clearReply}
          editing={editing}
          onCancelEdit={() => setEditing(null)}
          placeholder="Reply in thread"
          extras={extras}
          threadNote={
            ui.wide
              ? notifyLine(view.rootHidden ? { ...view.root, author: null } : view.root, me.id)
              : undefined
          }
        />
      </div>
      {sheets}
    </ChatUiProvider>
  );
}

/** /chat/thread/:id (phones; on computers threads open in the chat's side panel). */
export function Thread() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const screenRef = useRef<HTMLDivElement>(null);
  const thread = useThread(id);
  const state = useChatState();
  const [renaming, setRenaming] = useState(false);
  useViewingChat();
  useChatOverscrollLock(screenRef);
  const onJumpOut = useCallback(
    (to: string) => void navigate(`/chat?m=${encodeURIComponent(to)}`),
    [navigate],
  );
  const view = thread.data;
  const title = view && !view.rootHidden ? view.root.title : null;
  const canRename = Boolean(
    state.data?.canPost &&
    view &&
    !view.rootHidden &&
    (view.replies.length > 0 || view.root.pinned !== null),
  );
  return (
    <div ref={screenRef} className="chat-screen thread-screen">
      <NavBar
        back={{ to: '/chat', label: 'Chat' }}
        title={title || 'Thread'}
        action={
          canRename ? (
            <button
              type="button"
              className="icon-button"
              aria-label={title ? 'Edit thread title' : 'Name thread'}
              title={title ? 'Edit thread title' : 'Name thread'}
              onClick={() => setRenaming(true)}
            >
              <Pencil size={19} aria-hidden="true" />
            </button>
          ) : undefined
        }
      />
      <p className="thread-where">
        <MessageSquareText size={14} aria-hidden="true" />
        in The Gang
      </p>
      <ThreadPane key={id} id={id} focusId={params.get('m')} onJumpOut={onJumpOut} />
      <TitleSheet
        target={renaming && view ? { m: view.root, kind: 'shared' } : null}
        onClose={() => setRenaming(false)}
      />
    </div>
  );
}
