// One photo or video's details and actions: who took it and when, caption and hashtags, people
// tagged, favorite and reactions, downloads, sharing, the cover, hiding and deleting, take-down
// requests and comments. The phone viewer shows them on black under the picture ("dark"); the
// desktop side panel and the desktop viewer show them in a light panel ("panel").

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  MEDIA_TRASH_DAYS,
  checkMediaComment,
  type MediaComment,
  type MediaItem,
  type PersonLite,
  type Reaction,
} from '@dg/shared/client';
import {
  ArchiveRestore,
  Download,
  Eye,
  EyeOff,
  Flag,
  Frame,
  MessageCircle,
  Pencil,
  Share,
  SmilePlus,
  Star,
  Tag,
  Trash2,
  TriangleAlert,
  UserPlus,
} from 'lucide-react';
import { errorMessage } from '../../api/client';
import { useEmojiMap } from '../../api/chat';
import { itemChanged, itemsErased, mediaApi, mediaKeys, mediaUrls } from '../../api/media';
import { tripsChanged } from '../../api/queries';
import { Avatar } from '../../components/art';
import { Sheet } from '../../components/Sheet';
import { Button, cx } from '../../components/ui';
import { plural } from '../../lib/format';
import { useMe, useNow, useToast } from '../../session';
import { EmojiPicker } from '../chat/EmojiPicker';
import { MediaPrizeButtons } from '../prizes/TargetSheet';
import { emojiName } from '../chat/emojiData';
import { EditSheet, ShareSheet, TagSheet, TakedownSheet } from './ItemSheets';
import { trashLeftLabel } from './timeline';

const whenFmt = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});
const shortFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

/** "Thu, Jan 27, 5:41 PM" in the viewer's own time. */
export function takenWhen(ms: number): string {
  return whenFmt.format(ms);
}

/** How the time was found, when it isn't the camera's own. */
const SOURCE_NOTE: Record<MediaItem['takenSource'], string | null> = {
  camera: null,
  file: 'Time from the file',
  upload: 'Time it was uploaded',
  chat: null,
};

/** "Used as the trip cover · change the cover before deleting". */
export function inUseNote(inUse: string[]): string | null {
  if (!inUse.length) return null;
  const first = inUse[0]!;
  if (first === 'Trip cover') return 'Used as the trip cover · change the cover before deleting';
  if (first === 'Prize nominee') return 'Nominated for a prize · remove it there before deleting';
  return `Used as ${first.toLowerCase()} · remove it there before deleting`;
}

export type SheetName = 'edit' | 'tags' | 'share' | 'takedown' | 'react' | null;

/**
 * Everything the details can do to an item. Each change stores the server's answer
 * (itemChanged) or shows its error in a toast. `onGone` runs after the item went to the trash.
 */
