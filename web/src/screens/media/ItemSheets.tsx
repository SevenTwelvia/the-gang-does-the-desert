// The viewer's sheets: edit the caption and hashtags, tag people, share to the chat, and ask
// for a take-down. Each answers the item as the server now has it (onDone), or shows the error.

import { useEffect, useId, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  MEDIA_CAPTION_MAX,
  checkCaption,
  checkMessageText,
  checkTakedownReason,
  type MediaItem,
  type PersonLite,
} from '@dg/shared/client';
import { Check } from 'lucide-react';
import { errorMessage } from '../../api/client';
import { itemChanged, mediaApi } from '../../api/media';
import { Avatar } from '../../components/art';
import { Sheet } from '../../components/Sheet';
import { Button, FormError, cx } from '../../components/ui';
import { useMe, useToast } from '../../session';
import {
  addHashtag,
  hashtagProblem,
  hashtagSuggestions,
  hashtagText,
  parseHashtags,
  randomClientId,
} from './timeline';

const kindOf = (item: Pick<MediaItem, 'type'>) => (item.type === 'video' ? 'video' : 'photo');

/** The uploader or an admin: caption and hashtags, with the trip's hashtags as suggestions. */
export function EditSheet({
  item,
  open,
  onClose,
  tripHashtags,
}: {
  item: MediaItem;
  open: boolean;
  onClose: () => void;
  tripHashtags: ReadonlyArray<{ tag: string }>;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const [caption, setCaption] = useState(item.caption);
  const [tags, setTags] = useState(() => hashtagText(item.hashtags));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const captionId = useId();
  const tagsId = useId();

  // Each opening starts from what's saved.
  useEffect(() => {
    if (!open) return;
    setCaption(item.caption);
    setTags(hashtagText(item.hashtags));
    setError(null);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const suggestions = hashtagSuggestions(tags, tripHashtags);
  const captionCheck = checkCaption(caption);
  const tagProblem = hashtagProblem(tags);

  const save = async () => {
    if (!captionCheck.ok) return setError(captionCheck.error);
    if (tagProblem) return setError(tagProblem);
    setBusy(true);
    try {
      const next = await mediaApi.edit(item.id, {
        caption: captionCheck.value,
        hashtags: parseHashtags(tags).tags,
      });
      itemChanged(client, next);
      toast('Saved');
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Edit caption"
      trailing={
        <Button small variant="plain" busy={busy} onClick={() => void save()}>
          Save
        </Button>
      }
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="field">
          <label className="label" htmlFor={captionId}>
            Caption
          </label>
          <textarea
            id={captionId}
            className="input textarea"
            value={caption}
            maxLength={MEDIA_CAPTION_MAX + 50}
            placeholder={`Say something about this ${kindOf(item)}`}
            onChange={(e) => setCaption(e.target.value)}
          />
        </div>
        <div className="field">
          <label className="label" htmlFor={tagsId}>
            Hashtags
          </label>
          <input
            id={tagsId}
            className="input"
            value={tags}
            placeholder="#stars #firstnight"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-describedby={`${tagsId}-hint`}
            onChange={(e) => setTags(e.target.value)}
          />
          <p className="hint" id={`${tagsId}-hint`}>
            Letters, numbers and _, up to 10.
          </p>
          {suggestions.length ? (
            <div className="media-suggest" role="group" aria-label="Hashtags in this trip">
              {suggestions.map((t) => (
                <button
                  key={t}
                  type="button"
                  className="media-chip"
                  aria-label={`Add #${t}`}
                  onClick={() => setTags((s) => addHashtag(s, t))}
                >
                  #{t}
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <FormError message={error} />
        <Button type="submit" busy={busy}>
          Save
        </Button>
      </form>
    </Sheet>
  );
}

/**
 * Tag people: everyone who can see the trip. Anyone who can see the item adds tags; a tagged
 * person removes their own, and the uploader or an admin any.
 */
export function TagSheet({
  item,
  open,
  onClose,
  taggable,
}: {
  item: MediaItem;
  open: boolean;
  onClose: () => void;
  taggable: PersonLite[];
}) {
  const client = useQueryClient();
  const toast = useToast();
  const me = useMe();
  const [busy, setBusy] = useState<string | null>(null);
  // People tagged who aren't in the list (left the trip) still show, so they can be removed.
  const people = [
    ...taggable,
    ...item.taggedPeople.filter((p) => !taggable.some((t) => t.id === p.id)),
  ];
  const toggle = async (p: PersonLite, on: boolean) => {
    setBusy(p.id);
    try {
      itemChanged(client, await mediaApi.tag(item.id, p.id, on));
    } catch (err) {
      toast(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Sheet open={open} onClose={onClose} title="People in it" closeLabel="Done">
      <ul className="list media-tag-list">
        {people.map((p) => {
          const on = item.tagged.includes(p.id);
          const mayRemove = p.id === me.id || item.can.manage;
          const locked = on ? !mayRemove : !item.can.tag;
          return (
            <li key={p.id}>
              <button
                type="button"
                className="row"
                aria-pressed={on}
                disabled={locked || busy === p.id}
                onClick={() => void toggle(p, !on)}
              >
                <Avatar person={p} size={32} />
                <span className="row-main">
                  <span className="row-title">{p.id === me.id ? 'You' : p.nickname}</span>
                  {on && locked ? (
                    <span className="row-sub">
                      Only {item.uploader.nickname}, {p.nickname} or an admin can remove this
                    </span>
                  ) : null}
                </span>
                <span className="row-end">
                  <span className={cx('media-check', on && 'is-on')} aria-hidden="true">
                    {on ? <Check size={16} strokeWidth={3} /> : null}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}

/** Share to chat: posts the item as a card, with an optional message; then "Open chat". */
export function ShareSheet({
  item,
  open,
  onClose,
}: {
  item: MediaItem;
  open: boolean;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  // One id per message being written, so a retry after a network hiccup doesn't post twice.
  const [clientId, setClientId] = useState(randomClientId);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    setText('');
    setError(null);
    setSent(null);
    setClientId(randomClientId());
  }, [open]);

  const send = async () => {
    const checked = checkMessageText(text);
    if (!checked.ok) return setError(checked.error);
    setBusy(true);
    setError(null);
    try {
      const m = await mediaApi.share(item.id, clientId, checked.value);
      setSent(m.id);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="Share to chat" closeLabel={sent ? 'Done' : 'Cancel'}>
      {sent ? (
        <div className="stack" role="status">
          <p className="lede">Shared in the chat.</p>
          <Button onClick={() => void navigate(`/chat?m=${encodeURIComponent(sent)}`)}>
            Open chat
          </Button>
        </div>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <div className="media-share-preview">
            {item.thumb ? <img src={item.thumb} alt="" /> : null}
            <span>
              {item.caption ||
                `${item.type === 'video' ? 'A video' : 'A photo'} by ${item.uploader.nickname}`}
            </span>
          </div>
          <div className="field">
            <label className="label" htmlFor={id}>
              Add a message (optional)
            </label>
            <textarea
              id={id}
              className="input textarea"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          <FormError message={error} />
          <Button type="submit" busy={busy}>
            Share to chat
          </Button>
        </form>
      )}
    </Sheet>
  );
}

/** Ask the uploader and admins, privately, to take it down. */
export function TakedownSheet({
  item,
  open,
  onClose,
}: {
  item: MediaItem;
  open: boolean;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    setReason('');
    setError(null);
  }, [open]);

  const send = async () => {
    const checked = checkTakedownReason(reason);
    if (!checked.ok) return setError(checked.error);
    setBusy(true);
    try {
      itemChanged(client, await mediaApi.requestTakedown(item.id, checked.value));
      toast('Take-down requested');
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="Request take-down">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <p className="callout muted">
          Only {item.uploader.nickname} and the admins see who asked and why. You’ll hear what
          they decide.
        </p>
        <div className="field">
          <label className="label" htmlFor={id}>
            Why? (optional)
          </label>
          <textarea
            id={id}
            className="input textarea"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <FormError message={error} />
        <Button type="submit" busy={busy}>
          Send request
        </Button>
      </form>
    </Sheet>
  );
}
