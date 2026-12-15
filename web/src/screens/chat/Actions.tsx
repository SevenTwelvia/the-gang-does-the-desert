// What a long-press (or a tap on the time, a right-click, the "More" button) opens
// (design/mockups/Chat-Actions.dc.html): quick reactions, then what can be done with the
// message. Also the small sheets around messages: who reacted, who has seen it, and the
// full-screen photo and video viewer.

import { useEffect, useRef } from 'react';
import {
  ArchiveRestore,
  Bookmark,
  BookmarkX,
  CaptionsOff,
  CheckCheck,
  Copy,
  ImagePlus,
  MessagesSquare,
  Paperclip,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Reply,
  ShieldX,
  Tag,
  Trophy,
  Undo2,
  X,
} from 'lucide-react';
import {
  QUICK_REACTIONS,
  type ChatAttachment,
  type ChatMessage,
  type Reaction,
} from '@dg/shared/client';
import { useSeenBy } from '../../api/chat';
import { Avatar } from '../../components/art';
import { Sheet } from '../../components/Sheet';
import { Row, RowButton, Spinner, cx } from '../../components/ui';
import { plural } from '../../lib/format';
import { useToast } from '../../session';
import { usePrizeOffer } from '../prizes/TargetSheet';
import { QUICK_NAMES } from './emojiData';
import { messageSummary, timeText } from './layout';
import { sharedTitleNoun } from './TitleSheet';
import { useChatUi } from './ui';

const icon = (I: typeof Reply) => <I size={20} aria-hidden="true" />;

