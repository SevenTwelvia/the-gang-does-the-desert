// Chat data (requirements §8, design/briefs/CHAT-BUILD.md): query keys, loading, and one
// message store for the open chat that merges pages, changes (GET /api/chat/changes after each
// live 'chat' event) and the outbox's pending messages. The merging rules are pure functions,
// tested in chat.test.ts.

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  TYPING_MS,
  compareMessages,
  messageCursor,
  type ChatAssets,
  type ChatBadge,
  type ChatChanges,
  type ChatMembers,
  type ChatMessage,
  type ChatMute,
  type ChatState,
  type MessagePage,
  type PersonLite,
  type SeenBy,
  type ThreadListItem,
  type ThreadView,
} from '@dg/shared/client';
import { serverNow } from '../lib/clock';
import { outboxFor, type Outbox, type OutboxItem, type SendBody } from '../lib/outbox';
import { api, isApiError } from './client';

export const chatKeys = {
  state: ['chat', 'state'] as const,
  badge: ['chat', 'badge'] as const,
  /** The open chat's messages (see ChatWindow). */
  window: ['chat', 'window'] as const,
  threads: ['chat', 'thread'] as const,
  threadList: ['chat', 'threads'] as const,
  thread: (id: string) => ['chat', 'thread', id] as const,
  pins: ['chat', 'pins'] as const,
  bookmarks: ['chat', 'bookmarks'] as const,
  seen: (id: string) => ['chat', 'seen', id] as const,
  members: ['chat', 'members'] as const,
  assets: ['chat', 'assets'] as const,
};

const enc = encodeURIComponent;

// ---- Reads ----

export const fetchChatState = async (): Promise<ChatState> => {
  const v = presenceVersion;
  const s = await api.get<ChatState>('/api/chat');
  if (s.online && v === presenceVersion) setOnlineUsers(s.online);
  return s;
};

export function useChatState() {
  return useQuery({ queryKey: chatKeys.state, queryFn: fetchChatState });
}

/** The Chat tab's unread count (and live locations, for Home). */
export function useChatBadge() {
  return useQuery({
    queryKey: chatKeys.badge,
    queryFn: () => api.get<ChatBadge>('/api/chat/badge'),
  });
}

export function useThread(id: string) {
  return useQuery({
    queryKey: chatKeys.thread(id),
    queryFn: () => api.get<ThreadView>(`/api/chat/threads/${enc(id)}`),
  });
}

export function useThreads(enabled = true) {
  return useQuery({
    queryKey: chatKeys.threadList,
    enabled,
    queryFn: () =>
      api.get<{ threads: ThreadListItem[] }>('/api/chat/threads').then((r) => r.threads),
  });
}

export function usePins(enabled = true) {
  return useQuery({
    queryKey: chatKeys.pins,
    enabled,
    queryFn: () => api.get<{ messages: ChatMessage[] }>('/api/chat/pins').then((r) => r.messages),
  });
}

export function useBookmarks(enabled = true) {
  return useQuery({
    queryKey: chatKeys.bookmarks,
    enabled,
    queryFn: () =>
      api.get<{ messages: ChatMessage[] }>('/api/chat/bookmarks').then((r) => r.messages),
  });
}

export function useSeenBy(id: string | null) {
  return useQuery({
    queryKey: chatKeys.seen(id ?? ''),
    enabled: Boolean(id),
    queryFn: () => api.get<SeenBy>(`/api/chat/messages/${enc(id!)}/seen`).then((r) => r.people),
  });
}

export function useChatMembers(enabled = true) {
  return useQuery({
    queryKey: chatKeys.members,
    enabled,
    queryFn: async () => {
      const v = presenceVersion;
      const res = await api.get<ChatMembers>('/api/chat/members');
      if (res.online && v === presenceVersion) setOnlineUsers(res.online);
      return res;
    },
  });
}

/** Custom emoji, stickers and house GIFs. They rarely change. */
export function useChatAssets(enabled = true) {
  return useQuery({
    queryKey: chatKeys.assets,
    enabled,
    staleTime: 5 * 60_000,
    queryFn: () => api.get<ChatAssets>('/api/chat/assets'),
  });
}

