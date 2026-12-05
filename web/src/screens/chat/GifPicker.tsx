// The GIF picker (design/mockups/Chat-GIF.dc.html): GIPHY search straight from the phone (rated
// up to R, "Powered by GIPHY"), trending while the box is empty, and the House GIFs kept on our
// server. When GIPHY's hourly searches run out (429) it switches to House; with no GIPHY key,
// only House shows.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { ChatAsset, ChatGif } from '@dg/shared/client';
import { Archive, Ellipsis, Plus, Search, TriangleAlert, X } from 'lucide-react';
import { Sheet } from '../../components/Sheet';
import { Button, Segmented, Spinner } from '../../components/ui';
import { useDebounced } from '../../lib/hooks';
import {
  GiphyLimit,
  fetchGiphy,
  giphyMessage,
  type GiphyConfig,
  type GiphyGif,
} from '../../lib/giphy';
import { useLongPress } from './Message';
import { useAspect } from './parts';
import { AddAssetForm, useFreshAssets, useRemoveAsset } from './assets';

export type GifChoice =
  ReturnType<typeof giphyMessage> | { source: 'house'; id: string; asset: ChatAsset };

/** A house GIF as a message shows it. */
export function houseGif(a: ChatAsset): ChatGif {
  return {
    source: 'house',
    id: a.id,
    title: a.name,
    url: a.url,
    mp4: a.mime === 'video/mp4' ? a.url : null,
    width: a.width,
    height: a.height,
  };
}

function GiphyTile({ g, onPick }: { g: GiphyGif; onPick: () => void }) {
  const shape = useAspect<HTMLButtonElement>(g.width, g.height);
  return (
    <button
      ref={shape}
      type="button"
      className="gif-tile"
      aria-label={`Send GIF: ${g.title || 'untitled'}`}
      onClick={onPick}
    >
      <img src={g.preview} alt="" loading="lazy" referrerPolicy="no-referrer" />
    </button>
  );
}