export function ActionsSheet({ m, onClose }: { m: ChatMessage; onClose: () => void }) {
  const ui = useChatUi();
  const toast = useToast();
  const mine = m.author?.id === ui.meId;
  const live = !m.deleted;
  const who = m.author ? (mine ? 'your' : `${m.author.nickname}’s`) : 'the automatic';
  const then = (fn: () => void) => () => {
    onClose();
    fn();
  };
  const canThread = ui.canPost && live && !ui.inThread && !m.threadId && m.kind !== 'system';
  const canNameShared = ui.canPost && ((live && m.pinned !== null) || m.thread !== null);
  const sharedNoun = sharedTitleNoun(m);
  // A voice note used in Prizes keeps its transcript (canUnsend is false while it's used).
  const transcript = mine && m.canUnsend && m.voice?.transcript.status === 'done';
  // The writer's photos and videos that aren't in Media yet.
  const toMedia =
    mine && live && m.kind === 'media' && m.attachments.some((a) => a.mediaId === null);
  // Prizes: messages with words (text or a voice note's transcript), while voting is open and
  // the viewer is going; the server says which categories and nominees.
  const worded = !!m.text.trim() || m.voice?.transcript.status === 'done';
  const prize = usePrizeOffer(live && worded && m.kind !== 'system' ? { messageId: m.id } : null);

  return (
    <Sheet open onClose={onClose} title="Message" closeLabel="Close">
      {ui.canPost && live ? (
        <div className="react-bar" role="group" aria-label={`React to ${who} message`}>
          {QUICK_REACTIONS.map((e) => {
            const on = m.reactions.some((r) => r.emoji === e && r.mine);
            const name = QUICK_NAMES[e] ?? e;
            return (
              <button
                key={e}
                type="button"
                className={cx('react-quick', on && 'is-mine')}
                aria-pressed={on}
                aria-label={on ? `Your reaction: ${name}. Tap to remove it` : `React with ${name}`}
                onClick={then(() => void ui.actions.react(m, e, !on))}
              >
                <span aria-hidden="true">{e}</span>
              </button>
            );
          })}
          <button
            type="button"
            className="react-quick react-more"
            aria-label="More emoji, including our custom ones"
            onClick={then(() => ui.openReactPicker(m))}
          >
            <Plus size={22} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <div className="actions-preview">
        <span className="actions-who">
          {m.author ? (mine ? 'You' : m.author.nickname) : 'Automatic post'} ·{' '}
          {timeText(m.writtenAt)}
        </span>
        <span className="actions-summary">{messageSummary(m, ui.meId)}</span>
      </div>

      <div className="list">
        {ui.canPost && live ? (
          <RowButton icon={icon(Reply)} title="Reply" onClick={then(() => ui.reply(m))} />
        ) : null}
        {canThread ? (
          <RowButton
            icon={icon(MessagesSquare)}
            title="Reply in thread"
            onClick={then(() => ui.openThread(m.id))}
          />
        ) : null}
        {ui.canPost && live ? (
          <RowButton
            icon={icon(m.pinned ? PinOff : Pin)}
            title={m.pinned ? 'Unpin' : 'Pin'}
            onClick={then(() => void ui.actions.pin(m, !m.pinned))}
          />
        ) : null}
        {canNameShared ? (
          <RowButton
            icon={icon(Tag)}
            title={m.title ? `Edit ${sharedNoun} title` : `Name ${sharedNoun}`}
            sub={m.title ?? undefined}
            onClick={then(() => ui.openTitle(m, 'shared'))}
          />
        ) : null}
        {live ? (
          <RowButton
            icon={icon(m.bookmarked ? BookmarkX : Bookmark)}
            title={m.bookmarked ? 'Remove bookmark' : 'Bookmark'}
            onClick={then(() => void ui.actions.bookmark(m, !m.bookmarked))}
          />
        ) : null}
        {live && m.bookmarked ? (
          <RowButton
            icon={icon(Tag)}
            title={m.bookmarkTitle ? 'Edit bookmark title' : 'Name bookmark'}
            sub={m.bookmarkTitle ?? undefined}
            onClick={then(() => ui.openTitle(m, 'bookmark'))}
          />
        ) : null}
        {live && m.text ? (
          <RowButton
            icon={icon(Copy)}
            title="Copy text"
            onClick={then(() => {
              void navigator.clipboard
                ?.writeText(m.text)
                .then(() => toast('Copied'))
                .catch(() => toast('Couldn’t copy that here.'));
            })}
          />
        ) : null}
        {mine && m.seenCount !== null && live ? (
          <RowButton
            icon={icon(CheckCheck)}
            title="Seen by"
            value={String(m.seenCount)}
            onClick={then(() => ui.openSeen(m))}
          />
        ) : null}
      </div>

      {(m.canEdit || m.canUnsend || transcript) && live ? (
        <div className="list">
          {m.canEdit ? (
            <RowButton icon={icon(Pencil)} title="Edit" onClick={then(() => ui.edit(m))} />
          ) : null}
          {transcript ? (
            <RowButton
              icon={icon(CaptionsOff)}
              title="Delete transcript"
              onClick={then(() => void ui.actions.deleteTranscript(m))}
            />
          ) : null}
          {m.canUnsend ? (
            <RowButton
              icon={icon(Undo2)}
              title="Unsend"
              sub="Leaves “Message deleted”. You can restore it for 30 days."
              onClick={then(() => {
                void ui.actions.remove(m).then((r) => r && ui.markUndoable(m.id));
              })}
            />
          ) : null}
        </div>
      ) : null}

      {prize.nominate || prize.evidence ? (
        <div className="list">
          {prize.nominate ? (
            <RowButton
              icon={icon(Trophy)}
              title={prize.nominate}
              sub="Sends it to Games"
              onClick={then(() => ui.openPrize(m, 'nominate'))}
            />
          ) : null}
          {prize.evidence ? (
            <RowButton
              icon={icon(Paperclip)}
              title="Use as prize evidence"
              onClick={then(() => ui.openPrize(m, 'evidence'))}
            />
          ) : null}
        </div>
      ) : null}

      {toMedia ? (
        <div className="list">
          <RowButton
            icon={icon(ImagePlus)}
            title="Add to Media"
            value="Photos & videos"
            onClick={then(() => void ui.actions.addToMedia(m))}
          />
        </div>
      ) : null}

      {m.canRemove && !mine && live ? (
        <div className="list">
          <RowButton
            icon={icon(ShieldX)}
            title="Remove (admin)"
            sub="Shows “Removed by admin” to everyone"
            danger
            onClick={then(() => {
              void ui.actions.remove(m).then((r) => r && ui.markUndoable(m.id));
            })}
          />
        </div>
      ) : null}

      {m.deleted && m.canRestore ? (
        <div className="list">
          <RowButton
            icon={icon(ArchiveRestore)}
            title="Restore"
            sub="Brings the message back for everyone"
            onClick={then(() => void ui.actions.restore(m))}
          />
        </div>
      ) : null}
    </Sheet>
  );
}

/** Who reacted with one emoji (a long-press or right-click on the reaction). */
export function ReactorsSheet({ r, onClose }: { r: Reaction; onClose: () => void }) {
  const more = r.count - r.names.length;
  return (
    <Sheet open onClose={onClose} title={`${r.emoji} · ${r.count}`} closeLabel="Close">
      <div className="list">
        {r.names.map((n) => (
          <Row key={n} title={n} />
        ))}
        {more > 0 ? <Row title={`and ${plural(more, 'other')}`} /> : null}
      </div>
    </Sheet>
  );
}

/** "Seen by 9": who has read up to the message. */
export function SeenSheet({ m, onClose }: { m: ChatMessage; onClose: () => void }) {
  const ui = useChatUi();
  const seen = useSeenBy(m.id);
  return (
    <Sheet
      open
      onClose={onClose}
      title={`Seen by ${seen.data?.length ?? m.seenCount ?? 0}`}
      closeLabel="Close"
    >
      {seen.data ? (
        seen.data.length ? (
          <div className="list">
            {seen.data.map((p) => (
              <Row
                key={p.id}
                leading={<Avatar person={p} size={32} online={ui.onlineIds.has(p.id)} />}
                title={p.nickname}
              />
            ))}
          </div>
        ) : (
          <p className="muted">Nobody has seen it yet.</p>
        )
      ) : (
        <Spinner label="Loading who has seen it" />
      )}
    </Sheet>
  );
}

/** A photo or video, full screen. */
export function MediaViewer({ a, onClose }: { a: ChatAttachment; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  const what = a.type === 'video' ? 'Video' : 'Photo';
  return (
    <dialog
      ref={ref}
      className="viewer"
      aria-label={a.caption ? `${what}: ${a.caption}` : what}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <button type="button" className="viewer-close" aria-label="Close" onClick={onClose}>
        <X size={24} aria-hidden="true" />
      </button>
      {a.type === 'video' ? (
        <video
          className="viewer-media"
          src={a.file?.url}
          poster={a.poster?.url}
          controls
          autoPlay
          playsInline
        />
      ) : (
        <img className="viewer-media" src={a.file?.url} alt={a.caption} />
      )}
      {a.caption ? <p className="viewer-caption">{a.caption}</p> : null}
    </dialog>
  );
}