/** Custom emoji by shortcode, for showing :tumbleweed: as its picture. */
export function useEmojiMap(): ReadonlyMap<string, string> {
  const assets = useChatAssets();
  return useMemo(
    () => new Map((assets.data?.emoji ?? []).map((e) => [e.name, e.url] as const)),
    [assets.data],
  );
}

// ---- The message store (pure) ----

/** A message shows in the main chat: not a thread reply, unless also sent to the chat. */
export function inMainChat(m: Pick<ChatMessage, 'threadId' | 'alsoInChat'>): boolean {
  return m.threadId === null || m.alsoInChat;
}

/** Adds or replaces messages by id, in chat order. */
export function mergeMessages(
  list: readonly ChatMessage[],
  incoming: readonly ChatMessage[],
): ChatMessage[] {
  if (!incoming.length) return list as ChatMessage[];
  const byId = new Map(list.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort(compareMessages);
}

/** The part of the chat the app has loaded, plus where it stood when the chat opened. */
export interface ChatWindow {
  /** Main-chat messages, in chat order. */
  messages: ChatMessage[];
  /** There's more to load above or below. */
  hasBefore: boolean;
  hasAfter: boolean;
  /** The change number this copy is caught up to. */
  rev: number;
  /** The read point when the chat opened, so "New messages" stays put while reading. */
  readSeqAtOpen: number;
  /** Where the list opens: a message (highlighted when asked for by ?m=), or the bottom. */
  focus: { id: string; highlight: boolean } | null;
  /** Changes each time the window is replaced, so the list knows to place itself again. */
  epoch: number;
  /**
   * The message asked for is a reply only in its thread: the window opened at the thread's
   * first message, and the thread should open at the reply.
   */
  thread?: { id: string; messageId: string } | null;
}

/** Whether a message falls inside the loaded stretch of the chat. */
export function withinWindow(win: ChatWindow, m: ChatMessage): boolean {
  const first = win.messages[0];
  const last = win.messages[win.messages.length - 1];
  if (!first || !last) return !win.hasBefore && !win.hasAfter;
  return (
    (!win.hasBefore || compareMessages(m, first) >= 0) &&
    (!win.hasAfter || compareMessages(m, last) <= 0)
  );
}

/**
 * Merges messages that changed or arrived into the window: ones already shown are replaced
 * (or dropped if they left the main chat); new main-chat ones are added when they fall in the
 * loaded stretch (a late message lands back where it was written). Thread-only replies stay out.
 */
export function mergeIntoWindow(win: ChatWindow, incoming: readonly ChatMessage[]): ChatWindow {
  if (!incoming.length) return win;
  const shown = new Set(win.messages.map((m) => m.id));
  const gone = new Set<string>();
  const add: ChatMessage[] = [];
  for (const m of incoming) {
    if (!inMainChat(m)) {
      if (shown.has(m.id)) gone.add(m.id);
    } else if (shown.has(m.id) || withinWindow(win, m)) {
      add.push(m);
    }
  }
  if (!add.length && !gone.size) return win;
  const kept = gone.size ? win.messages.filter((m) => !gone.has(m.id)) : win.messages;
  return { ...win, messages: mergeMessages(kept, add) };
}

export function applyChanges(win: ChatWindow, changes: ChatChanges): ChatWindow {
  const merged = mergeIntoWindow(win, changes.messages);
  return merged === win && changes.rev === win.rev ? win : { ...merged, rev: changes.rev };
}

/** A page loaded above (older) or below (newer) the window. */
export function applyPage(win: ChatWindow, page: MessagePage, dir: 'before' | 'after'): ChatWindow {
  const messages = mergeMessages(win.messages, page.messages.filter(inMainChat));
  return dir === 'before'
    ? { ...win, messages, hasBefore: page.hasBefore }
    : { ...win, messages, hasAfter: page.hasAfter };
}

/** Changed messages that belong to an open thread: its first message and its replies. */
export function applyToThread(view: ThreadView, incoming: readonly ChatMessage[]): ThreadView {
  let root = view.root;
  const replies: ChatMessage[] = [];
  for (const m of incoming) {
    if (m.id === root.id && !view.rootHidden) root = m;
    else if (m.threadId === root.id) replies.push(m);
  }
  if (root === view.root && !replies.length) return view;
  return {
    root,
    replies: mergeMessages(view.replies, replies),
    ...(view.rootHidden ? { rootHidden: true } : {}),
  };
}

/** A message on screen: one from the server, or one still in the outbox. */
export interface ShownMessage {
  m: ChatMessage;
  pending: OutboxItem | null;
}

/** A pending message dressed as one from the server, so it shows like any other. */
export function pendingMessage(item: OutboxItem, me: PersonLite): ChatMessage {
  return {
    id: `pending:${item.clientId}`,
    // After everything the server has, among messages written at the same moment.
    seq: Number.MAX_SAFE_INTEGER,
    clientId: item.clientId,
    author: me,
    kind: item.show.kind,
    text: item.show.text,
    writtenAt: item.writtenAt,
    createdAt: item.writtenAt,
    late: false,
    editedAt: null,
    deleted: null,
    replyTo: item.show.replyTo,
    threadId: item.show.threadId,
    alsoInChat: item.show.alsoInChat,
    thread: null,
    mentions: { everyone: false, people: [] },
    mentionsMe: false,
    reactions: [],
    attachments: [],
    voice: null,
    media: null,
    gif: null,
    sticker: null,
    poll: null,
    location: null,
    preview: null,
    system: null,
    pinned: null,
    title: null,
    bookmarked: false,
    bookmarkTitle: null,
    seenCount: null,
    canEdit: false,
    canUnsend: false,
    canRemove: false,
    canRestore: false,
  };
}

/**
 * The messages to show: the server's, plus outbox items it doesn't have yet (one whose
 * clientId already came back from the server shows only once), in chat order.
 */
export function withPending(
  messages: readonly ChatMessage[],
  items: readonly OutboxItem[],
  me: PersonLite,
): ShownMessage[] {
  const arrived = new Set(messages.map((m) => m.clientId).filter((c): c is string => !!c));
  const shown: ShownMessage[] = messages.map((m) => ({ m, pending: null }));
  for (const item of items) {
    if (!arrived.has(item.clientId)) shown.push({ m: pendingMessage(item, me), pending: item });
  }
  return shown.sort((a, b) => compareMessages(a.m, b.m));
}

/** Outbox items for the main chat, or for one thread. */
export function pendingFor(items: readonly OutboxItem[], threadId: string | null): OutboxItem[] {
  return items.filter((i) =>
    threadId === null ? !i.show.threadId || i.show.alsoInChat : i.show.threadId === threadId,
  );
}

// ---- Loading the window ----

let epochs = 0;

function pagePath(q: { before?: string; after?: string; around?: string }): string {
  const params = new URLSearchParams(q as Record<string, string>).toString();
  return `/api/chat/messages${params ? `?${params}` : ''}`;
}

/**
 * Opens the chat: at a message asked for (?m=, a pin or a search result), else at the first
 * unread message, else at the bottom.
 */
export async function loadWindow(client: QueryClient, around: string | null): Promise<ChatWindow> {
  const state = await client.fetchQuery({
    queryKey: chatKeys.state,
    queryFn: fetchChatState,
    staleTime: 0,
  });
  readSeqSent = Math.max(readSeqSent, state.lastReadSeq);
  const target = around ?? state.firstUnreadId;
  let page: MessagePage;
  let focus: ChatWindow['focus'] = target ? { id: target, highlight: Boolean(around) } : null;
  try {
    page = await api.get<MessagePage>(pagePath(target ? { around: target } : {}));
  } catch (err) {
    // A message that's gone, or one this person can't see: open at the bottom instead.
    if (!target || !isApiError(err) || err.status !== 404) throw err;
    page = await api.get<MessagePage>(pagePath({}));
    focus = null;
  }
  const messages = mergeMessages([], page.messages.filter(inMainChat));
  let thread: ChatWindow['thread'] = null;
  if (around && focus && !messages.some((m) => m.id === around)) {
    // A reply only in its thread (a notification, an old link): the server opened the chat
    // at the thread's first message. Show that, and say which thread to open.
    const reply =
      page.messages.find((m) => m.id === around) ??
      (await api
        .get<ThreadView>(`/api/chat/threads/${enc(around)}`)
        .then((v) => v.replies.find((m) => m.id === around) ?? null)
        .catch(() => null));
    if (reply?.threadId && !reply.alsoInChat) {
      thread = { id: reply.threadId, messageId: reply.id };
      focus = { id: reply.threadId, highlight: true };
    }
  }
  return {
    messages,
    hasBefore: page.hasBefore,
    hasAfter: page.hasAfter,
    rev: state.rev,
    readSeqAtOpen: state.lastReadSeq,
    focus,
    epoch: ++epochs,
    thread,
  };
}

/**
 * The open chat's messages. Dropped soon after the chat closes, so opening it again starts
 * at the first unread message.
 */
export function useChatWindow(around: string | null) {
  const client = useQueryClient();
  return useQuery({
    queryKey: chatKeys.window,
    queryFn: () => loadWindow(client, around),
    staleTime: Infinity,
    gcTime: 1000,
    refetchOnWindowFocus: false,
  });
}

const loading = { before: false, after: false };

/** Loads the next page above (older) or below (newer) what's shown. */
export async function loadMore(client: QueryClient, dir: 'before' | 'after'): Promise<void> {
  const win = client.getQueryData<ChatWindow>(chatKeys.window);
  if (!win || loading[dir] || !(dir === 'before' ? win.hasBefore : win.hasAfter)) return;
  const edge = dir === 'before' ? win.messages[0] : win.messages[win.messages.length - 1];
  if (!edge) return;
  loading[dir] = true;
  try {
    const page = await api.get<MessagePage>(pagePath({ [dir]: messageCursor(edge) }));
    client.setQueryData<ChatWindow>(chatKeys.window, (w) =>
      w && w.epoch === win.epoch ? applyPage(w, page, dir) : w,
    );
  } finally {
    loading[dir] = false;
  }
}

/** Shows a message: it's already loaded (true), or the window moves to it. */
export async function jumpTo(
  client: QueryClient,
  id: string,
  highlight = true,
): Promise<'here' | 'moved'> {
  const win = client.getQueryData<ChatWindow>(chatKeys.window);
  if (win?.messages.some((m) => m.id === id)) return 'here';
  const next = await loadWindow(client, id);
  client.setQueryData<ChatWindow>(chatKeys.window, (w) => ({
    ...next,
    // The "New messages" line keeps its place while the chat stays open.
    readSeqAtOpen: w?.readSeqAtOpen ?? next.readSeqAtOpen,
    focus: next.focus ? { ...next.focus, highlight } : null,
  }));
  return 'moved';
}

/** Jump to latest: loads the newest page if it isn't loaded already. */
export async function jumpToLatest(client: QueryClient): Promise<void> {
  const win = client.getQueryData<ChatWindow>(chatKeys.window);
  if (!win?.hasAfter) return;
  const page = await api.get<MessagePage>(pagePath({}));
  client.setQueryData<ChatWindow>(chatKeys.window, (w) =>
    w
      ? {
          ...w,
          messages: mergeMessages([], page.messages.filter(inMainChat)),
          hasBefore: page.hasBefore,
          hasAfter: page.hasAfter,
          focus: null,
          epoch: ++epochs,
          thread: null,
        }
      : w,
  );
}

// ---- Catching up with changes ----

let catching: Promise<void> | null = null;
let catchAgain = false;

async function catchUpOnce(client: QueryClient): Promise<void> {
  const win = client.getQueryData<ChatWindow>(chatKeys.window);
  if (!win) {
    // No chat open: an open thread just reloads.
    void client.invalidateQueries({ queryKey: chatKeys.threads });
    return;
  }
  const changes = await api.get<ChatChanges>(`/api/chat/changes?since=${win.rev}`);
  if (changes.reset) {
    void client.invalidateQueries({ queryKey: chatKeys.window });
    void client.invalidateQueries({ queryKey: chatKeys.threads });
    return;
  }
  client.setQueryData<ChatWindow>(chatKeys.window, (w) =>
    w && w.epoch === win.epoch ? applyChanges(w, changes) : w,
  );
  for (const [key, view] of client.getQueriesData<ThreadView>({ queryKey: chatKeys.threads })) {
    if (view) client.setQueryData(key, applyToThread(view, changes.messages));
  }
  // Whoever just posted has stopped typing.
  for (const m of changes.messages) if (m.author) typingStopped(m.author.id);
}

/** Fetches what changed since the open chat's copy (one request at a time; extras coalesce). */
export function catchUp(client: QueryClient): Promise<void> {
  if (catching) {
    catchAgain = true;
    return catching;
  }
  catching = (async () => {
    do {
      catchAgain = false;
      await catchUpOnce(client).catch(() => undefined);
    } while (catchAgain);
  })().finally(() => {
    catching = null;
  });
  return catching;
}

/** A live 'chat' event: something in the chat changed. */
export function chatChanged(client: QueryClient): void {
  void catchUp(client);
  void client.invalidateQueries({ queryKey: chatKeys.state });
  void client.invalidateQueries({ queryKey: chatKeys.badge });
  void client.invalidateQueries({ queryKey: chatKeys.pins });
  void client.invalidateQueries({ queryKey: chatKeys.bookmarks });
  void client.invalidateQueries({ queryKey: chatKeys.threadList });
}

/** A message the server sent back after a change: it replaces the old copy everywhere. */
export function putMessage(client: QueryClient, m: ChatMessage): void {
  client.setQueryData<ChatWindow>(chatKeys.window, (w) => (w ? mergeIntoWindow(w, [m]) : w));
  for (const [key, view] of client.getQueriesData<ThreadView>({ queryKey: chatKeys.threads })) {
    if (view) client.setQueryData(key, applyToThread(view, [m]));
  }
  if (m.threadId || m.thread) {
    void client.invalidateQueries({ queryKey: chatKeys.threadList });
  }
  const replaceIn = (list: ChatMessage[] | undefined, keep: boolean) =>
    list?.flatMap((x) => (x.id === m.id ? (keep ? [m] : []) : [x]));
  client.setQueryData<ChatMessage[]>(chatKeys.pins, (l) => replaceIn(l, m.pinned !== null));
  client.setQueryData<ChatMessage[]>(chatKeys.bookmarks, (l) => replaceIn(l, m.bookmarked));
  client.setQueryData<ChatState>(chatKeys.state, (s) =>
    s ? { ...s, pins: replaceIn(s.pins, m.pinned !== null) ?? s.pins } : s,
  );
}

// ---- Reading ----

let readSeqSent = 0;
let readSeqWanted = 0;
let readTimer: number | undefined;

/** Where this person's read point is (or is about to be): marking read only goes past it. */
export function readPoint(client: QueryClient): number {
  const state = client.getQueryData<ChatState>(chatKeys.state);
  return Math.max(readSeqSent, readSeqWanted, state?.lastReadSeq ?? 0);
}

/** Marks the chat read up to a message shown on screen (never moves back). */
export function markRead(client: QueryClient, seq: number): void {
  if (seq <= readSeqSent || seq <= readSeqWanted || seq >= Number.MAX_SAFE_INTEGER) return;
  readSeqWanted = seq;
  window.clearTimeout(readTimer);
  readTimer = window.setTimeout(() => {
    const wanted = readSeqWanted;
    if (wanted <= readSeqSent) return;
    readSeqSent = wanted;
    api
      .post<{ lastReadSeq: number; unread: number }>('/api/chat/read', { seq: wanted })
      .then((r) => {
        client.setQueryData<ChatBadge>(chatKeys.badge, (b) => (b ? { ...b, unread: r.unread } : b));
        client.setQueryData<ChatState>(chatKeys.state, (s) =>
          s ? { ...s, lastReadSeq: r.lastReadSeq, unread: r.unread } : s,
        );
      })
      .catch(() => {
        // Try again with the next message shown.
        readSeqSent = Math.min(readSeqSent, wanted - 1);
      });
  }, 400);
}

let seenTimer: number | undefined;

/**
 * Someone signed out: forget the read point, typing and online state kept for them in this tab, so
 * the next person to sign in here starts from their own (sign-in doesn't reload the page).
 */
export function resetChatSession(): void {
  window.clearTimeout(readTimer);
  readTimer = undefined;
  readSeqSent = 0;
  readSeqWanted = 0;
  window.clearTimeout(seenTimer);
  seenTimer = undefined;
  typers.clear();
  typingSnapshots.clear();
  window.clearTimeout(typingTimer);
  typingTimer = undefined;
  typingListeners.forEach((l) => l());
  clearOnlineUsers();
}

/**
 * Someone read the chat: the "Seen by" count under the viewer's newest message may have grown.
 * Waits a moment, since several people often read at once.
 */
export function chatRead(client: QueryClient, meId: string, userId: string): void {
  if (userId === meId) {
    // Read on another of this person's devices.
    void client.invalidateQueries({ queryKey: chatKeys.badge });
    void client.invalidateQueries({ queryKey: chatKeys.state });
    return;
  }
  window.clearTimeout(seenTimer);
  seenTimer = window.setTimeout(() => {
    const win = client.getQueryData<ChatWindow>(chatKeys.window);
    const mine = win?.messages.filter((m) => m.author?.id === meId && !m.deleted).at(-1);
    if (!mine) return;
    void api
      .get<SeenBy>(`/api/chat/messages/${enc(mine.id)}/seen`)
      .then((r) => {
        client.setQueryData(chatKeys.seen(mine.id), r.people);
        client.setQueryData<ChatWindow>(chatKeys.window, (w) =>
          w
            ? {
                ...w,
                messages: w.messages.map((m) =>
                  m.id === mine.id ? { ...m, seenCount: r.people.length } : m,
                ),
              }
            : w,
        );
      })
      .catch(() => undefined);
  }, 1500);
}

// ---- Changes (each returns the message as the server now has it) ----

const msgPath = (id: string, rest = '') => `/api/chat/messages/${enc(id)}${rest}`;

export const chatApi = {
  edit: (id: string, text: string, mentions: string[]) =>
    api.patch<ChatMessage>(msgPath(id), { text, mentions }),
  /** Unsends your own message, or removes someone else's (admins). */
  remove: (id: string) => api.del<ChatMessage>(msgPath(id)),
  restore: (id: string) => api.post<ChatMessage>(msgPath(id, '/restore')),
  react: (id: string, emoji: string, on: boolean) =>
    api.put<ChatMessage>(msgPath(id, '/reactions'), { emoji, on }),
  vote: (id: string, optionId: string | null) =>
    api.put<ChatMessage>(msgPath(id, '/vote'), { optionId }),
  closePoll: (id: string) => api.post<ChatMessage>(msgPath(id, '/close-poll')),
  pin: (id: string, on: boolean) =>
    on ? api.put<ChatMessage>(msgPath(id, '/pin')) : api.del<ChatMessage>(msgPath(id, '/pin')),
  setTitle: (id: string, title: string | null) =>
    api.put<ChatMessage>(msgPath(id, '/title'), { title }),
  bookmark: (id: string, on: boolean) =>
    on
      ? api.put<ChatMessage>(msgPath(id, '/bookmark'))
      : api.del<ChatMessage>(msgPath(id, '/bookmark')),
  setBookmarkTitle: (id: string, title: string | null) =>
    api.put<ChatMessage>(msgPath(id, '/bookmark/title'), { title }),
  deleteTranscript: (id: string) => api.del<ChatMessage>(msgPath(id, '/transcript')),
  stopLocation: (id: string) => api.post<ChatMessage>(`/api/chat/locations/${enc(id)}/stop`),
  mute: (mute: ChatMute) => api.put<ChatMute>('/api/chat/mute', mute),
};

/** After a pin, title or mute change: the banner, the counts and the lists catch up. */
export function chatStateChanged(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: chatKeys.state });
  void client.invalidateQueries({ queryKey: chatKeys.pins });
  void client.invalidateQueries({ queryKey: chatKeys.bookmarks });
  void client.invalidateQueries({ queryKey: chatKeys.threadList });
}

