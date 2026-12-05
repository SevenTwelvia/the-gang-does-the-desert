// The emoji picker's Stickers tab (requirements §8): the group's stickers, "Add a sticker" for
// members (the phone resizes it to STICKER_MAX_PX, keeping transparency), and removing one for
// admins or whoever added it (press and hold, or its More button).

import { useRef, useState } from 'react';
import type { ChatAsset } from '@dg/shared/client';
import { Ellipsis, Plus } from 'lucide-react';
import { useChatAssets } from '../../api/chat';
import { Button, Spinner } from '../../components/ui';
import { useLongPress } from './Message';
import { AddAssetForm, useRemoveAsset } from './assets';

function StickerCell({
  a,
  onPick,
  onMore,
}: {
  a: ChatAsset;
  onPick: () => void;
  onMore: (() => void) | null;
}) {
  const hold = useLongPress(onMore);
  const name = a.name || 'sticker';
  return (
    <div className="sticker-cell">
      <button
        type="button"
        className="sticker-pick"
        aria-label={`Send sticker: ${name}`}
        onClick={onPick}
        {...hold}
      >
        <img src={a.url} alt="" loading="lazy" />
      </button>
      {onMore ? (
        <button
          type="button"
          className="gif-more"
          aria-label={`More for the ${name} sticker`}
          onClick={onMore}
        >
          <Ellipsis size={16} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

export function StickerTab({
  canAdd,
  onPick,
}: {
  /** Members add stickers; guests use them. */
  canAdd: boolean;
  onPick: (a: ChatAsset) => void;
}) {
  const assets = useChatAssets();
  const remove = useRemoveAsset();
  const [adding, setAdding] = useState<File | null>(null);
  const [more, setMore] = useState<ChatAsset | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const stickers = assets.data?.stickers ?? [];
  return (
    <div className="sticker-tab">
      {canAdd && !adding ? (
        <>
          <input
            ref={input}
            type="file"
            accept="image/png,image/webp,image/gif"
            className="visually-hidden"
            tabIndex={-1}
            aria-label="Choose a sticker picture"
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
            Add a sticker
          </Button>
        </>
      ) : null}
      <AddAssetForm kind="sticker" file={adding} onDone={() => setAdding(null)} />
      {more ? (
        <div className="asset-more" role="group" aria-label={more.name || 'This sticker'}>
          <span>Remove the “{more.name || 'untitled'}” sticker? Old messages keep it.</span>
          <div className="cluster">
            <Button
              small
              variant="danger"
              onClick={() => void remove(more).then(() => setMore(null))}
            >
              Remove
            </Button>
            <Button small variant="quiet" onClick={() => setMore(null)}>
              Keep it
            </Button>
          </div>
        </div>
      ) : null}
      {assets.isPending ? (
        <Spinner label="Loading stickers" />
      ) : stickers.length ? (
        <div className="sticker-grid" role="group" aria-label="Stickers">
          {stickers.map((a) => (
            <StickerCell
              key={a.id}
              a={a}
              onPick={() => onPick(a)}
              onMore={a.canRemove ? () => setMore(a) : null}
            />
          ))}
        </div>
      ) : (
        <p className="muted">
          No stickers yet.
          {canAdd ? ' Add the first one: a PNG with a see-through background works best.' : ''}
        </p>
      )}
    </div>
  );
}
