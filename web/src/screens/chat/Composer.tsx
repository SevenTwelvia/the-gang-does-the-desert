// The message box (design/mockups/Chat.dc.html, Desktop-Chat): a text box that grows, @mention
// suggestions, the reply and edit previews, the emoji button, and the slots wave 2 fills (the
// + menu, GIF and mic buttons, the tray above the box). Enter sends on computers and adds a new
// line on phones. Sends go through the outbox, so they show at once and wait for signal.

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  checkMessageText,
  findMentions,
  type ChatMessage,
  type MentionTarget,
  type QuotedMessage,
} from '@dg/shared/client';
import { ArrowUp, Mic, Pencil, Plus, Reply, Smile, X } from 'lucide-react';
import { chatApi, putMessage, sendMessage } from '../../api/chat';
import { errorMessage } from '../../api/client';
import { usePeople } from '../../api/queries';
import { Avatar } from '../../components/art';
import { cx } from '../../components/ui';
import { sendLive } from '../../lib/live';
import { isPhoneOrTablet } from '../../lib/platform';
import { EmojiPicker } from './EmojiPicker';
import type { ChatExtras } from './extras';
import { messageSummary } from './layout';
import { insertMention, mentionOptions, mentionQuery, type MentionOption } from './mentions';
import { useChatUi } from './ui';

/** How a reply quotes the message it answers, before the server fills it in. */
export function quoteOf(m: ChatMessage, meId: string): QuotedMessage {
  const a = m.attachments[0];
  return {
    id: m.id,
    author: m.author,
    kind: m.kind,
    summary: messageSummary(m, meId),
    thumb: a
      ? a.type === 'photo'
        ? (a.file?.url ?? null)
        : (a.poster?.url ?? null)
      : (m.gif?.url ?? null),
    deleted: m.deleted !== null,
  };
}

/** Typing signals go out at most every 3 seconds (requirements: "Sandy is typing…"). */
const TYPING_EVERY_MS = 3000;

