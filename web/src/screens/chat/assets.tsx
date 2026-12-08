// Adding and removing the group's own custom emoji, stickers and house GIFs (requirements §8):
// members add them (the phone resizes emoji to EMOJI_MAX_PX and stickers to STICKER_MAX_PX,
// keeping transparency; GIFs go as they are), and admins or whoever added one remove it.
// Removed ones leave the pickers; old messages keep showing them.

import { useEffect, useId, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ASSET_NAME_MAX,
  EMOJI_MAX_BYTES,
  EMOJI_MAX_PX,
  EMOJI_NAME_PATTERN,
  HOUSE_GIF_IMAGE_MAX_BYTES,
  HOUSE_GIF_MAX_BYTES,
  STICKER_MAX_BYTES,
  STICKER_MAX_PX,
  type ChatAsset,
  type ChatAssets,
} from '@dg/shared/client';
import { chatKeys, useChatAssets } from '../../api/chat';
import { api, errorMessage } from '../../api/client';
import { Button, Field, FormError } from '../../components/ui';
import { imageSize, resizeImage, videoInfo } from '../../lib/images';
import { useToast } from '../../session';

export type AssetKind = ChatAsset['kind'];

export interface PreparedAsset {
  blob: Blob;
  width: number;
  height: number;
  /** A picture of it while it's being named. */
  url: string;
}

const MB = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;
const KB = (n: number) => `${Math.round(n / 1024)} KB`;

