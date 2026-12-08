// The emoji picker (requirements §8): the quick six, the built-in emoji in groups (searchable by
// name), the group's custom emoji, and the Stickers tab. Used to react to a message and to put
// emoji in the message box; the message box's picker also lets members add custom emoji, and
// admins (or whoever added one) remove them.

import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { QUICK_REACTIONS, type ChatAsset } from '@dg/shared/client';
import { Plus, Search } from 'lucide-react';
import { useChatAssets, useChatState } from '../../api/chat';
import { Sheet } from '../../components/Sheet';
import { Button, Segmented } from '../../components/ui';
import { AddAssetForm, useRemoveAsset } from './assets';
import { EMOJI_GROUPS, QUICK_NAMES, searchEmoji } from './emojiData';
import { useLongPress } from './Message';

function EmojiButton({
  e,
  name,
  onPick,
}: {
  e: string;
  name: string;
  onPick: (e: string) => void;
}) {
  return (
    <button
      type="button"
      className="emoji-cell"
      aria-label={name}
      title={name}
      onClick={() => onPick(e)}
    >
      <span aria-hidden="true">{e}</span>
    </button>
  );
}

function CustomButton({
  a,
  onPick,
  onMore,
}: {
  a: ChatAsset;
  onPick: (e: string) => void;
  /** Press and hold (or right-click) to remove it. */
  onMore?: (() => void) | null;
}) {
  const hold = useLongPress(onMore ?? null);
  return (
    <button
      type="button"
      className="emoji-cell"
      aria-label={a.name.replace(/_/g, ' ')}
      title={`:${a.name}:`}
      onClick={() => onPick(`:${a.name}:`)}
      {...hold}
    >
      <img src={a.url} alt="" />
    </button>
  );
}