export function useItemControls(
  item: MediaItem | undefined,
  opts: { onGone?: (item: MediaItem) => void; onRestored?: (item: MediaItem) => void } = {},
) {
  const client = useQueryClient();
  const toast = useToast();
  // Only admins have Recently deleted: for anyone else a delete is final.
  const admin = useMe().isAdmin;
  const [sheet, setSheet] = useState<SheetName>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const run = useCallback(
    async (key: string, call: () => Promise<MediaItem>, done?: string) => {
      setBusy(key);
      try {
        const next = itemChanged(client, await call());
        if (done) toast(done);
        return next;
      } catch (err) {
        toast(errorMessage(err));
        return null;
      } finally {
        setBusy(null);
      }
    },
    [client, toast],
  );

  const { onGone, onRestored } = opts;
  const actions = useMemo(() => {
    if (!item) return null;
    return {
      favorite: () => void run('fav', () => mediaApi.favorite(item.id, !item.favorited)),
      react: (emoji: string, on: boolean) =>
        void run('react', () => mediaApi.react(item.id, emoji, on)),
      hide: () =>
        void run(
          'hide',
          () => mediaApi.hide(item.id, !item.hidden),
          item.hidden ? 'Shown to the group again' : 'Hidden from the group',
        ),
      remove: async () => {
        const next = await run(
          'delete',
          () => mediaApi.remove(item.id),
          admin ? 'Moved to Recently deleted' : 'Deleted',
        );
        if (next) onGone?.(next);
      },
      restore: async () => {
        const next = await run('restore', () => mediaApi.restore(item.id), 'Restored');
        if (next) onRestored?.(next);
      },
      erase: async () => {
        setBusy('erase');
        try {
          await mediaApi.erase(item.id);
          itemsErased(client, [item.id]);
          toast('Erased for good');
          onGone?.(item);
        } catch (err) {
          toast(errorMessage(err));
        } finally {
          setBusy(null);
        }
      },
      keep: (takedownId: string) =>
        void run('keep', () => mediaApi.keepAfterTakedown(takedownId), 'Kept it'),
      setCover: async () => {
        setBusy('cover');
        try {
          await mediaApi.setCover(item.tripId, item.id);
          tripsChanged(client);
          void client.invalidateQueries({ queryKey: mediaKeys.all });
          toast('Set as the trip cover');
        } catch (err) {
          toast(errorMessage(err));
        } finally {
          setBusy(null);
        }
      },
    };
  }, [item, run, client, toast, onGone, onRestored, admin]);

  return { sheet, setSheet, busy, actions, run, admin };
}

export type ItemControls = ReturnType<typeof useItemControls>;

/** The sheets the details open (one at a time). */
export function ItemSheets({
  item,
  controls,
  taggable,
  tripHashtags,
}: {
  item: MediaItem;
  controls: ItemControls;
  taggable: PersonLite[];
  tripHashtags: ReadonlyArray<{ tag: string }>;
}) {
  const { sheet, setSheet, actions } = controls;
  const close = () => setSheet(null);
  return (
    <>
      <EditSheet item={item} open={sheet === 'edit'} onClose={close} tripHashtags={tripHashtags} />
      <TagSheet item={item} open={sheet === 'tags'} onClose={close} taggable={taggable} />
      <ShareSheet item={item} open={sheet === 'share'} onClose={close} />
      <TakedownSheet item={item} open={sheet === 'takedown'} onClose={close} />
      <EmojiPicker
        open={sheet === 'react'}
        title="React"
        onClose={close}
        onPick={(e) => {
          close();
          const had = item.reactions.find((r) => r.emoji === e)?.mine ?? false;
          actions?.react(e, !had);
        }}
      />
    </>
  );
}

// ---- Pieces ----

function Byline({ item }: { item: MediaItem }) {
  const note = SOURCE_NOTE[item.takenSource];
  return (
    <div className="media-byline">
      <Avatar person={item.uploader} size={32} />
      <p>
        <span className="media-byline-name">{item.uploader.nickname}</span>
        <span className="media-byline-when"> · {takenWhen(item.takenAt)}</span>
        {note ? <span className="media-byline-note">{note}</span> : null}
      </p>
    </div>
  );
}

function CaptionBlock({ item, Heading }: { item: MediaItem; Heading: 'h1' | 'h2' }) {
  return (
    <div className="media-caption">
      {item.caption ? (
        <Heading className="media-caption-text">{item.caption}</Heading>
      ) : (
        // No caption: the screen still has a heading for screen readers.
        <Heading className="visually-hidden">
          {item.type === 'video' ? 'Video' : 'Photo'} by {item.uploader.nickname}
        </Heading>
      )}
      {item.hashtags.length ? (
        <p className="media-hashtags">
          {item.hashtags.map((h) => (
            <Link
              key={h}
              to={`/media?trip=${encodeURIComponent(item.tripId)}&tag=${encodeURIComponent(h)}`}
              aria-label={`#${h}: show everything with it`}
            >
              #{h}
            </Link>
          ))}
        </p>
      ) : null}
      {item.chatMessageId ? (
        <Link className="media-from-chat" to={`/chat?m=${encodeURIComponent(item.chatMessageId)}`}>
          <MessageCircle size={14} aria-hidden="true" />
          From the chat
        </Link>
      ) : null}
    </div>
  );
}

