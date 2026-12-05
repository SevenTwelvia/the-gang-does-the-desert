// The emoji picker (requirements §8): the quick six, the built-in emoji in groups (searchable by
// name), the group's custom emoji, and a Stickers tab once wave 2 adds stickers. Used to react
// to a message and to put emoji in the message box.

import { useId, useMemo, useState, type ReactNode } from 'react';
import { QUICK_REACTIONS, type ChatAsset } from '@dg/shared/client';
import { Search } from 'lucide-react';
import { useChatAssets } from '../../api/chat';
import { Sheet } from '../../components/Sheet';
import { Segmented } from '../../components/ui';
import { EMOJI_GROUPS, QUICK_NAMES, searchEmoji } from './emojiData';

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

function CustomButton({ a, onPick }: { a: ChatAsset; onPick: (e: string) => void }) {
  return (
    <button
      type="button"
      className="emoji-cell"
      aria-label={a.name.replace(/_/g, ' ')}
      title={`:${a.name}:`}
      onClick={() => onPick(`:${a.name}:`)}
    >
      <img src={a.url} alt="" />
    </button>
  );
}

export function EmojiPicker({
  open,
  title,
  onClose,
  onPick,
  stickers,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  /** A unicode emoji, or ":shortcode:" for a custom one. */
  onPick: (emoji: string) => void;
  /** Wave 2's Stickers tab (only for the message box). */
  stickers?: ((done: () => void) => ReactNode) | null;
}) {
  const assets = useChatAssets();
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'emoji' | 'stickers'>('emoji');
  const searchId = useId();
  const custom = assets.data?.emoji ?? [];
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
              {custom.length ? (
                <section className="emoji-group" aria-labelledby={`${searchId}-ours`}>
                  <h3 className="emoji-group-title" id={`${searchId}-ours`}>
                    Ours
                  </h3>
                  <div className="emoji-grid">
                    {custom.map((a) => (
                      <CustomButton key={a.id} a={a} onPick={onPick} />
                    ))}
                  </div>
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
