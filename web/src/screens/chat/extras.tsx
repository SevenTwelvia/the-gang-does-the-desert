// The second wave of Chat, plugged into the chat screens' slots (design/briefs/CHAT-BUILD.md):
// attaching photos and videos (with "Also add to Media" and dropping files on computers),
// recording voice notes, the GIF picker, polls, sharing live location (and its mini map), the
// Stickers tab of the emoji picker, and what a message still in the outbox shows. Everything
// sends through the outbox; uploads run as its prepare step (lib/chatPrepare.ts), so they wait
// for signal and resume.

import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ATTACHMENTS_MAX,
  formatClock,
  type ChatAsset,
  type ChatMessage,
  type ChatState,
  type LiveLocationMinutes,
  type MessageKind,
} from '@dg/shared/client';
import { ChartColumn, ImagePlus, MapPin } from 'lucide-react';
import { sendMessage } from '../../api/chat';
import { MEDIA_PREPARE, VOICE_PREPARE } from '../../lib/chatPrepare';
import type { Position } from '../../lib/liveLocation';
import type { OutboxItem, SendBody } from '../../lib/outbox';
import { VoiceSession, type VoiceState } from '../../lib/voice';
import { useMe } from '../../session';
import {
  AttachTray,
  pickFiles,
  pickedSummary,
  releasePicked,
  toMediaFiles,
  type Picked,
} from './attach';
import { LocationSheet, PollSheet } from './ComposeSheets';
import { quoteOf } from './Composer';
import { GifPicker, type GifChoice } from './GifPicker';
import { PendingPreview } from './PendingPreview';
import { StickerTab } from './Stickers';
import { MicButton, VoicePanel } from './VoiceRecorder';

const LocationMap = lazy(() => import('./LocationMap'));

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
  /**
   * Files are waiting in the tray: Send hands the text to this (the message carries both), and
   * Send works with an empty box.
   */
  sendWith: ((msg: { text: string; mentions: string[]; alsoInChat: boolean }) => void) | null;
  /** The mic button itself (press and hold on phones), in place of a plain one. */
  micButton: ReactNode;
  /** What a message still in the outbox carries (thumbnails and upload progress, a GIF…). */
  pendingPreview: ((item: OutboxItem) => ReactNode) | null;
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

type OpenSheet = 'gif' | 'poll' | 'location' | null;

const pendingPreview = (item: OutboxItem) => <PendingPreview item={item} />;

const locationMap = (m: ChatMessage) => (
  <Suspense fallback={<MapPin size={28} aria-hidden="true" />}>
    <LocationMap m={m} />
  </Suspense>
);