/** Uploader-only states: processing, couldn't be read, already in the trip. */
function StatusNote({ item, controls }: { item: MediaItem; controls: ItemControls }) {
  if (item.status === 'processing') {
    return (
      <p className="mnote" role="status">
        Processing… It shows to everyone once it’s ready.
      </p>
    );
  }
  if (item.status === 'failed') {
    return (
      <div className="mnote mnote-danger" role="status">
        <TriangleAlert size={18} aria-hidden="true" />
        <span className="mnote-text">
          Couldn’t read this file. Delete it, then try a JPEG, HEIC or MP4 copy.
        </span>
        {item.can.manage && !item.deletedAt ? (
          <button
            type="button"
            className="media-small-btn is-danger"
            disabled={controls.busy === 'delete'}
            onClick={() => void controls.actions?.remove()}
          >
            Delete
          </button>
        ) : null}
      </div>
    );
  }
  if (item.hidden && !item.deletedAt) {
    return (
      <p className="mnote" role="status">
        <EyeOff size={16} aria-hidden="true" />
        <span className="mnote-text">
          Hidden from the group · only {item.uploader.nickname} and the admins see it.
        </span>
      </p>
    );
  }
  if (item.status === 'duplicate' && item.duplicateOf) {
    return (
      <p className="mnote" role="status">
        Already in this trip · uploaded by {item.duplicateOf.uploader.nickname}.{' '}
        <Link to={`/media/item/${encodeURIComponent(item.duplicateOf.id)}`}>See it</Link>
      </p>
    );
  }
  return null;
}

/** People tagged: the first three, then "+4 more"; "Tag" adds people. */
function Tagged({
  item,
  controls,
  dark,
}: {
  item: MediaItem;
  controls: ItemControls;
  dark: boolean;
}) {
  const me = useMe();
  const [all, setAll] = useState(false);
  const people = item.taggedPeople;
  if (!people.length && !item.can.tag) return null;
  const name = (p: PersonLite) => (p.id === me.id ? 'You' : p.nickname);
  const shown = all ? people : people.slice(0, 3);
  const aria = people.length
    ? `Tagged: ${people.map((p) => (p.id === me.id ? 'you' : p.nickname)).join(', ')}`
    : 'Nobody tagged yet';
  return (
    <div className="media-tagged" role="group" aria-label={aria}>
      <Tag size={16} aria-hidden="true" className="media-tagged-icon" />
      {shown.map((p) => (
        <span key={p.id} className="media-hit">
          <span className="media-person">
            <Avatar person={p} size={22} />
            {name(p)}
          </span>
        </span>
      ))}
      {people.length > 3 ? (
        <button
          type="button"
          className="media-hit"
          aria-expanded={all}
          onClick={() => setAll((a) => !a)}
        >
          <span className="media-person media-person-more">
            {all ? 'Show fewer' : `+${people.length - 3} more`}
          </span>
        </button>
      ) : null}
      {item.can.tag || people.length ? (
        <button
          type="button"
          className="media-hit"
          onClick={() => controls.setSheet('tags')}
          aria-label={people.length ? 'Tag or untag people' : 'Tag people'}
        >
          <span className={cx('media-person', 'media-person-add', dark && 'is-dark')}>
            <UserPlus size={14} aria-hidden="true" />
            {people.length ? 'Edit' : 'Tag people'}
          </span>
        </button>
      ) : null}
    </div>
  );
}