/** The message box's own custom emoji tools: add one (members), remove one (admins, adders). */
function CustomEmojiTools({
  custom,
  more,
  onMore,
}: {
  custom: ChatAsset[];
  more: ChatAsset | null;
  onMore: (a: ChatAsset | null) => void;
}) {
  const state = useChatState();
  const remove = useRemoveAsset();
  const [adding, setAdding] = useState<File | null>(null);
  const [managing, setManaging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const member = state.data ? !state.data.isGuest : false;
  const removable = custom.filter((a) => a.canRemove);
  return (
    <div className="emoji-tools">
      {member && !adding ? (
        <div className="cluster">
          <input
            ref={input}
            type="file"
            accept="image/png,image/webp,image/gif,image/jpeg"
            className="visually-hidden"
            tabIndex={-1}
            aria-label="Choose a picture for the custom emoji"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              e.target.value = '';
              if (f) setAdding(f);
            }}
          />
          <Button
            small
            variant="secondary"
            icon={<Plus size={18} aria-hidden="true" />}
            onClick={() => input.current?.click()}
          >
            Add custom emoji
          </Button>
          {removable.length ? (
            <Button
              small
              variant="quiet"
              aria-expanded={managing}
              onClick={() => setManaging((m) => !m)}
            >
              {managing ? 'Done' : 'Remove one'}
            </Button>
          ) : null}
        </div>
      ) : null}
      <AddAssetForm kind="emoji" file={adding} taken={custom} onDone={() => setAdding(null)} />
      {more ? (
        <div className="asset-more" role="group" aria-label={`:${more.name}:`}>
          <span>Remove :{more.name}:? Messages that use it keep showing it.</span>
          <div className="cluster">
            <Button
              small
              variant="danger"
              onClick={() => void remove(more).then(() => onMore(null))}
            >
              Remove
            </Button>
            <Button small variant="quiet" onClick={() => onMore(null)}>
              Keep it
            </Button>
          </div>
        </div>
      ) : managing ? (
        <ul className="emoji-manage">
          {removable.map((a) => (
            <li key={a.id}>
              <img src={a.url} alt="" />
              <span>:{a.name}:</span>
              <Button small variant="quiet" onClick={() => onMore(a)}>
                Remove :{a.name}:
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function EmojiPicker({
  open,
  title,
  onClose,
  onPick,
  stickers,
  custom: withCustom = true,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  /** A unicode emoji, or ":shortcode:" for a custom one. */
  onPick: (emoji: string) => void;
  /** Wave 2's Stickers tab (only for the message box). */
  stickers?: ((done: () => void) => ReactNode) | null;
  /** Offer the group's custom emoji (off where only a real emoji will do: Prizes categories). */
  custom?: boolean;
}) {
  const assets = useChatAssets(withCustom);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'emoji' | 'stickers'>('emoji');
  const [more, setMore] = useState<ChatAsset | null>(null);
  // Adding and removing custom emoji happens in the message box's picker, not when reacting.
  const tools = !!stickers;
  const searchId = useId();
  const custom = withCustom ? (assets.data?.emoji ?? []) : [];
  const q = query.trim().toLowerCase();
  const found = useMemo(() => searchEmoji(q), [q]);
  const foundCustom = q ? custom.filter((a) => a.name.includes(q.replace(/\s+/g, '_'))) : [];

  return (
    <Sheet open={open} onClose={onClose} title={title} closeLabel="Close">
      {stickers ? (
        <Segmented
          label="Emoji or stickers"
          value={tab}
          options={[
            { value: 'emoji', label: 'Emoji' },
            { value: 'stickers', label: 'Stickers' },
          ]}
          onChange={setTab}
        />
      ) : null}
      {tab === 'stickers' && stickers ? (
        stickers(onClose)
      ) : (
        <div className="emoji-picker">
          <div className="emoji-quick" role="group" aria-label="Quick reactions">
            {QUICK_REACTIONS.map((e) => (
              <EmojiButton key={e} e={e} name={QUICK_NAMES[e] ?? e} onPick={onPick} />
            ))}
          </div>
          <div className="search-box">
            <Search size={18} aria-hidden="true" />
            <label className="visually-hidden" htmlFor={searchId}>
              Search emoji
            </label>
            <input
              id={searchId}
              className="search-input"
              type="search"
              placeholder="Search emoji"
              autoComplete="off"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {q ? (
            <section className="emoji-group" aria-label="Results">
              {found.length || foundCustom.length ? (
                <div className="emoji-grid">
                  {foundCustom.map((a) => (
                    <CustomButton key={a.id} a={a} onPick={onPick} />
                  ))}
                  {found.map((x) => (
                    <EmojiButton key={x.e} e={x.e} name={x.name} onPick={onPick} />
                  ))}
                </div>
              ) : (
                <p className="muted">No emoji called “{query.trim()}”.</p>
              )}
            </section>
          ) : (
            <>
              {custom.length || tools ? (
                <section className="emoji-group" aria-labelledby={`${searchId}-ours`}>
                  <h3 className="emoji-group-title" id={`${searchId}-ours`}>
                    Ours
                  </h3>
                  {custom.length ? (
                    <div className="emoji-grid">
                      {custom.map((a) => (
                        <CustomButton
                          key={a.id}
                          a={a}
                          onPick={onPick}
                          onMore={tools && a.canRemove ? () => setMore(a) : null}
                        />
                      ))}
                    </div>
                  ) : null}
                  {tools ? <CustomEmojiTools custom={custom} more={more} onMore={setMore} /> : null}
                </section>
              ) : null}
              {EMOJI_GROUPS.map((g) => (
                <section
                  key={g.name}
                  className="emoji-group"
                  aria-labelledby={`${searchId}-${g.name}`}
                >
                  <h3 className="emoji-group-title" id={`${searchId}-${g.name}`}>
                    {g.name}
                  </h3>
                  <div className="emoji-grid">
                    {g.emoji.map((x) => (
                      <EmojiButton key={x.e} e={x.e} name={x.name} onPick={onPick} />
                    ))}
                  </div>
                </section>
              ))}
            </>
          )}
        </div>
      )}
    </Sheet>
  );
}