export function useChatExtras(ctx: ExtrasContext): ChatExtras {
  const me = useMe();
  const client = useQueryClient();
  const latest = useRef(ctx);
  useEffect(() => {
    latest.current = ctx;
  });
  const [files, setFiles] = useState<Picked[]>([]);
  const [preparing, setPreparing] = useState(0);
  const [problems, setProblems] = useState<string[]>([]);
  const [mediaChoice, setMediaChoice] = useState<boolean | null>(null);
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const [voice] = useState(() => new VoiceSession());
  const fileInput = useRef<HTMLInputElement>(null);
  const filesRef = useRef(files);
  useEffect(() => {
    filesRef.current = files;
  }, [files]);

  // Leaving the chat stops any recording and lets go of the thumbnails.
  useEffect(
    () => () => {
      voice.cancel();
      releasePicked(filesRef.current);
    },
    [voice],
  );

  const state = ctx.state;
  const addToMedia = mediaChoice ?? state?.addToMediaDefault ?? false;
  const member = state ? !state.isGuest : false;
  const giphy = state?.giphy ?? null;
  const transcripts = state?.transcripts ?? false;
  const inThread = ctx.threadId !== null;

  /** Sends something the extras made, as a reply when one is set, in the thread when open. */
  const send = useCallback(
    (body: SendBody, kind: MessageKind, summary: string, prepare?: OutboxItem['prepare']) => {
      const c = latest.current;
      sendMessage(client, me.id, {
        body: {
          ...body,
          ...(c.replyTo ? { replyTo: c.replyTo.id } : {}),
          ...(c.threadId ? { threadId: c.threadId } : {}),
        },
        show: {
          kind,
          text: body.text ?? '',
          replyTo: c.replyTo ? quoteOf(c.replyTo, me.id) : null,
          threadId: c.threadId,
          alsoInChat: c.threadId ? !!body.alsoInChat : false,
          summary,
        },
        ...(prepare ? { prepare } : {}),
      });
      c.onSent();
    },
    [client, me.id],
  );

  const addFiles = useCallback((list: File[]) => {
    if (!list.length) return;
    const room = ATTACHMENTS_MAX - filesRef.current.length;
    setProblems([]);
    setPreparing((n) => n + Math.min(list.length, Math.max(0, room)));
    void pickFiles(list, room).then(({ picked, problems: issues }) => {
      setPreparing((n) => Math.max(0, n - Math.min(list.length, Math.max(0, room))));
      setFiles((now) => {
        const keep = picked.slice(0, Math.max(0, ATTACHMENTS_MAX - now.length));
        releasePicked(picked.slice(keep.length));
        return [...now, ...keep];
      });
      setProblems(issues);
    });
  }, []);

  const clearFiles = useCallback(() => {
    releasePicked(filesRef.current);
    setFiles([]);
    setProblems([]);
  }, []);

  const sendWith = useCallback(
    (msg: { text: string; mentions: string[]; alsoInChat: boolean }) => {
      const picked = filesRef.current;
      if (!picked.length) return;
      send(
        {
          text: msg.text,
          mentions: msg.mentions,
          ...(latest.current.threadId ? { alsoInChat: msg.alsoInChat } : {}),
        },
        'media',
        pickedSummary(picked),
        { kind: MEDIA_PREPARE, data: { files: toMediaFiles(picked), addToMedia } },
      );
      clearFiles();
    },
    [send, addToMedia, clearFiles],
  );

  const sendVoice = useCallback(
    (st: VoiceState) => {
      if (!st.blob) return;
      const durationMs = Math.max(300, Math.round(st.durationMs));
      send({}, 'voice', `Voice note · ${formatClock(durationMs)}`, {
        kind: VOICE_PREPARE,
        data: {
          blob: st.blob,
          mime: st.mime || 'audio/webm',
          durationMs,
          peaks: st.peaks,
          uploadId: null,
        },
      });
      voice.cancel();
    },
    [send, voice],
  );

  const sendGif = useCallback(
    (g: GifChoice) => {
      setSheet(null);
      if (g.source === 'house') {
        send(
          { gif: { source: 'house', id: g.id } },
          'gif',
          g.asset.name ? `GIF · ${g.asset.name}` : 'GIF',
        );
      } else {
        send({ gif: g }, 'gif', g.title ? `GIF · ${g.title}` : 'GIF');
      }
    },
    [send],
  );

  const sendSticker = useCallback(
    (a: ChatAsset) =>
      send({ sticker: a.id }, 'sticker', a.name ? `Sticker · ${a.name}` : 'Sticker'),
    [send],
  );

  const sendPoll = useCallback(
    (poll: { question: string; options: string[] }) =>
      send({ poll }, 'poll', `Poll: ${poll.question}`),
    [send],
  );

  const shareLocation = useCallback(
    (minutes: LiveLocationMinutes, at: Position) =>
      send(
        { location: { minutes, lat: at.lat, lon: at.lon, accuracyM: at.accuracyM } },
        'location',
        'Sharing live location',
      ),
    [send],
  );

  const closeSheet = useCallback(() => setSheet(null), []);

  return useMemo((): ChatExtras => {
    const attach: AttachItem[] = [
      {
        key: 'media',
        label: 'Photo or video',
        icon: <ImagePlus size={22} aria-hidden="true" />,
        onSelect: () => fileInput.current?.click(),
      },
      {
        key: 'poll',
        label: 'Poll',
        icon: <ChartColumn size={22} aria-hidden="true" />,
        onSelect: () => setSheet('poll'),
      },
      {
        key: 'location',
        label: 'Live location',
        icon: <MapPin size={22} aria-hidden="true" />,
        onSelect: () => setSheet('location'),
      },
    ];
    const tray = (
      <>
        <input
          ref={fileInput}
          type="file"
          accept="image/*,video/*"
          multiple
          className="visually-hidden"
          tabIndex={-1}
          aria-label={
            inThread ? 'Choose photos or videos for your reply' : 'Choose photos or videos'
          }
          onChange={(e) => {
            const list = [...(e.target.files ?? [])];
            e.target.value = '';
            addFiles(list);
          }}
        />
        <AttachTray
          files={files}
          preparing={preparing}
          problems={problems}
          addToMedia={addToMedia}
          onRemove={(key) =>
            setFiles((list) => {
              releasePicked(list.filter((p) => p.key === key));
              return list.filter((p) => p.key !== key);
            })
          }
          onCaption={(key, caption) =>
            setFiles((list) => list.map((p) => (p.key === key ? { ...p, caption } : p)))
          }
          onClear={clearFiles}
          onDismiss={() => setProblems([])}
        />
        <VoicePanel session={voice} transcripts={transcripts} onSend={sendVoice} />
        <GifPicker
          open={sheet === 'gif'}
          onClose={closeSheet}
          giphy={giphy}
          canAdd={member}
          onPick={sendGif}
        />
        <PollSheet open={sheet === 'poll'} onClose={closeSheet} onSend={sendPoll} />
        <LocationSheet open={sheet === 'location'} onClose={closeSheet} onShare={shareLocation} />
      </>
    );
    return {
      attach,
      addToMedia: { on: addToMedia, set: setMediaChoice },
      onGif: () => setSheet('gif'),
      onVoice: () => void voice.start(true),
      onDropFiles: addFiles,
      tray,
      stickers: (done) => (
        <StickerTab
          canAdd={member}
          onPick={(a) => {
            sendSticker(a);
            done();
          }}
        />
      ),
      locationMap,
      sendWith: files.length ? sendWith : null,
      micButton: <MicButton session={voice} />,
      pendingPreview,
    };
  }, [
    files,
    preparing,
    problems,
    addToMedia,
    sheet,
    voice,
    member,
    giphy,
    transcripts,
    inThread,
    addFiles,
    clearFiles,
    sendWith,
    sendVoice,
    sendGif,
    sendSticker,
    sendPoll,
    shareLocation,
    closeSheet,
  ]);
}
