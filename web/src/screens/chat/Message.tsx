// One message in the list (design/mockups/Chat.dc.html): the sender and time, the bubble for
// its kind, and what hangs below it (late note, thread row, reactions, "Seen by", sending state).

import {
  memo,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { Link } from 'react-router';
import {
  CheckCheck,
  ChevronRight,
  Crown,
  Ellipsis,
  MessagesSquare,
  RotateCcw,
  SmilePlus,
  Trash2,
  WifiOff,
} from 'lucide-react';
import type { ChatMessage, QuotedMessage, Reaction } from '@dg/shared/client';
import type { ShownMessage } from '../../api/chat';
import { Avatar } from '../../components/art';
import { cx } from '../../components/ui';
import { ChatText, isEmojiOnly } from '../../lib/chatText';
import { pendingState } from '../../lib/outbox';
import { plural } from '../../lib/format';
import { lateText, messageLabel, timeText } from './layout';
import {
  GifView,
  LinkCard,
  LocationCard,
  MediaGrid,
  MediaShareCard,
  PollView,
  StickerView,
  SystemPostRow,
  VoiceNoteView,
} from './parts';
import { emojiName } from './emojiData';
import { useChatUi } from './ui';

// ---- Long press (and right-click) opens a message's actions ----

const HOLD_MS = 450;

/**
 * Press and hold (phones) or right-click (computers). Moving the finger (scrolling) cancels it,
 * and the tap that ends a hold doesn't also count as a tap.
 */
export function useLongPress(onHold: (() => void) | null) {
  const timer = useRef<number | undefined>(undefined);
  const start = useRef<{ x: number; y: number } | null>(null);
  const held = useRef(false);
  const cancel = () => {
    window.clearTimeout(timer.current);
    start.current = null;
  };
  if (!onHold) return {};
  return {
    onPointerDown: (e: ReactPointerEvent) => {
      if (e.pointerType === 'mouse') return;
      // A hold on a reaction is for the reaction, not the message around it.
      e.stopPropagation();
      held.current = false;
      start.current = { x: e.clientX, y: e.clientY };
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        held.current = true;
        start.current = null;
        navigator.vibrate?.(10);
        onHold();
      }, HOLD_MS);
    },
    onPointerMove: (e: ReactPointerEvent) => {
      const s = start.current;
      if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 10) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onContextMenu: (e: ReactMouseEvent) => {
      // Phones that send a context menu on a hold, and right-clicks on computers.
      e.preventDefault();
      e.stopPropagation();
      if (held.current) return;
      cancel();
      onHold();
    },
    onClickCapture: (e: ReactMouseEvent) => {
      if (held.current) {
        held.current = false;
        e.preventDefault();
        e.stopPropagation();
      }
    },
  };
}

// ---- Small pieces ----

/** The time, which also opens the message's actions (the visible way to reach them). */
function TimeButton({ m }: { m: ChatMessage }) {
  const ui = useChatUi();
  const time = timeText(m.writtenAt);
  return (
    <button
      type="button"
      className="msg-time"
      aria-haspopup="dialog"
      aria-label={`${time}. Options for this message`}
      onClick={() => ui.openActions(m)}
    >
      {time}
    </button>
  );
}

/** "Replying to Rattler · Video · Dust wall incoming": tap to jump to it. */
export function Quote({ q, onJump }: { q: QuotedMessage; onJump?: () => void }) {
  const ui = useChatUi();
  const who = q.author
    ? q.author.id === ui.meId
      ? 'you'
      : q.author.nickname
    : 'an automatic post';
  const body = (
    <>
      {q.thumb && !q.deleted ? <img className="quote-thumb" src={q.thumb} alt="" /> : null}
      <span className="quote-text">
        <span className="quote-who">Replying to {who}</span>
        <span className="quote-summary">{q.summary}</span>
      </span>
    </>
  );
  if (!onJump) return <span className="quote">{body}</span>;
  return (
    <button
      type="button"
      className="quote"
      aria-label={`Replying to ${who}: ${q.summary}. Jump to it`}
      onClick={(e) => {
        e.stopPropagation();
        onJump();
      }}
    >
      {body}
    </button>
  );
}

