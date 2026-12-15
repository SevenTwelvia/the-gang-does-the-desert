// The group chat (design/mockups/Chat.dc.html, Desktop-Chat.dc.html, Dark-Chat.dc.html): the
// header, the pin banner, the guest banner, the messages and the message box. On computers a
// side panel shows threads, pins and members beside it.

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { PIN_BANNER_COUNT, type ChatMessage, type ChatState } from '@dg/shared/client';
import {
  Bell,
  BellOff,
  ImagePlus,
  MessageSquareText,
  PanelRightClose,
  PanelRightOpen,
  Pin,
  Search,
} from 'lucide-react';
import {
  chatKeys,
  jumpTo as loadAround,
  pendingFor,
  useChatState,
  useChatWindow,
  useOutbox,
  useTyping,
  withPending,
  type ChatWindow,
} from '../../api/chat';
import { Button, Spinner, cx } from '../../components/ui';
import { useMe, useNow } from '../../session';
import { Composer } from './Composer';
import { useChatController } from './controller';
import { useChatExtras } from './extras';
import { dropNote, guestBanner, memberCountText, messageSummary } from './layout';
import { MessageList, scrollToMessage } from './MessageList';
import { isMuted } from './mute';
import { MuteSheet } from './MuteSheet';
import { messagePath, type PinsTab } from './Pins';
import { MembersSheet, SidePanel, ThreadsSheet, type PanelTab } from './SidePanel';
import { ChatUiProvider, useChatOverscrollLock, useViewingChat } from './ui';

const CHAT_NAME = 'The Gang';

/** "Pinned · 1 of 3": the newest pins, one at a time. Tapping goes to it and shows the next. */
function PinBanner({
  pins,
  total,
  onGo,
}: {
  pins: ChatMessage[];
  total: number;
  onGo: (m: ChatMessage) => void;
}) {
  const me = useMe();
  const [index, setIndex] = useState(0);
  if (!pins.length) return null;
  const i = index % pins.length;
  const m = pins[i]!;
  const summary = messageSummary(m, me.id);
  const spoken = m.title ? `${m.title}: ${summary}` : summary;
  return (
    <div className="pin-banner">
      <button
        type="button"
        className="pin-banner-main"
        aria-label={`Pinned message ${i + 1} of ${pins.length}: ${spoken}. Tap for the next pin.`}
        onClick={() => {
          onGo(m);
          setIndex(i + 1);
        }}
      >
        <Pin size={16} aria-hidden="true" />
        <span className="pin-banner-text">
          <span className="pin-banner-count">
            Pinned · {i + 1} of {pins.length}
          </span>
          <span className="pin-banner-summary">
            {m.title ? (
              <>
                <strong className="pin-banner-name">{m.title}</strong>
                <span aria-hidden="true"> · </span>
                {summary}
              </>
            ) : (
              summary
            )}
          </span>
        </span>
      </button>
      <Link
        className="pin-banner-all"
        to="/chat/pins"
        aria-label={`All ${total} pins and your bookmarks`}
      >
        All {total}
      </Link>
    </div>
  );
}

function GuestBanner({ state }: { state: ChatState }) {
  const banner = guestBanner(state);
  if (!banner) return null;
  return (
    <p className="guest-banner">
      <strong>{banner.who}</strong> {banner.rest}
    </p>
  );
}

function MuteButton({
  state,
  onClick,
  wide,
}: {
  state: ChatState | undefined;
  onClick: () => void;
  wide: boolean;
}) {
  const now = useNow(60_000);
  const muted = state ? isMuted(state.mute, now) : false;
  const Icon = muted ? BellOff : Bell;
  const mode = muted ? 'muted' : state?.mute.mentionsOnly ? 'mentions only' : null;
  // Phones show only the bell, so its name says when it isn't the usual.
  const label = wide
    ? `Chat notifications: ${mode ?? 'on'}`
    : `Mute and notifications${mode ? `, ${mode}` : ''}`;
  return (
    <button type="button" className="icon-button" aria-label={label} onClick={onClick}>
      <Icon size={22} aria-hidden="true" />
    </button>
  );
}

/** Files dragged over the conversation on a computer (wave 2 attaches them). */
function useDropZone(onDrop: ((files: File[]) => void) | null) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  if (!onDrop) return { dragging: false, handlers: {} };
  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files');
  return {
    dragging,
    handlers: {
      onDragEnter: (e: DragEvent) => {
        if (!hasFiles(e)) return;
        depth.current += 1;
        setDragging(true);
      },
      onDragLeave: (e: DragEvent) => {
        if (!hasFiles(e)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (!depth.current) setDragging(false);
      },
      onDragOver: (e: DragEvent) => {
        if (hasFiles(e)) e.preventDefault();
      },
      onDrop: (e: DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth.current = 0;
        setDragging(false);
        onDrop([...e.dataTransfer.files]);
      },
    },
  };
}