// ---- Online presence ----

const EMPTY_ONLINE: ReadonlySet<string> = new Set();
let onlineUsers: ReadonlySet<string> = EMPTY_ONLINE;
let presenceVersion = 0;
const onlineListeners = new Set<() => void>();

function notifyOnline(): void {
  onlineListeners.forEach((l) => l());
}

/** Replaces the set of currently online user IDs (from live `hello` or chat fetches). */
export function setOnlineUsers(ids: readonly string[]): void {
  presenceVersion++;
  const next = ids.length ? new Set(ids) : EMPTY_ONLINE;
  if (next.size === onlineUsers.size && [...next].every((id) => onlineUsers.has(id))) return;
  onlineUsers = next;
  notifyOnline();
}

/** A live `presence` event: someone came online or went offline. */
export function presenceChanged(userId: string, online: boolean): void {
  presenceVersion++;
  if (online === onlineUsers.has(userId)) return;
  const next = new Set(onlineUsers);
  if (online) next.add(userId);
  else next.delete(userId);
  onlineUsers = next.size ? next : EMPTY_ONLINE;
  notifyOnline();
}

/** Clears online presence (on sign-out or when the live channel drops). */
export function clearOnlineUsers(): void {
  presenceVersion++;
  if (!onlineUsers.size) return;
  onlineUsers = EMPTY_ONLINE;
  notifyOnline();
}