function ReactionEmoji({ emoji }: { emoji: string }) {
  const ui = useChatUi();
  const custom = /^:([a-z0-9_]+):$/.exec(emoji)?.[1];
  const url = custom ? ui.emoji.get(custom) : undefined;
  if (url) return <img className="custom-emoji" src={url} alt="" />;
  return <span aria-hidden="true">{emoji}</span>;
}

function ReactionChip({ m, r }: { m: ChatMessage; r: Reaction }) {
  const ui = useChatUi();
  const hold = useLongPress(() => ui.openReactors(m, r));
  const label = `${emojiName(r.emoji)}, ${plural(r.count, 'reaction')}${r.mine ? ' including yours' : ''}`;
  return (
    <button
      type="button"
      className={cx('reaction', r.mine && 'is-mine')}
      aria-pressed={r.mine}
      aria-label={label}
      title={r.names.join(', ')}
      disabled={!ui.canPost}
      onClick={() => void ui.actions.react(m, r.emoji, !r.mine)}
      {...hold}
    >
      <ReactionEmoji emoji={r.emoji} />
      <span>{r.count}</span>
    </button>
  );
}

function Reactions({ m }: { m: ChatMessage }) {
  const ui = useChatUi();
  return (
    <div className="reactions">
      {m.reactions.map((r) => (
        <ReactionChip key={r.emoji} m={m} r={r} />
      ))}
      {ui.canPost ? (
        <button
          type="button"
          className="reaction reaction-add"
          aria-label="Add a reaction"
          onClick={() => ui.openReactPicker(m)}
        >
          <SmilePlus size={17} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

/** "Firewood plan · 3 replies · Last reply 1:52 PM", opening the thread. */
function ThreadRow({ m }: { m: ChatMessage }) {
  const ui = useChatUi();
  const t = m.thread!;
  return (
    <button type="button" className="thread-row" onClick={() => ui.openThread(m.id)}>
      <span className="faces" aria-hidden="true">
        {t.people.slice(0, 3).map((p) => (
          <Avatar key={p.id} person={p} size={24} />
        ))}
      </span>
      {m.title ? (
        <>
          <span className="thread-title">{m.title}</span>
          <span className="thread-sep" aria-hidden="true">
            ·
          </span>
        </>
      ) : null}
      <span className="thread-count">{plural(t.count, 'reply', 'replies')}</span>
      <span className="thread-last">Last reply {timeText(t.lastAt)}</span>
      <ChevronRight size={16} aria-hidden="true" />
    </button>
  );
}

/** "Sending…", "Waiting for signal", or "Couldn't send · Retry · Delete". */
function PendingLine({ item }: { item: NonNullable<ShownMessage['pending']> }) {
  const ui = useChatUi();
  const state = pendingState(item, ui.online);
  if (state === 'failed') {
    return (
      <div className="msg-foot msg-failed" role="alert">
        <span>Couldn’t send</span>
        <button type="button" className="link-button" onClick={() => ui.retry(item.clientId)}>
          <RotateCcw size={14} aria-hidden="true" />
          Retry
        </button>
        <button type="button" className="link-button" onClick={() => ui.discard(item.clientId)}>
          <Trash2 size={14} aria-hidden="true" />
          Delete
        </button>
        {item.failed?.message ? (
          <span className="msg-failed-why">{item.failed.message}</span>
        ) : null}
      </div>
    );
  }
  return (
    <div className="msg-foot">
      {state === 'waiting' ? <WifiOff size={14} aria-hidden="true" /> : null}
      <span>{state === 'waiting' ? 'Waiting for signal' : 'Sending…'}</span>
    </div>
  );
}

/** The hover toolbar on computers: React · Reply in thread · More (also shown on focus). */
function MessageTools({ m }: { m: ChatMessage }) {
  const ui = useChatUi();
  const who = m.author ? (m.author.id === ui.meId ? 'your' : `${m.author.nickname}’s`) : 'this';
  return (
    <div className="msg-tools" role="toolbar" aria-label={`Actions for ${who} message`}>
      {ui.canPost && !m.deleted ? (
        <button
          type="button"
          className="icon-button"
          aria-label="React"
          onClick={() => ui.openReactPicker(m)}
        >
          <SmilePlus size={20} aria-hidden="true" />
        </button>
      ) : null}
      {ui.canPost && !m.deleted && !ui.inThread && !m.threadId && m.kind !== 'system' ? (
        <button
          type="button"
          className="icon-button"
          aria-label="Reply in thread"
          onClick={() => ui.openThread(m.id)}
        >
          <MessagesSquare size={20} aria-hidden="true" />
        </button>
      ) : null}
      <button
        type="button"
        className="icon-button"
        aria-label="More actions"
        aria-haspopup="dialog"
        onClick={() => ui.openActions(m)}
      >
        <Ellipsis size={20} aria-hidden="true" />
      </button>
    </div>
  );
}

// ---- The bubble ----

function DeletedTrace({ m }: { m: ChatMessage }) {
  const ui = useChatUi();
  return (
    <p className="bubble bubble-trace">
      <span>{m.deleted === 'removed' ? 'Removed by admin' : 'Message deleted'}</span>
      {m.canRestore && ui.undoable.has(m.id) ? (
        <button type="button" className="link-button" onClick={() => void ui.actions.restore(m)}>
          Undo
        </button>
      ) : null}
    </p>
  );
}

/** The message's own text (and its quote and link preview), in one bubble. */
function TextBubble({ m, pending }: { m: ChatMessage; pending: boolean }) {
  const ui = useChatUi();
  const ctx = {
    people: m.mentions.people.map((p) => ({ id: p.id, nickname: p.nickname })),
    emoji: ui.emoji,
    meId: ui.meId,
  };
  const big = !m.replyTo && !m.preview && isEmojiOnly(m.text);
  const q = m.replyTo;
  return (
    <div
      className={cx(
        'bubble',
        big && 'bubble-emoji',
        m.mentionsMe && 'bubble-mention',
        q && 'has-quote',
      )}
    >
      {q ? <Quote q={q} onJump={pending || q.deleted ? undefined : () => ui.jumpTo(q.id)} /> : null}
      {m.text ? (
        <p className="bubble-text">
          <ChatText text={m.text} ctx={ctx} />
        </p>
      ) : null}
      {m.preview ? <LinkCard preview={m.preview} /> : null}
    </div>
  );
}

/** What a message shows, by kind. */
export function MessageContent({ m, pending = false }: { m: ChatMessage; pending?: boolean }) {
  if (m.deleted) return <DeletedTrace m={m} />;
  const text = m.text || m.replyTo ? <TextBubble m={m} pending={pending} /> : null;
  switch (m.kind) {
    case 'media':
      return (
        <>
          <MediaGrid m={m} />
          {text}
        </>
      );
    case 'voice':
      return m.voice ? <VoiceNoteView m={m} /> : null;
    case 'gif':
      return m.gif ? <GifView gif={m.gif} /> : null;
    case 'sticker':
      return m.sticker ? <StickerView sticker={m.sticker} /> : null;
    case 'poll':
      return m.poll ? <PollView m={m} /> : null;
    case 'location':
      return m.location ? <LocationCard m={m} /> : null;
    default:
      return m.media ? (
        <>
          <MediaShareCard media={m.media} />
          {text}
        </>
      ) : (
        text
      );
  }
}

// ---- One message ----

/** The crown after a reigning winner's nickname ("Drunk King 2027"), until the next ceremony. */
export function ReignCrown({ userId }: { userId: string | undefined }) {
  const ui = useChatUi();
  const titles = userId
    ? (ui.state?.reigning ?? []).filter((r) => r.userId === userId).map((r) => r.title)
    : [];
  if (!titles.length) return null;
  const label = titles.join(', ');
  return (
    <span className="msg-crown" role="img" aria-label={label} title={label}>
      <Crown size={14} aria-hidden="true" />
    </span>
  );
}

function Header({ m, mine }: { m: ChatMessage; mine: boolean }) {
  if (mine) return null;
  const name = m.author?.nickname ?? 'Someone';
  return (
    <div className="msg-meta">
      {m.author ? (
        <Link className="msg-name" to={`/people/${encodeURIComponent(m.author.id)}`}>
          {name}
        </Link>
      ) : (
        <span className="msg-name">{name}</span>
      )}
      <ReignCrown userId={m.author?.id} />
      <span aria-hidden="true">·</span>
      <TimeButton m={m} />
      {m.editedAt && !m.deleted ? <span>· edited</span> : null}
      {m.mentionsMe ? <span className="msg-tag">· mentions you</span> : null}
    </div>
  );
}

/** Under your own messages: the time (opening the actions), "edited" and "Seen by 9". */
function MineFoot({ m, seen }: { m: ChatMessage; seen: boolean }) {
  const ui = useChatUi();
  return (
    <div className="msg-foot">
      <TimeButton m={m} />
      {m.editedAt && !m.deleted ? <span>· edited</span> : null}
      {seen && m.seenCount ? (
        <button type="button" className="seen-button" onClick={() => ui.openSeen(m)}>
          <span aria-hidden="true">·</span>
          <CheckCheck size={14} aria-hidden="true" />
          Seen by {m.seenCount}
        </button>
      ) : null}
    </div>
  );
}

/**
 * A message's element id: "m-<id>" in the chat, "t-<id>" in a thread, so the same message can
 * show in both (the desktop side panel) without clashing.
 */
export function messageDomId(id: string, inThread: string | null): string {
  return inThread ? `t-${id}` : `m-${id}`;
}

export const MessageItem = memo(function MessageItem({
  shown,
  head,
  tail,
  seen,
  children,
}: {
  shown: ShownMessage;
  head: boolean;
  tail: boolean;
  /** "Seen by" goes under this one. */
  seen: boolean;
  /** Extra lines below (the thread screen has none). */
  children?: ReactNode;
}) {
  const ui = useChatUi();
  const { m, pending } = shown;
  const mine = m.author?.id === ui.meId;
  const hold = useLongPress(pending ? null : () => ui.openActions(m));

  if (m.kind === 'system' && !m.deleted && m.system) {
    return (
      <div className="msg-system" id={messageDomId(m.id, ui.inThread)} data-id={m.id}>
        <SystemPostRow m={m} />
      </div>
    );
  }

  const showThread = !ui.inThread && m.thread && m.thread.count > 0 && !m.deleted;
  return (
    <article
      id={messageDomId(m.id, ui.inThread)}
      data-id={m.id}
      className={cx(
        'msg',
        mine ? 'msg-mine' : 'msg-theirs',
        head && 'is-head',
        tail && 'is-tail',
        m.late && 'is-late',
        pending && 'is-pending',
      )}
      aria-label={messageLabel(m, ui.meId)}
      {...hold}
    >
      {!mine ? (
        head && m.author ? (
          <Avatar person={m.author} size={28} online={ui.onlineIds.has(m.author.id)} />
        ) : (
          <span className="msg-gutter" aria-hidden="true" />
        )
      ) : null}
      <div className="msg-body">
        {head ? <Header m={m} mine={mine} /> : null}
        {pending ? ui.extras.pendingPreview?.(pending) : null}
        <MessageContent m={m} pending={!!pending} />
        {m.late && !m.deleted ? (
          <p className="msg-late">
            <WifiOff size={14} aria-hidden="true" />
            {lateText(m)}
          </p>
        ) : null}
        {showThread ? <ThreadRow m={m} /> : null}
        {m.reactions.length && !m.deleted ? <Reactions m={m} /> : null}
        {pending ? (
          <PendingLine item={pending} />
        ) : mine && (tail || seen) ? (
          <MineFoot m={m} seen={seen} />
        ) : null}
        {children}
      </div>
      {pending ? null : <MessageTools m={m} />}
    </article>
  );
});