export function Chat() {
  const me = useMe();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const target = params.get('m');
  // The message asked for when the chat opened; later ones jump within the open chat. Once
  // loaded it's forgotten, so a reload of the window (after a long time away) opens at the
  // first unread message, not back at this one.
  const [opened, setOpened] = useState(target);
  const win = useChatWindow(opened);
  if (win.data && opened !== null) setOpened(null);
  const state = useChatState();
  const { items } = useOutbox(me.id);
  const typing = useTyping(null, me.id);
  const [reply, setReply] = useState<ChatMessage | null>(null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [muteOpen, setMuteOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [panel, setPanel] = useState<{
    tab: PanelTab;
    threadId: string | null;
    /** A reply to show in the open thread. */
    focusId: string | null;
    pins: PinsTab;
  }>({
    tab: 'pins',
    threadId: null,
    focusId: null,
    pins: 'pins',
  });
  const [panelHidden, setPanelHidden] = useState(false);
  const screenRef = useRef<HTMLDivElement>(null);
  useViewingChat();
  useChatOverscrollLock(screenRef);

  const clearReply = useCallback(() => setReply(null), []);
  const extras = useChatExtras({
    threadId: null,
    state: state.data,
    replyTo: reply,
    onSent: clearReply,
  });

  const jumpTo = useCallback(
    (id: string) => {
      if (scrollToMessage(id)) return;
      void loadAround(client, id).then((where) => {
        if (where === 'here') scrollToMessage(id);
      });
    },
    [client],
  );
  const startEdit = useCallback((m: ChatMessage) => {
    setReply(null);
    setEditing(m);
  }, []);
  const startReply = useCallback((m: ChatMessage) => {
    setEditing(null);
    setReply(m);
  }, []);
  const wideNow = useRef(false);
  const openThread = useCallback(
    (id: string, focusId: string | null = null) => {
      if (wideNow.current) {
        setPanel((p) => ({ ...p, tab: 'thread', threadId: id, focusId }));
        setPanelHidden(false);
      } else {
        void navigate(
          focusId
            ? messagePath({ id: focusId, threadId: id, alsoInChat: false })
            : `/chat/thread/${encodeURIComponent(id)}`,
        );
      }
    },
    [navigate],
  );
  const { ui, sheets } = useChatController({
    inThread: null,
    extras,
    reply: startReply,
    edit: startEdit,
    openThread,
    jumpTo,
  });
  useEffect(() => {
    wideNow.current = ui.wide;
  }, [ui.wide]);

  // /chat?m=<id> while the chat is open (a pin, a bookmark, a notification): go there, then
  // tidy the address so going back doesn't jump again.
  const handled = useRef<string | null>(target);
  const loaded = Boolean(win.data);
  useEffect(() => {
    if (!target || !loaded) return;
    if (handled.current !== target) jumpTo(target);
    handled.current = null;
    setParams(
      (p) => {
        p.delete('m');
        return p;
      },
      { replace: true },
    );
  }, [target, loaded, jumpTo, setParams]);

  // A reply only in its thread (from a notification or a link): the chat shows the thread's
  // first message, and the thread opens at the reply. (After the address is tidied above, so
  // going back from the thread lands on the chat, not on the link again.)
  const threadAsked = win.data?.thread ?? null;
  useEffect(() => {
    if (!threadAsked) return;
    // Once: coming back to the chat shows the chat.
    client.setQueryData<ChatWindow>(chatKeys.window, (w) => (w ? { ...w, thread: null } : w));
    openThread(threadAsked.id, threadAsked.messageId);
  }, [threadAsked, openThread, client]);

  const shown = useMemo(
    () => (win.data ? withPending(win.data.messages, pendingFor(items, null), ui.me) : []),
    [win.data, items, ui.me],
  );
  const drop = useDropZone(ui.wide ? extras.onDropFiles : null);

  const s = state.data;
  const onlineCount = ui.onlineIds.size;
  const banner = s ? s.pins.slice(0, PIN_BANNER_COUNT) : [];
  const openPinned = (m: ChatMessage) => {
    if (m.threadId && !m.alsoInChat) openThread(m.threadId, m.id);
    else jumpTo(m.id);
  };

  const header = ui.wide ? (
    <header className="chat-header is-wide">
      <h1 className="chat-title">{CHAT_NAME}</h1>
      {s ? (
        <button
          type="button"
          className="chat-members-chip"
          aria-label={`${memberCountText(s)}. Show the member list${onlineCount ? `, ${onlineCount} online` : ''}`}
          onClick={() => {
            setPanel((p) => ({ ...p, tab: 'members' }));
            setPanelHidden(false);
          }}
        >
          <span>{memberCountText(s)}</span>
          {onlineCount ? (
            <span className="chat-online-pill">
              <span className="online-dot" aria-hidden="true" />
              {onlineCount} online
            </span>
          ) : null}
        </button>
      ) : null}
      <span className="chat-header-end">
        <Link className="btn btn-secondary btn-small" to="/search">
          <Search size={16} aria-hidden="true" />
          Search chat
        </Link>
        <MuteButton state={s} onClick={() => setMuteOpen(true)} wide />
        <button
          type="button"
          className="btn btn-secondary btn-small"
          aria-expanded={!panelHidden}
          onClick={() => setPanelHidden((h) => !h)}
        >
          {panelHidden ? (
            <PanelRightOpen size={16} aria-hidden="true" />
          ) : (
            <PanelRightClose size={16} aria-hidden="true" />
          )}
          {panelHidden ? 'Show panel' : 'Hide panel'}
        </button>
      </span>
    </header>
  ) : (
    <header className="chat-header">
      <span className="chat-header-group">
        <Link className="icon-button" to="/search" aria-label="Search">
          <Search size={21} aria-hidden="true" />
        </Link>
        <button
          type="button"
          className="icon-button"
          aria-label={s?.threadCount ? `Threads (${s.threadCount})` : 'Threads'}
          onClick={() => setThreadsOpen(true)}
        >
          <MessageSquareText size={21} aria-hidden="true" />
        </button>
      </span>
      <div className="chat-header-title">
        <h1 className="chat-title">{CHAT_NAME}</h1>
        {s ? (
          <button
            type="button"
            className="chat-sub chat-sub-button"
            aria-label={`${memberCountText(s)}. Show the member list${onlineCount ? `, ${onlineCount} online` : ''}`}
            onClick={() => setMembersOpen(true)}
          >
            <span>{memberCountText(s)}</span>
            {onlineCount ? (
              <span className="chat-online-pill">
                <span aria-hidden="true">·</span>
                <span className="online-dot" aria-hidden="true" />
                {onlineCount} online
              </span>
            ) : null}
          </button>
        ) : null}
      </div>
      <span className="chat-header-group">
        <Link className="icon-button" to="/chat/pins" aria-label="Pins and bookmarks">
          <Pin size={21} aria-hidden="true" />
        </Link>
        <MuteButton state={s} onClick={() => setMuteOpen(true)} wide={false} />
      </span>
    </header>
  );

  return (
    <ChatUiProvider value={ui}>
      <div
        ref={screenRef}
        className={cx('chat-screen', ui.wide && 'is-wide', ui.wide && !panelHidden && 'has-panel')}
      >
        <section className="chat-main" aria-label={CHAT_NAME} {...drop.handlers}>
          {header}
          {s ? <PinBanner pins={banner} total={s.pinCount} onGo={openPinned} /> : null}
          {s ? <GuestBanner state={s} /> : null}
          {win.data ? (
            <MessageList
              shown={shown}
              win={win.data}
              label={`Messages in ${CHAT_NAME}`}
              typing={typing}
            />
          ) : win.error ? (
            <div className="chat-list-wrap chat-error">
              <p className="muted">Couldn’t load the chat.</p>
              <Button variant="secondary" small onClick={() => void win.refetch()}>
                Try again
              </Button>
            </div>
          ) : (
            <div className="chat-list-wrap">
              <Spinner label="Loading the chat" />
            </div>
          )}
          <Composer
            key={editing?.id ?? 'new'}
            threadId={null}
            reply={reply}
            onCancelReply={clearReply}
            editing={editing}
            onCancelEdit={() => setEditing(null)}
            placeholder={`Message ${CHAT_NAME}`}
            extras={extras}
          />
          {drop.dragging ? (
            <div className="drop-zone" aria-hidden="true">
              <ImagePlus size={32} />
              <p className="drop-zone-title">Drop to attach to your message</p>
              <p className="drop-zone-sub">{dropNote(extras.addToMedia?.on ?? false)}</p>
            </div>
          ) : null}
        </section>
        {ui.wide && !panelHidden ? (
          <SidePanel
            tab={panel.tab}
            onTab={(tab) => setPanel((p) => ({ ...p, tab }))}
            threadId={panel.threadId}
            threadFocusId={panel.focusId}
            onOpenThread={(id) => openThread(id)}
            onClearThread={() => setPanel((p) => ({ ...p, threadId: null, focusId: null }))}
            pinsTab={panel.pins}
            onPinsTab={(pins) => setPanel((p) => ({ ...p, pins }))}
            onOpenMessage={openPinned}
            onJumpOut={jumpTo}
          />
        ) : null}
      </div>
      <MuteSheet open={muteOpen} onClose={() => setMuteOpen(false)} />
      <MembersSheet open={membersOpen} onClose={() => setMembersOpen(false)} />
      <ThreadsSheet
        open={threadsOpen}
        onClose={() => setThreadsOpen(false)}
        onOpenThread={(id) => openThread(id)}
      />
      {sheets}
    </ChatUiProvider>
  );
}