/** "Tumbleweed!" → "tumbleweed" for a custom emoji's :shortcode:. */
export function emojiName(input: string): string {
  return input
    .trim()
    .replace(/^:+|:+$/g, '')
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

/** Why a custom emoji name won't do, or null. */
export function emojiNameProblem(
  name: string,
  taken: ReadonlyArray<{ name: string }>,
): string | null {
  if (!EMOJI_NAME_PATTERN.test(name)) {
    return 'Use 2 to 32 lowercase letters, numbers or underscores, like :tumbleweed:.';
  }
  if (taken.some((e) => e.name === name)) return `There’s already a :${name}: emoji.`;
  return null;
}

/** The file's own type, or one from its name (some phones leave it empty). */
function typeOf(file: File): string {
  if (file.type) return file.type;
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase();
  return ext === 'gif'
    ? 'image/gif'
    : ext === 'webp'
      ? 'image/webp'
      : ext === 'png'
        ? 'image/png'
        : ext === 'mp4'
          ? 'video/mp4'
          : ext === 'jpg' || ext === 'jpeg'
            ? 'image/jpeg'
            : '';
}

async function asIs(file: File, type: string, maxBytes: number, what: string) {
  if (file.size > maxBytes)
    throw new Error(
      `${what} can be up to ${maxBytes >= 1024 * 1024 ? MB(maxBytes) : KB(maxBytes)}.`,
    );
  const blob = new Blob([file], { type });
  const size = type === 'video/mp4' ? await videoInfo(file) : await imageSize(file);
  if (!size.width || !size.height) throw new Error('That file couldn’t be read.');
  return { blob, width: size.width, height: size.height, url: URL.createObjectURL(blob) };
}

/** Resizes a picture keeping transparency (WebP stays WebP where the browser can write it). */
async function shrink(file: File, type: string, maxPx: number, maxBytes: number, what: string) {
  const want = type === 'image/webp' ? 'image/webp' : 'image/png';
  let out = await resizeImage(file, maxPx, want, 0.9);
  if (out.blob.size > maxBytes) out = await resizeImage(file, maxPx, 'image/webp', 0.8);
  // A browser that can't write WebP hands back PNG; either is fine if it's small enough.
  if (out.blob.size > maxBytes) {
    throw new Error(`${what} can be up to ${KB(maxBytes)}. Try a simpler picture.`);
  }
  return { ...out, url: URL.createObjectURL(out.blob) };
}

/** Gets a picked file ready to add, or throws an Error saying why it can't be. */
export async function prepareAsset(kind: AssetKind, file: File): Promise<PreparedAsset> {
  const type = typeOf(file);
  if (kind === 'gif') {
    if (!['image/gif', 'image/webp', 'video/mp4'].includes(type)) {
      throw new Error('House GIFs must be GIF, WebP or MP4.');
    }
    return type === 'video/mp4'
      ? asIs(file, type, HOUSE_GIF_MAX_BYTES, 'MP4 House GIFs')
      : asIs(file, type, HOUSE_GIF_IMAGE_MAX_BYTES, 'GIF and WebP House GIFs');
  }
  if (kind === 'sticker') {
    if (type === 'image/gif') return asIs(file, type, STICKER_MAX_BYTES, 'GIF stickers');
    if (type !== 'image/png' && type !== 'image/webp') {
      throw new Error('Stickers must be PNG, WebP or GIF pictures.');
    }
    return shrink(file, type, STICKER_MAX_PX, STICKER_MAX_BYTES, 'Stickers');
  }
  if (!['image/png', 'image/webp', 'image/gif', 'image/jpeg'].includes(type)) {
    throw new Error('Custom emoji must be PNG, WebP, GIF or JPEG pictures.');
  }
  if (type === 'image/gif' && file.size <= EMOJI_MAX_BYTES) {
    // Small GIFs stay animated.
    return asIs(file, type, EMOJI_MAX_BYTES, 'Custom emoji');
  }
  return shrink(file, type, EMOJI_MAX_PX, EMOJI_MAX_BYTES, 'Custom emoji');
}

export function addAsset(kind: AssetKind, name: string, a: PreparedAsset): Promise<ChatAsset> {
  const q = new URLSearchParams({
    kind,
    name,
    width: String(a.width),
    height: String(a.height),
  });
  return api.post<ChatAsset>(`/api/chat/assets?${q}`, a.blob);
}

const NOUN: Record<AssetKind, string> = {
  emoji: 'custom emoji',
  sticker: 'sticker',
  gif: 'House GIF',
};

/** Keeps the pickers in step after an add or a removal. */
function useAssetsChanged() {
  const client = useQueryClient();
  return (change: (a: ChatAssets) => ChatAssets) => {
    client.setQueryData<ChatAssets>(chatKeys.assets, (a) => (a ? change(a) : a));
    void client.invalidateQueries({ queryKey: chatKeys.assets });
  };
}

/**
 * The group's emoji, stickers and House GIFs for a picker: asked for again each time the picker
 * opens, since others may have added or removed some since (no live event says so).
 */
export function useFreshAssets() {
  const client = useQueryClient();
  const assets = useChatAssets();
  useEffect(() => {
    void client.invalidateQueries({ queryKey: chatKeys.assets });
  }, [client]);
  return assets;
}

const LIST: Record<AssetKind, keyof ChatAssets> = {
  emoji: 'emoji',
  sticker: 'stickers',
  gif: 'gifs',
};

/** Removing one (admins, or whoever added it). */
export function useRemoveAsset() {
  const changed = useAssetsChanged();
  const toast = useToast();
  return async (a: ChatAsset): Promise<boolean> => {
    try {
      await api.del(`/api/chat/assets/${encodeURIComponent(a.id)}`);
      changed((all) => ({
        ...all,
        [LIST[a.kind]]: all[LIST[a.kind]].filter((x) => x.id !== a.id),
      }));
      toast(`Removed ${a.kind === 'emoji' ? `:${a.name}:` : a.name || `the ${NOUN[a.kind]}`}`);
      return true;
    } catch (err) {
      toast(errorMessage(err));
      return false;
    }
  };
}

/**
 * The steps of adding one: a file is picked and prepared, then named here, then added. Shows
 * nothing until a file is picked.
 */
/** Each picked file gets its own form (fresh name, picture and problems). */
const fileKeys = new WeakMap<File, number>();
let nextFileKey = 0;
function fileKey(file: File): number {
  let k = fileKeys.get(file);
  if (k === undefined) {
    k = ++nextFileKey;
    fileKeys.set(file, k);
  }
  return k;
}

export function AddAssetForm({
  kind,
  file,
  taken,
  onDone,
}: {
  kind: AssetKind;
  file: File | null;
  /** Custom emoji already there (names must be new). */
  taken?: ReadonlyArray<{ name: string }>;
  onDone: () => void;
}): ReactNode {
  if (!file) return null;
  return (
    <AssetForm
      key={`${kind}-${fileKey(file)}`}
      kind={kind}
      file={file}
      taken={taken}
      onDone={onDone}
    />
  );
}

function AssetForm({
  kind,
  file,
  taken,
  onDone,
}: {
  kind: AssetKind;
  file: File;
  taken?: ReadonlyArray<{ name: string }>;
  onDone: () => void;
}) {
  const changed = useAssetsChanged();
  const toast = useToast();
  const id = useId();
  const [prepared, setPrepared] = useState<PreparedAsset | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [name, setName] = useState(() =>
    kind === 'emoji' ? emojiName(file.name.replace(/\.[a-z0-9]+$/i, '')) : '',
  );
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    let made: PreparedAsset | null = null;
    prepareAsset(kind, file)
      .then((p) => {
        made = p;
        if (live) setPrepared(p);
        else URL.revokeObjectURL(p.url);
      })
      .catch((err: unknown) => {
        if (live) setProblem(err instanceof Error ? err.message : 'That file couldn’t be read.');
      });
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made.url);
    };
  }, [file, kind]);

  const label =
    kind === 'emoji' ? 'Emoji name' : kind === 'sticker' ? 'Name this sticker' : 'Name this GIF';
  const cleaned = kind === 'emoji' ? emojiName(name) : name.trim();

  const submit = async () => {
    if (!prepared) return;
    const issue =
      kind === 'emoji'
        ? emojiNameProblem(cleaned, taken ?? [])
        : [...cleaned].length > ASSET_NAME_MAX
          ? `Keep the name under ${ASSET_NAME_MAX + 1} characters.`
          : null;
    if (issue) {
      setProblem(issue);
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const added = await addAsset(kind, cleaned, prepared);
      changed((all) => ({ ...all, [LIST[kind]]: [...all[LIST[kind]], added] }));
      toast(
        kind === 'emoji'
          ? `Added :${added.name}:`
          : `Added to ${kind === 'gif' ? 'House GIFs' : 'stickers'}`,
      );
      onDone();
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="asset-form"
      aria-label={`Add a ${NOUN[kind]}`}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <span className={kind === 'emoji' ? 'asset-preview is-emoji' : 'asset-preview'}>
        {prepared ? (
          prepared.blob.type === 'video/mp4' ? (
            <video src={prepared.url} muted loop autoPlay playsInline aria-label="Preview" />
          ) : (
            <img src={prepared.url} alt="Preview" />
          )
        ) : problem ? null : (
          <span className="spinner" aria-hidden="true" />
        )}
      </span>
      <Field
        id={`${id}-name`}
        label={label}
        value={name}
        maxLength={kind === 'emoji' ? 34 : ASSET_NAME_MAX}
        autoComplete="off"
        autoCapitalize="none"
        hint={
          kind === 'emoji'
            ? `Use it as :${cleaned || 'name'}: in messages and reactions`
            : 'Optional · helps people find it'
        }
        onChange={(e) => setName(e.target.value)}
      />
      <FormError message={problem} />
      <div className="cluster">
        <Button type="submit" small busy={busy} disabled={!prepared}>
          Add
        </Button>
        <Button small variant="quiet" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