function ReactionChip({
  r,
  disabled,
  onToggle,
  emoji,
}: {
  r: Reaction;
  disabled: boolean;
  onToggle: () => void;
  emoji: ReadonlyMap<string, string>;
}) {
  const name = emojiName(r.emoji);
  const cap = name.charAt(0).toUpperCase() + name.slice(1);
  const label = r.mine
    ? `${cap}, ${r.count} including you. Tap to remove yours`
    : `${cap}, ${plural(r.count, 'reaction')}. Tap to add yours`;
  const custom = /^:([a-z0-9_]+):$/.exec(r.emoji)?.[1];
  const url = custom ? emoji.get(custom) : undefined;
  return (
    <button
      type="button"
      className="media-hit"
      aria-pressed={r.mine}
      aria-label={label}
      title={r.names.join(', ')}
      disabled={disabled}
      onClick={onToggle}
    >
      <span className={cx('media-reaction', r.mine && 'is-mine')}>
        {url ? (
          <img className="custom-emoji" src={url} alt="" />
        ) : (
          <span aria-hidden="true">{r.emoji}</span>
        )}
        <span>{r.count}</span>
      </span>
    </button>
  );
}

function Reactions({
  item,
  controls,
  children,
  leading,
}: {
  item: MediaItem;
  controls: ItemControls;
  children?: ReactNode;
  leading?: ReactNode;
}) {
  const emoji = useEmojiMap();
  return (
    <div className="media-reactions">
      {leading}
      {item.reactions.map((r) => (
        <ReactionChip
          key={r.emoji}
          r={r}
          emoji={emoji}
          disabled={!item.can.react || controls.busy === 'react'}
          onToggle={() => controls.actions?.react(r.emoji, !r.mine)}
        />
      ))}
      {item.can.react ? (
        <button
          type="button"
          className="media-hit"
          aria-label="Add a reaction"
          onClick={() => controls.setSheet('react')}
        >
          <span className="media-reaction media-reaction-add">
            <SmilePlus size={18} aria-hidden="true" />
          </span>
        </button>
      ) : null}
      {children}
    </div>
  );
}

/** Open take-down requests (uploader and admins) with Hide · Delete · Keep it; or "requested". */
function Takedowns({ item, controls }: { item: MediaItem; controls: ItemControls }) {
  if (item.takedowns.open.length) {
    return (
      <section className="media-takedowns" aria-label="Take-down requests">
        {item.takedowns.open.map((t) => (
          <div key={t.id} className="media-takedown">
            <p>
              <Flag size={14} aria-hidden="true" /> <strong>{t.requester.nickname}</strong> asked to
              take this down · {shortFmt.format(t.createdAt)}
            </p>
            {t.reason ? <p className="media-takedown-reason">“{t.reason}”</p> : null}
            <div className="media-takedown-actions">
              {!item.hidden ? (
                <button
                  type="button"
                  className="media-small-btn"
                  disabled={!!controls.busy}
                  onClick={() => controls.actions?.hide()}
                >
                  Hide
                </button>
              ) : null}
              <button
                type="button"
                className="media-small-btn is-danger"
                disabled={!!controls.busy || item.inUse.length > 0}
                onClick={() => void controls.actions?.remove()}
              >
                Delete
              </button>
              <button
                type="button"
                className="media-small-btn"
                disabled={!!controls.busy}
                onClick={() => controls.actions?.keep(t.id)}
              >
                Keep it
              </button>
            </div>
          </div>
        ))}
      </section>
    );
  }
  if (item.takedowns.mine) {
    return (
      <p className="mnote" role="status">
        <Flag size={14} aria-hidden="true" /> Take-down requested · {item.uploader.nickname} and the
        admins will decide.
      </p>
    );
  }
  return null;
}