/** User IDs currently online in chat (kept live over /api/live). */
export function useOnlineUsers(): ReadonlySet<string> {
  return useSyncExternalStore(
    (l) => {
      onlineListeners.add(l);
      return () => onlineListeners.delete(l);
    },
    () => onlineUsers,
  );
}

// ---- Typing ----

interface Typer {
  nickname: string;
  until: number;
}

/** Who's typing where ('' is the main chat, else a thread's id). */
const typers = new Map<string, Map<string, Typer>>();
const typingSnapshots = new Map<string, readonly string[]>();
const typingListeners = new Set<() => void>();
let typingTimer: number | undefined;
const NOBODY: readonly string[] = [];

function typingChanged(): void {
  const now = Date.now();
  typingSnapshots.clear();
  let next = Infinity;
  for (const [where, people] of typers) {
    for (const [id, t] of people) {
      if (t.until <= now) people.delete(id);
      else next = Math.min(next, t.until);
    }
    if (!people.size) typers.delete(where);
  }
  window.clearTimeout(typingTimer);
  if (next < Infinity) typingTimer = window.setTimeout(typingChanged, next - now + 50);
  typingListeners.forEach((l) => l());
}

/** A live 'typing' event. */
export function typingStarted(e: { userId: string; nickname: string; threadId: string | null }) {
  const where = e.threadId ?? '';
  const people = typers.get(where) ?? new Map<string, Typer>();
  people.set(e.userId, { nickname: e.nickname, until: Date.now() + TYPING_MS });
  typers.set(where, people);
  typingChanged();
}

