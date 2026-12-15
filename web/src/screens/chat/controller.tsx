// Puts a chat screen together: builds what its messages can reach (ChatUi) and owns the sheets
// they open (actions, emoji, who reacted, seen by, the photo viewer, Prizes' nominate and
// evidence sheet). The chat and the thread screen each use one, with their own reply, thread and
// jump behaviour.

import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ChatAttachment, ChatMessage, PersonLite, Reaction } from '@dg/shared/client';
import { chatOutbox, useChatState, useEmojiMap, useOnlineUsers } from '../../api/chat';
import { useHome } from '../../api/queries';
import { useMe } from '../../session';
import { ActionsSheet, MediaViewer, ReactorsSheet, SeenSheet } from './Actions';
import { TargetSheet, type TargetMode } from '../prizes/TargetSheet';
import { EmojiPicker } from './EmojiPicker';
import type { ChatExtras } from './extras';
import { TitleSheet, type TitleKind } from './TitleSheet';
import { useMessageActions, useOnline, useUndoable, useWide, type ChatUi } from './ui';

const EMPTY_ONLINE: ReadonlySet<string> = new Set();

type OpenSheet =
  | { kind: 'actions'; m: ChatMessage }
  | { kind: 'react'; m: ChatMessage }
  | { kind: 'reactors'; r: Reaction }
  | { kind: 'seen'; m: ChatMessage }
  | { kind: 'title'; m: ChatMessage; titleKind: TitleKind }
  | { kind: 'viewer'; a: ChatAttachment }
  | { kind: 'prize'; m: ChatMessage; mode: TargetMode }
  | null;

export interface ScreenBehaviour {
  inThread: string | null;
  extras: ChatExtras;
  reply: (m: ChatMessage) => void;
  edit: (m: ChatMessage) => void;
  openThread: (id: string) => void;
  jumpTo: (id: string) => void;
}

export function useChatController(b: ScreenBehaviour): {
  ui: ChatUi;
  /** The open sheet, to render inside the screen's ChatUiProvider. */
  sheets: ReactNode;
} {
  const me = useMe();
  const client = useQueryClient();
  const state = useChatState();
  const home = useHome();
  const emoji = useEmojiMap();
  const actions = useMessageActions();
  const wide = useWide();
  const online = useOnline();
  const liveOnline = useOnlineUsers();
  const onlineIds = state.data?.canPost === false ? EMPTY_ONLINE : liveOnline;
  const [undoable, markUndoable] = useUndoable();
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const close = useCallback(() => setSheet(null), []);

  const lite: PersonLite = useMemo(
    () => ({
      id: me.id,
      nickname: me.nickname,
      firstName: me.firstName,
      lastName: me.lastName,
      color: me.color,
      avatarUrl: me.avatarUrl,
      kind: me.kind,
    }),
    [me.id, me.nickname, me.firstName, me.lastName, me.color, me.avatarUrl, me.kind],
  );

  const current = home.data && home.data.mode !== 'none' ? (home.data.current?.id ?? null) : null;
  const { inThread, extras, reply, edit, openThread, jumpTo } = b;
  const ui: ChatUi = useMemo(
    () => ({
      meId: me.id,
      me: lite,
      state: state.data,
      emoji,
      canPost: state.data?.canPost ?? true,
      wide,
      currentTripId: current,
      inThread,
      actions,
      extras,
      openActions: (m) => setSheet({ kind: 'actions', m }),
      openReactPicker: (m) => setSheet({ kind: 'react', m }),
      openThread,
      jumpTo,
      openViewer: (a) => setSheet({ kind: 'viewer', a }),
      openReactors: (_m, r) => setSheet({ kind: 'reactors', r }),
      openSeen: (m) => setSheet({ kind: 'seen', m }),
      openTitle: (m, titleKind) => setSheet({ kind: 'title', m, titleKind }),
      openPrize: (m, mode) => setSheet({ kind: 'prize', m, mode }),
      reply,
      edit,
      undoable,
      markUndoable,
      retry: (clientId) => chatOutbox(client, me.id).retry(clientId),
      discard: (clientId) => chatOutbox(client, me.id).remove(clientId),
      online,
      onlineIds,
    }),
    [
      me.id,
      lite,
      state.data,
      emoji,
      wide,
      current,
      inThread,
      actions,
      extras,
      openThread,
      jumpTo,
      reply,
      edit,
      undoable,
      markUndoable,
      client,
      online,
      onlineIds,
    ],
  );

  const sheets = (
    <>
      {sheet?.kind === 'actions' ? <ActionsSheet m={sheet.m} onClose={close} /> : null}
      {sheet?.kind === 'react' ? (
        <EmojiPicker
          open
          title="React"
          onClose={close}
          onPick={(e) => {
            const m = sheet.m;
            const on = !m.reactions.some((r) => r.emoji === e && r.mine);
            close();
            void actions.react(m, e, on);
          }}
        />
      ) : null}
      {sheet?.kind === 'reactors' ? <ReactorsSheet r={sheet.r} onClose={close} /> : null}
      {sheet?.kind === 'seen' ? <SeenSheet m={sheet.m} onClose={close} /> : null}
      {sheet?.kind === 'title' ? (
        <TitleSheet target={{ m: sheet.m, kind: sheet.titleKind }} onClose={close} />
      ) : null}
      {sheet?.kind === 'viewer' ? <MediaViewer a={sheet.a} onClose={close} /> : null}
      {sheet?.kind === 'prize' ? (
        <TargetSheet mode={sheet.mode} target={{ messageId: sheet.m.id }} onClose={close} />
      ) : null}
    </>
  );

  return { ui, sheets };
}