/** Comments, with "Comment deleted · Undo" kept in place for a little while. */
function Comments({
  item,
  dark,
  expanded,
  onExpand,
  form,
}: {
  item: MediaItem;
  dark: boolean;
  /** Phone: all comments and the box once opened; desktop: all comments. */
  expanded: boolean;
  onExpand: (on: boolean) => void;
  form: ReactNode;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const me = useMe();
  const [removed, setRemoved] = useState<ReadonlyMap<string, MediaComment>>(() => new Map());

  // Undo stays for 10 seconds.
  useEffect(() => {
    if (!removed.size) return;
    const t = window.setTimeout(() => setRemoved(new Map()), 10_000);
    return () => window.clearTimeout(t);
  }, [removed]);

  const list = useMemo(() => {
    const all: Array<MediaComment & { gone?: boolean }> = [
      ...item.commentList,
      ...[...removed.values()]
        .filter((c) => !item.commentList.some((x) => x.id === c.id))
        .map((c) => ({ ...c, gone: true })),
    ];
    return all.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }, [item.commentList, removed]);

  const del = async (c: MediaComment) => {
    try {
      itemChanged(client, await mediaApi.deleteComment(c.id));
      setRemoved((m) => new Map(m).set(c.id, c));
    } catch (err) {
      toast(errorMessage(err));
    }
  };
  const undo = async (c: MediaComment) => {
    try {
      itemChanged(client, await mediaApi.restoreComment(c.id));
      setRemoved((m) => {
        const next = new Map(m);
        next.delete(c.id);
        return next;
      });
    } catch (err) {
      toast(errorMessage(err));
    }
  };

  const total = item.commentList.length;
  const shown = expanded ? list : list.slice(-2);
  const hidden = list.length - shown.length;
  const title = total ? plural(total, 'comment') : 'Comments';
  return (
    <section className="media-comments" aria-label={title}>
      <div className="media-comments-head">
        {dark ? (
          <button
            type="button"
            className="media-comments-toggle"
            aria-expanded={expanded}
            onClick={() => onExpand(!expanded)}
          >
            <MessageCircle size={18} aria-hidden="true" />
            {title}
          </button>
        ) : (
          <>
            <h3 className="media-comments-title">{title}</h3>
            {list.length > 2 ? (
              <button
                type="button"
                className="link-button"
                aria-expanded={expanded}
                onClick={() => onExpand(!expanded)}
              >
                {expanded ? 'Show fewer' : `Show ${hidden} earlier`}
              </button>
            ) : null}
          </>
        )}
      </div>
      {shown.length ? (
        <ul className="media-comment-list">
          {shown.map((c) =>
            c.gone ? (
              <li key={c.id} className="media-comment is-gone">
                <span>Comment deleted</span>
                <button type="button" className="link-button" onClick={() => void undo(c)}>
                  Undo
                </button>
              </li>
            ) : (
              <li key={c.id} className="media-comment">
                <p>
                  <span className="media-comment-author">
                    {c.author.id === me.id ? 'You' : c.author.nickname}
                  </span>{' '}
                  <span className="pre-line">{c.body}</span>
                </p>
                {c.canDelete ? (
                  <button
                    type="button"
                    className="media-comment-delete"
                    aria-label={`Delete ${c.author.id === me.id ? 'your' : `${c.author.nickname}’s`} comment`}
                    onClick={() => void del(c)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                ) : null}
              </li>
            ),
          )}
        </ul>
      ) : !dark ? (
        <p className="muted">No comments yet.</p>
      ) : null}
      {form}
    </section>
  );
}

/** The comment box: Enter or Post sends. */
export function CommentForm({ item, autoFocus }: { item: MediaItem; autoFocus?: boolean }) {
  const client = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  if (!item.can.comment) return null;
  const post = async () => {
    const checked = checkMediaComment(draft);
    if (!checked.ok) {
      if (draft.trim()) toast(checked.error);
      return;
    }
    setBusy(true);
    try {
      itemChanged(client, await mediaApi.comment(item.id, checked.value));
      setDraft('');
    } catch (err) {
      toast(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="media-comment-form"
      onSubmit={(e) => {
        e.preventDefault();
        void post();
      }}
    >
      <input
        className="media-comment-input"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder="Add a comment…"
        aria-label="Add a comment"
        autoComplete="off"
        autoFocus={autoFocus}
        enterKeyHint="send"
      />
      <button type="submit" className="media-post" disabled={!draft.trim() || busy}>
        Post
      </button>
    </form>
  );
}

/** Restore from the trash, with the days left (admins can also erase it now). */
function TrashNote({ item, controls }: { item: MediaItem; controls: ItemControls }) {
  const now = useNow();
  const [confirm, setConfirm] = useState(false);
  if (!item.deletedAt) return null;
  return (
    <>
      <div className="mnote" role="status">
        <Trash2 size={18} aria-hidden="true" />
        <span className="mnote-text">
          In Recently deleted · {trashLeftLabel(item.deletedAt, now)}
        </span>
        {item.can.manage ? (
          <button
            type="button"
            className="media-small-btn"
            disabled={controls.busy === 'restore' || controls.busy === 'erase'}
            onClick={() => void controls.actions?.restore()}
          >
            <ArchiveRestore size={16} aria-hidden="true" />
            Restore
          </button>
        ) : null}
        {item.can.manage && controls.admin ? (
          <button
            type="button"
            className="media-small-btn is-danger"
            disabled={controls.busy === 'restore' || controls.busy === 'erase'}
            onClick={() => setConfirm(true)}
          >
            <Trash2 size={16} aria-hidden="true" />
            Erase now
          </button>
        ) : null}
      </div>
      <Sheet open={confirm} onClose={() => setConfirm(false)} title={`Erase this ${item.type}?`}>
        <div className="stack">
          <p className="callout">
            It’s erased for good now, with its comments and copies, instead of after{' '}
            {MEDIA_TRASH_DAYS} days. This can’t be undone.
          </p>
          <Button
            variant="danger"
            busy={controls.busy === 'erase'}
            onClick={() => {
              setConfirm(false);
              void controls.actions?.erase();
            }}
          >
            Erase for good
          </Button>
        </div>
      </Sheet>
    </>
  );
}

/** The menu entries for the uploader or an admin, organizers, and everyone else. */
export function manageEntries(item: MediaItem, controls: ItemControls) {
  const inUse = inUseNote(item.inUse);
  const own: Array<{
    key: string;
    label: string;
    icon: ReactNode;
    danger?: boolean;
    disabled?: boolean;
    note?: string | null;
    run: () => void;
  }> = [];
  if (item.can.manage && !item.deletedAt) {
    if (item.status === 'ready') {
      own.push({
        key: 'edit',
        label: 'Edit caption',
        icon: <Pencil size={20} aria-hidden="true" />,
        run: () => controls.setSheet('edit'),
      });
      own.push({
        key: 'hide',
        label: item.hidden ? 'Show to the group' : 'Hide from the group',
        icon: item.hidden ? (
          <Eye size={20} aria-hidden="true" />
        ) : (
          <EyeOff size={20} aria-hidden="true" />
        ),
        run: () => controls.actions?.hide(),
      });
    }
    own.push({
      key: 'delete',
      label: controls.admin ? 'Delete · 30 days in Trash' : 'Delete',
      icon: <Trash2 size={20} aria-hidden="true" />,
      danger: true,
      disabled: !!inUse,
      note: inUse,
      run: () => void controls.actions?.remove(),
    });
  }
  const others: typeof own = [];
  if (item.can.requestTakedown && !item.takedowns.mine) {
    others.push({
      key: 'takedown',
      label: 'Request take-down',
      icon: <Flag size={20} aria-hidden="true" />,
      run: () => controls.setSheet('takedown'),
    });
  }
  const organizers: typeof own = [];
  if (item.can.setCover && !item.deletedAt && !item.hidden) {
    organizers.push({
      key: 'cover',
      label: 'Set as trip cover',
      icon: <Frame size={20} aria-hidden="true" />,
      disabled: item.inUse.includes('Trip cover'),
      note: item.inUse.includes('Trip cover') ? 'It’s the trip cover now' : null,
      run: () => void controls.actions?.setCover(),
    });
  }
  return { own, others, organizers };
}

// ---- The two layouts ----

/** Phone viewer: on black under the picture. */
export function DarkDetails({ item, controls }: { item: MediaItem; controls: ItemControls }) {
  const [expanded, setExpanded] = useState(false);
  const live = !item.deletedAt && item.status === 'ready';
  return (
    <section className="media-about is-dark" aria-label={`About this ${item.type}`}>
      <Byline item={item} />
      <CaptionBlock item={item} Heading="h1" />
      <StatusNote item={item} controls={controls} />
      <TrashNote item={item} controls={controls} />
      {live ? (
        <>
          <Tagged item={item} controls={controls} dark />
          <Reactions item={item} controls={controls}>
            <button
              type="button"
              className="media-comments-toggle media-push"
              aria-expanded={expanded}
              onClick={() => setExpanded((e) => !e)}
            >
              <MessageCircle size={18} aria-hidden="true" />
              {item.commentList.length ? plural(item.commentList.length, 'comment') : 'Comment'}
            </button>
          </Reactions>
          <Comments
            item={item}
            dark
            expanded={expanded}
            onExpand={setExpanded}
            form={expanded ? <CommentForm item={item} autoFocus /> : null}
          />
          <Takedowns item={item} controls={controls} />
          <div className="mtiles-actions">
            <button
              type="button"
              className="media-action"
              aria-pressed={item.favorited}
              disabled={controls.busy === 'fav'}
              onClick={() => controls.actions?.favorite()}
            >
              <Star
                size={22}
                aria-hidden="true"
                fill={item.favorited ? 'currentColor' : 'none'}
                className={cx(item.favorited && 'is-fav')}
              />
              {item.favorited ? 'Favorited' : 'Favorite'}
            </button>
            {item.original ? (
              <a
                className="media-action"
                href={mediaUrls.original(item.id)}
                download={item.original.name}
              >
                <Download size={22} aria-hidden="true" />
                Download original
              </a>
            ) : null}
            {item.can.share && !item.hidden ? (
              <button
                type="button"
                className="media-action"
                onClick={() => controls.setSheet('share')}
              >
                <Share size={22} aria-hidden="true" />
                Share to chat
              </button>
            ) : null}
          </div>
          <MediaPrizeButtons item={item} variant="dark" />
          <p className="media-foot">
            <span>Your favorites build the Best of album.</span>
            <span>Location removed on upload.</span>
          </p>
        </>
      ) : item.original && item.deletedAt ? (
        <a
          className="media-action-row"
          href={mediaUrls.original(item.id)}
          download={item.original.name}
        >
          <Download size={18} aria-hidden="true" />
          Download original
        </a>
      ) : null}
    </section>
  );
}

/** Desktop: the side panel's body (the comment box goes in its footer, see PanelFooter). */
export function PanelDetails({
  item,
  controls,
  media,
  heading = 'h2',
}: {
  item: MediaItem;
  controls: ItemControls;
  /** The picture at the top (the Media screen's side panel); the viewer shows it beside. */
  media?: ReactNode;
  /** The caption is the page's heading in the viewer (h1), and under Media's in the panel. */
  heading?: 'h1' | 'h2';
}) {
  const [expanded, setExpanded] = useState(false);
  const live = !item.deletedAt && item.status === 'ready';
  const { own, others, organizers } = manageEntries(item, controls);
  const favCount = item.favorites;
  return (
    <div className="media-about is-panel">
      {media}
      <div className="media-about-top">
        <Byline item={item} />
        <CaptionBlock item={item} Heading={heading} />
      </div>
      <StatusNote item={item} controls={controls} />
      <TrashNote item={item} controls={controls} />
      {live ? (
        <>
          <Tagged item={item} controls={controls} dark={false} />
          <Reactions
            item={item}
            controls={controls}
            leading={
              <button
                type="button"
                className="media-hit"
                aria-pressed={item.favorited}
                disabled={controls.busy === 'fav'}
                onClick={() => controls.actions?.favorite()}
              >
                <span className={cx('media-fav-chip', item.favorited && 'is-on')}>
                  <Star
                    size={18}
                    aria-hidden="true"
                    fill={item.favorited ? 'currentColor' : 'none'}
                  />
                  <span>
                    {item.favorited ? 'Favorited' : 'Favorite'}
                    {favCount ? ` · ${favCount}` : ''}
                  </span>
                </span>
              </button>
            }
          />
          <div className="media-panel-actions">
            {item.original ? (
              <a
                className="media-panel-btn"
                href={mediaUrls.original(item.id)}
                download={item.original.name}
              >
                <Download size={18} aria-hidden="true" />
                Download original
              </a>
            ) : null}
            {item.can.share && !item.hidden ? (
              <button
                type="button"
                className="media-panel-btn"
                onClick={() => controls.setSheet('share')}
              >
                <Share size={18} aria-hidden="true" />
                Share to chat
              </button>
            ) : null}
            {organizers.map((e) => (
              <button
                key={e.key}
                type="button"
                className="media-panel-btn is-soft"
                disabled={e.disabled || controls.busy === 'cover'}
                title={e.note ?? undefined}
                onClick={e.run}
              >
                <Frame size={18} aria-hidden="true" />
                {e.disabled ? 'The trip cover' : e.label}
              </button>
            ))}
          </div>
          <MediaPrizeButtons item={item} variant="panel" />
          <Takedowns item={item} controls={controls} />
          {own.length || others.length ? (
            <section className="media-manage" aria-label="Hide, delete or take down">
              {own.length ? (
                <>
                  <h3 className="media-manage-title">
                    {item.uploader.nickname} (uploader) or an admin
                  </h3>
                  <div className="media-manage-row">
                    {own.map((e) => (
                      <button
                        key={e.key}
                        type="button"
                        className={cx('media-small-btn', e.danger && 'is-danger')}
                        disabled={e.disabled || controls.busy === e.key}
                        aria-describedby={e.note ? `inuse-${item.id}` : undefined}
                        onClick={e.run}
                      >
                        {e.icon}
                        {e.key === 'delete'
                          ? 'Delete'
                          : e.key === 'hide'
                            ? item.hidden
                              ? 'Unhide'
                              : 'Hide'
                            : e.label}
                      </button>
                    ))}
                  </div>
                  <p className="media-manage-note">
                    <span>
                      Hide: only {item.uploader.nickname} &amp; admins see it
                      {controls.admin && own.some((e) => e.key === 'delete' && !e.disabled)
                        ? ' · Delete: 30-day Trash'
                        : ''}
                    </span>
                    {own.find((e) => e.note)?.note ? (
                      <span id={`inuse-${item.id}`}>{own.find((e) => e.note)!.note}</span>
                    ) : null}
                  </p>
                </>
              ) : null}
              {others.length ? (
                <>
                  <p className="media-manage-note">
                    Others privately ask {item.uploader.nickname} &amp; admins to take it down
                  </p>
                  <div className="media-manage-row">
                    <button
                      type="button"
                      className="media-small-btn"
                      onClick={() => controls.setSheet('takedown')}
                    >
                      <Flag size={16} aria-hidden="true" />
                      Request take-down
                    </button>
                  </div>
                </>
              ) : null}
            </section>
          ) : null}
          <Comments
            item={item}
            dark={false}
            expanded={expanded}
            onExpand={setExpanded}
            form={null}
          />
        </>
      ) : item.can.manage &&
        item.status !== 'ready' &&
        !item.deletedAt &&
        item.status !== 'failed' ? (
        <div className="media-manage-row">
          <button
            type="button"
            className="media-small-btn is-danger"
            disabled={controls.busy === 'delete' || item.inUse.length > 0}
            onClick={() => void controls.actions?.remove()}
          >
            <Trash2 size={16} aria-hidden="true" />
            Delete
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Desktop: the comment box at the bottom of the panel. */
export function PanelFooter({ item }: { item: MediaItem }) {
  if (item.deletedAt || item.status !== 'ready' || !item.can.comment) return null;
  return (
    <div className="media-panel-foot">
      <CommentForm item={item} />
    </div>
  );
}