export function Composer({
  threadId,
  reply,
  onCancelReply,
  editing,
  onCancelEdit,
  placeholder,
  extras,
  threadNote,
}: {
  threadId: string | null;
  reply: ChatMessage | null;
  onCancelReply: () => void;
  editing: ChatMessage | null;
  onCancelEdit: () => void;
  placeholder: string;
  extras: ChatExtras;
  /** Thread screens: the "Also send to chat" switch's second line. */
  threadNote?: string;
}) {
  const ui = useChatUi();
  const client = useQueryClient();
  const people = usePeople();
  const boxId = useId();
  const [text, setText] = useState(editing?.text ?? '');
  const [caret, setCaret] = useState(0);
  const [picked, setPicked] = useState<MentionTarget[]>(
    () => editing?.mentions.people.map((p) => ({ id: p.id, nickname: p.nickname })) ?? [],
  );
  const [also, setAlso] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const lastTyping = useRef(0);
  const caretTo = useRef<number | null>(null);
  const [caretTick, setCaretTick] = useState(0);

  // The box grows with its text, up to a few lines, then scrolls.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  // After a mention or emoji goes in, the cursor goes just after it.
  useLayoutEffect(() => {
    const el = box.current;
    const at = caretTo.current;
    if (!el || at === null) return;
    caretTo.current = null;
    el.focus();
    el.setSelectionRange(at, at);
    setCaret(at);
  }, [caretTick]);

  // Replying or editing puts the cursor in the box.
  useEffect(() => {
    if (reply || editing) box.current?.focus();
  }, [reply, editing]);

  const query = mentionQuery(text, caret);
  const options: MentionOption[] =
    query && query.start !== dismissed ? mentionOptions(query.q, people.data ?? [], ui.meId) : [];
  const listId = `${boxId}-mentions`;

  if (!ui.canPost) {
    return (
      <div className="composer composer-closed">
        <p className="muted">
          {ui.state?.isGuest && !ui.state.guestWindows.length
            ? 'You’ll see the chat from when you RSVP going.'
            : 'Your chat window has closed. You can still read what you saw while it was open.'}
        </p>
      </div>
    );
  }

  const placeCaret = (at: number) => {
    // Placed as soon as the new text is in the box (before anything else typed lands).
    caretTo.current = at;
    setCaretTick((t) => t + 1);
  };

  const pickMention = (o: MentionOption) => {
    if (!query) return;
    const name = o.kind === 'everyone' ? 'everyone' : o.person.nickname;
    const next = insertMention(text, query, caret, name);
    setText(next.text);
    if (o.kind === 'person') {
      setPicked((p) => [
        ...p.filter((x) => x.id !== o.person.id),
        { id: o.person.id, nickname: o.person.nickname },
      ]);
    }
    setActive(0);
    placeCaret(next.caret);
  };

  const insertEmoji = (e: string) => {
    const el = box.current;
    const at = el ? el.selectionStart : text.length;
    const end = el ? el.selectionEnd : text.length;
    setText(text.slice(0, at) + e + text.slice(end));
    setEmojiOpen(false);
    placeCaret(at + e.length);
  };

  const reset = () => {
    setText('');
    setPicked([]);
    setError(null);
    setCaret(0);
  };

  const send = () => {
    const checked = checkMessageText(text);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    // Photos or videos waiting in the tray go with or without text.
    const withFiles = !editing && extras.sendWith;
    if (!checked.value && !withFiles) return;
    const value = checked.value;
    const mentions = [
      ...new Set(
        findMentions(value, picked)
          .map((x) => x.personId)
          .filter((id): id is string => !!id),
      ),
    ];
    if (editing) {
      setSaving(true);
      chatApi
        .edit(editing.id, value, mentions)
        .then((m) => {
          putMessage(client, m);
          reset();
          onCancelEdit();
        })
        .catch((err) => setError(errorMessage(err)))
        .finally(() => setSaving(false));
      return;
    }
    if (withFiles) {
      withFiles({ text: value, mentions, alsoInChat: threadId ? also : false });
      reset();
      onCancelReply();
      return;
    }
    sendMessage(client, ui.meId, {
      body: {
        text: value,
        mentions,
        ...(reply ? { replyTo: reply.id } : {}),
        ...(threadId ? { threadId, alsoInChat: also } : {}),
      },
      show: {
        kind: 'text',
        text: value,
        replyTo: reply ? quoteOf(reply, ui.meId) : null,
        threadId,
        alsoInChat: threadId ? also : false,
        summary: '',
      },
    });
    reset();
    onCancelReply();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (options.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        setActive((a) => (a + step + options.length) % options.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        pickMention(options[Math.min(active, options.length - 1)]!);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setDismissed(query?.start ?? null);
        return;
      }
    }
    if (e.key === 'Escape' && editing) {
      e.preventDefault();
      reset();
      onCancelEdit();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !isPhoneOrTablet()) {
      e.preventDefault();
      send();
    }
  };

  const empty = !text.trim() && !(extras.sendWith && !editing);
  const showMic = empty && !editing && extras.onVoice;
  const sendLabel = editing ? 'Save the edit' : threadId ? 'Send reply' : 'Send';

  return (
    <div className="composer">
      {extras.tray}
      {editing ? (
        <div className="composer-context">
          <Pencil size={16} aria-hidden="true" />
          <span className="composer-context-text">
            <span className="composer-context-title">Editing your message</span>
            <span className="composer-context-sub">{messageSummary(editing, ui.meId)}</span>
          </span>
          <button
            type="button"
            className="icon-button"
            aria-label="Cancel the edit"
            onClick={() => {
              reset();
              onCancelEdit();
            }}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      ) : reply ? (
        <div className="composer-context">
          <Reply size={16} aria-hidden="true" />
          <span className="composer-context-text">
            <span className="composer-context-title">
              Replying to{' '}
              {reply.author
                ? reply.author.id === ui.meId
                  ? 'yourself'
                  : reply.author.nickname
                : 'an automatic post'}
            </span>
            <span className="composer-context-sub">{messageSummary(reply, ui.meId)}</span>
          </span>
          <button
            type="button"
            className="icon-button"
            aria-label="Cancel the reply"
            onClick={onCancelReply}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {plusOpen && extras.attach.length ? (
        <div className="attach-menu" role="group" aria-label="Attach">
          <div className="attach-grid">
            {extras.attach.map((a) => (
              <button
                key={a.key}
                type="button"
                className="attach-item"
                onClick={() => {
                  setPlusOpen(false);
                  a.onSelect();
                }}
              >
                {a.icon}
                {a.label}
              </button>
            ))}
          </div>
          {extras.addToMedia ? (
            <label className="row attach-switch">
              <span className="row-main">
                <span className="row-title">Also add to Media</span>
                <span className="row-sub">Photos and videos · on during trip dates</span>
              </span>
              <span className="row-end">
                <input
                  type="checkbox"
                  role="switch"
                  className="switch"
                  checked={extras.addToMedia.on}
                  onChange={(e) => extras.addToMedia!.set(e.target.checked)}
                />
              </span>
            </label>
          ) : null}
          {ui.wide && extras.onDropFiles ? (
            <p className="attach-hint">Or drag files onto the conversation</p>
          ) : null}
        </div>
      ) : null}

      {options.length ? (
        <ul className="mention-list" id={listId} role="listbox" aria-label="People to mention">
          {options.map((o, i) => (
            <li
              key={o.kind === 'everyone' ? 'everyone' : o.person.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={cx('mention-option', i === active && 'is-active')}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pickMention(o)}
            >
              {o.kind === 'everyone' ? (
                <>
                  <span className="mention-everyone" aria-hidden="true">
                    @
                  </span>
                  <span className="mention-name">everyone</span>
                  <span className="mention-real">Notifies the whole chat</span>
                </>
              ) : (
                <>
                  <Avatar person={o.person} size={28} online={ui.onlineIds.has(o.person.id)} />
                  <span className="mention-name">{o.person.nickname}</span>
                  <span className="mention-real">
                    {o.person.firstName} {o.person.lastName}
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="composer-row">
        {extras.attach.length ? (
          <button
            type="button"
            className="composer-round"
            aria-expanded={plusOpen}
            aria-label={
              plusOpen ? 'Close attachments' : 'Attach a photo, video, poll or live location'
            }
            onClick={() => setPlusOpen((o) => !o)}
          >
            {plusOpen ? <X size={22} aria-hidden="true" /> : <Plus size={22} aria-hidden="true" />}
          </button>
        ) : null}
        <div className="composer-box">
          <textarea
            ref={box}
            className="composer-input"
            rows={1}
            placeholder={placeholder}
            aria-label={placeholder}
            value={text}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={options.length > 0}
            aria-controls={options.length ? listId : undefined}
            aria-activedescendant={options.length ? `${listId}-${active}` : undefined}
            autoComplete="off"
            onChange={(e) => {
              setText(e.target.value);
              setCaret(e.target.selectionStart);
              setError(null);
              const now = Date.now();
              if (e.target.value && now - lastTyping.current > TYPING_EVERY_MS) {
                lastTyping.current = now;
                sendLive({ type: 'typing', threadId });
              }
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
          />
          <button
            type="button"
            className="composer-icon"
            aria-label={extras.stickers ? 'Emoji and stickers' : 'Emoji'}
            onClick={() => setEmojiOpen(true)}
          >
            <Smile size={22} aria-hidden="true" />
          </button>
        </div>
        {extras.onGif ? (
          <button
            type="button"
            className="composer-round composer-gif"
            aria-label="Send a GIF"
            onClick={extras.onGif}
          >
            GIF
          </button>
        ) : null}
        {showMic ? (
          (extras.micButton ?? (
            <button
              type="button"
              className="composer-round composer-send"
              aria-label="Record a voice note"
              onClick={extras.onVoice!}
            >
              <Mic size={22} aria-hidden="true" />
            </button>
          ))
        ) : (
          <button
            type="button"
            className="composer-round composer-send"
            aria-label={sendLabel}
            disabled={empty || saving}
            onClick={send}
          >
            <ArrowUp size={22} aria-hidden="true" />
          </button>
        )}
      </div>
      {threadId ? (
        <label className="row composer-also">
          <span className="row-main">
            <span className="row-title">Also send to chat</span>
            <span className="row-sub">
              {threadNote ?? 'Your reply also shows in the main chat'}
            </span>
          </span>
          <span className="row-end">
            <input
              type="checkbox"
              role="switch"
              className="switch"
              checked={also}
              onChange={(e) => setAlso(e.target.checked)}
            />
          </span>
        </label>
      ) : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {ui.wide ? (
        <p className="composer-hint">
          Enter to send · Shift+Enter for a new line
          {extras.onDropFiles ? ' · drop files to attach' : ''}
        </p>
      ) : null}
      <EmojiPicker
        open={emojiOpen}
        title="Emoji"
        onClose={() => setEmojiOpen(false)}
        onPick={insertEmoji}
        stickers={extras.stickers}
      />
    </div>
  );
}