function HouseTile({
  a,
  onPick,
  onMore,
}: {
  a: ChatAsset;
  onPick: () => void;
  onMore: (() => void) | null;
}) {
  const shape = useAspect<HTMLDivElement>(a.width, a.height);
  const hold = useLongPress(onMore);
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    el.muted = true;
    void el.play().catch(() => undefined);
  }, []);
  const name = a.name || 'untitled';
  return (
    <div ref={shape} className="gif-tile-wrap">
      <button
        type="button"
        className="gif-tile"
        aria-label={`Send House GIF: ${name}`}
        onClick={onPick}
        {...hold}
      >
        {a.mime === 'video/mp4' ? (
          <video ref={video} src={a.url} muted loop autoPlay playsInline aria-hidden="true" />
        ) : (
          <img src={a.url} alt="" loading="lazy" />
        )}
      </button>
      {onMore ? (
        <button type="button" className="gif-more" aria-label={`More for ${name}`} onClick={onMore}>
          <Ellipsis size={16} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

function SearchBox({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const id = useId();
  return (
    <div className="search-box gif-search" role="search">
      <Search size={18} aria-hidden="true" />
      <label className="visually-hidden" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="search-input"
        type="search"
        placeholder={label}
        autoComplete="off"
        enterKeyHint="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {value ? (
        <button
          type="button"
          className="icon-button"
          aria-label="Clear search"
          onClick={() => onChange('')}
        >
          <X size={18} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

function GiphyPanel({
  cfg,
  open,
  onPick,
  onLimit,
}: {
  cfg: GiphyConfig;
  open: boolean;
  onPick: (g: GiphyGif) => void;
  onLimit: () => void;
}) {
  const [query, setQuery] = useState('');
  const q = useDebounced(query.trim(), 400);
  const gifs = useInfiniteQuery({
    queryKey: ['giphy', cfg.base, q],
    queryFn: ({ pageParam, signal }) => fetchGiphy(cfg, q, pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextOffset ?? undefined,
    enabled: open,
    retry: false,
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
  });
  useEffect(() => {
    if (gifs.error instanceof GiphyLimit) onLimit();
  }, [gifs.error, onLimit]);
  const list = gifs.data?.pages.flatMap((p) => p.gifs) ?? [];
  // A GIF can come back on the next page too.
  const seen = new Set<string>();
  const unique = list.filter((g) => !seen.has(g.id) && !!seen.add(g.id));
  return (
    <div className="gif-panel" role="group" aria-label="GIPHY">
      <SearchBox label="Search GIPHY" value={query} onChange={setQuery} />
      {gifs.isPending ? (
        <Spinner label="Loading GIFs" />
      ) : gifs.error && !(gifs.error instanceof GiphyLimit) ? (
        <p className="muted gif-empty">GIPHY isn’t answering right now. House GIFs still work.</p>
      ) : unique.length ? (
        <>
          <div
            className="gif-grid"
            aria-label={q ? `GIFs for “${q}”` : 'Trending GIFs'}
            role="group"
          >
            {unique.map((g) => (
              <GiphyTile key={g.id} g={g} onPick={() => onPick(g)} />
            ))}
          </div>
          {gifs.hasNextPage ? (
            <Button
              small
              variant="secondary"
              busy={gifs.isFetchingNextPage}
              onClick={() => void gifs.fetchNextPage()}
            >
              Show more
            </Button>
          ) : null}
        </>
      ) : (
        <p className="muted gif-empty">No GIFs for “{q}”. Try another word.</p>
      )}
      <div className="gif-credit">
        <span className="gif-powered">Powered by GIPHY</span>
        <span>Rated up to R</span>
      </div>
    </div>
  );
}

function HousePanel({
  canAdd,
  limited,
  onPick,
}: {
  canAdd: boolean;
  limited: boolean;
  onPick: (a: ChatAsset) => void;
}) {
  const assets = useFreshAssets();
  const remove = useRemoveAsset();
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState<File | null>(null);
  const [more, setMore] = useState<ChatAsset | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const q = query.trim().toLowerCase();
  const all = assets.data?.gifs ?? [];
  const shown = q ? all.filter((a) => a.name.toLowerCase().includes(q)) : all;
  return (
    <div className="gif-panel" role="group" aria-label="House">
      {limited ? (
        <div className="gif-limit" role="status">
          <TriangleAlert size={16} aria-hidden="true" />
          <span className="gif-limit-text">
            <strong>Search limit reached — showing House GIFs</strong>
            <span>GIPHY’s free hourly searches ran out. Try GIPHY again later.</span>
          </span>
        </div>
      ) : null}
      <SearchBox label="Search House GIFs" value={query} onChange={setQuery} />
      <div className="gif-house-note">
        <div className="gif-house-text">
          <Archive size={20} aria-hidden="true" />
          <span>
            <strong>House GIFs live on our server — they never disappear</strong>
            <span className="muted">Add your own. GIPHY GIFs can’t be saved here.</span>
          </span>
        </div>
        {canAdd && !adding ? (
          <>
            <input
              ref={input}
              type="file"
              accept="image/gif,image/webp,video/mp4"
              className="visually-hidden"
              tabIndex={-1}
              aria-label="Choose a GIF to add to House"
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
              Add to House
            </Button>
          </>
        ) : null}
        <AddAssetForm kind="gif" file={adding} onDone={() => setAdding(null)} />
      </div>
      {more ? (
        <div className="asset-more" role="group" aria-label={`${more.name || 'This GIF'}`}>
          <span>Remove “{more.name || 'this GIF'}” from House GIFs? Old messages keep it.</span>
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
        <Spinner label="Loading House GIFs" />
      ) : shown.length ? (
        <div className="gif-grid" role="group" aria-label="House GIFs">
          {shown.map((a) => (
            <HouseTile
              key={a.id}
              a={a}
              onPick={() => onPick(a)}
              onMore={a.canRemove ? () => setMore(a) : null}
            />
          ))}
        </div>
      ) : (
        <p className="muted gif-empty">
          {q ? `No House GIFs called “${query.trim()}”.` : 'No House GIFs yet.'}
        </p>
      )}
    </div>
  );
}

export function GifPicker({
  open,
  onClose,
  giphy,
  canAdd,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  giphy: GiphyConfig | null;
  /** Members add House GIFs; guests use them. */
  canAdd: boolean;
  onPick: (choice: GifChoice) => void;
}) {
  // The picker is made before the chat's state (with GIPHY's key) has loaded: until someone
  // picks a tab, it opens on GIPHY when there's a key.
  const [picked, setTab] = useState<'giphy' | 'house' | null>(null);
  const tab = picked ?? (giphy ? 'giphy' : 'house');
  const [limited, setLimited] = useState(false);
  const onLimit = useCallback(() => {
    setLimited(true);
    setTab('house');
  }, []);
  const showGiphy = giphy && tab === 'giphy';
  return (
    <Sheet open={open} onClose={onClose} title="Send a GIF" closeLabel="Cancel">
      <div className="gif-picker">
        {giphy ? (
          <Segmented
            label="Where the GIFs come from"
            value={tab}
            options={[
              { value: 'giphy', label: 'GIPHY' },
              { value: 'house', label: 'House' },
            ]}
            onChange={setTab}
          />
        ) : null}
        {open && showGiphy ? (
          <GiphyPanel
            cfg={giphy}
            open={open}
            onPick={(g) => onPick(giphyMessage(g))}
            onLimit={onLimit}
          />
        ) : open ? (
          <HousePanel
            canAdd={canAdd}
            limited={limited}
            onPick={(a) => onPick({ source: 'house', id: a.id, asset: a })}
          />
        ) : null}
      </div>
    </Sheet>
  );
}