function typingStopped(userId: string): void {
  let changed = false;
  for (const people of typers.values()) changed = people.delete(userId) || changed;
  if (changed) typingChanged();
}

/** Nicknames of people typing in the main chat (null) or a thread, not counting the viewer. */
export function useTyping(threadId: string | null, meId: string): readonly string[] {
  const where = threadId ?? '';
  return useSyncExternalStore(
    (l) => {
      typingListeners.add(l);
      return () => typingListeners.delete(l);
    },
    () => {
      let names = typingSnapshots.get(where);
      if (!names) {
        const people = typers.get(where);
        names = people
          ? [...people.entries()].filter(([id]) => id !== meId).map(([, t]) => t.nickname)
          : NOBODY;
        typingSnapshots.set(where, names);
      }
      return names;
    },
  );
}

// ---- The outbox ----

/** The signed-in person's outbox, wired to send through the API and update the chat. */
export function chatOutbox(client: QueryClient, meId: string): Outbox {
  return outboxFor(meId, {
    // For this person only: after someone else signs in here, it waits instead (401).
    send: (body) => api.post<ChatMessage>('/api/chat/messages', body, { as: meId }),
    onSent: (m) => putMessage(client, m),
    // The written time is stamped on the server's clock: one running a few minutes slow would
    // otherwise make every message look written offline and slot it back in the chat.
    now: serverNow,
  });
}

/** Keeps the outbox sending while the app is open, on any screen. */
export function useOutboxRunner(meId: string): void {
  const client = useQueryClient();
  useEffect(() => chatOutbox(client, meId).start(), [client, meId]);
}

/** What's waiting in the outbox. */
export function useOutbox(meId: string): { outbox: Outbox; items: readonly OutboxItem[] } {
  const client = useQueryClient();
  const outbox = chatOutbox(client, meId);
  const items = useSyncExternalStore(outbox.subscribe, outbox.snapshot);
  return { outbox, items };
}

/** Sends a message through the outbox (shows at once; sends when there's signal). */
export function sendMessage(
  client: QueryClient,
  meId: string,
  input: { body: SendBody; show: OutboxItem['show']; prepare?: OutboxItem['prepare'] },
): OutboxItem {
  const item = chatOutbox(client, meId).add(input);
  // Sending while reading old messages takes you to the newest, where it shows.
  if (!input.show.threadId || input.show.alsoInChat) void jumpToLatest(client);
  return item;
}
