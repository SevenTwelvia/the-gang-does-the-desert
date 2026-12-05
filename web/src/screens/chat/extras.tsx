// The slots the second wave of Chat fills (design/briefs/CHAT-BUILD.md): attaching photos and
// videos (with "Also add to Media" and dropping files on desktop), recording voice notes, the
// GIF picker, polls, sharing live location (and its mini map), and the Stickers tab of the
// emoji picker. The chat screens ask useChatExtras() what's available; anything missing simply
// doesn't show (no dead buttons). Wave 2 fills this file in.

import type { ReactNode } from 'react';
import type { ChatMessage, ChatState } from '@dg/shared/client';

export interface AttachItem {
  key: string;
  label: string;
  icon: ReactNode;
  onSelect: () => void;
}

export interface ChatExtras {
  /** The composer's + menu: "Photo or video", "Poll", "Live location". Empty: no + button. */
  attach: AttachItem[];
  /** The + menu's "Also add to Media" switch (photos and videos). */
  addToMedia: { on: boolean; set: (on: boolean) => void } | null;
  /** The GIF button beside the message box. */
  onGif: (() => void) | null;
  /** The mic button (shown while the message box is empty). */
  onVoice: (() => void) | null;
  /** Files dropped on the conversation (computers). */
  onDropFiles: ((files: File[]) => void) | null;
  /** Shown just above the message box: chosen files, the recorder, a poll being written. */
  tray: ReactNode;
  /** The emoji picker's Stickers tab: sends the sticker picked, then calls `done`. */
  stickers: ((done: () => void) => ReactNode) | null;
  /** The small map inside a live location bubble. */
  locationMap: ((m: ChatMessage) => ReactNode) | null;
}

export interface ExtrasContext {
  /** The main chat (null) or a thread. */
  threadId: string | null;
  state: ChatState | undefined;
  /** Puts the message the extras make in reply to this one (or null). */
  replyTo: ChatMessage | null;
  /** Called once something was sent, so the composer can clear its reply. */
  onSent: () => void;
}

/** Nothing yet: wave 2 returns its pieces here. */
export function useChatExtras(_ctx: ExtrasContext): ChatExtras {
  return {
    attach: [],
    addToMedia: null,
    onGif: null,
    onVoice: null,
    onDropFiles: null,
    tray: null,
    stickers: null,
    locationMap: null,
  };
}
