// GIPHY search, straight from the phone to GIPHY (design/briefs/CHAT-BUILD.md: never through
// our server). The key and address come from ChatState.giphy. GIPHY sends sizes as strings;
// parseGiphy turns its answer into what the picker shows and what a message stores. Tested in
// giphy.test.ts.

import { GIPHY_RATING } from '@dg/shared/client';

export const GIPHY_PAGE = 24;

export interface GiphyConfig {
  apiKey: string;
  base: string;
  rating: string;
}

export interface GiphyGif {
  id: string;
  title: string;
  /** What a message stores: the fixed-height GIF and its MP4. */
  url: string;
  mp4: string | null;
  width: number;
  height: number;
  /** What the picker shows (WebP where GIPHY has it). */
  preview: string;
}

export interface GiphyPage {
  gifs: GiphyGif[];
  /** Where the next page starts, or null at the end. */
  nextOffset: number | null;
}

/** GIPHY's search (or trending, for an empty box) address. */
export function giphyUrl(cfg: GiphyConfig, query: string, offset = 0): string {
  const q = query.trim();
  const params = new URLSearchParams({ api_key: cfg.apiKey });
  if (q) params.set('q', q);
  params.set('limit', String(GIPHY_PAGE));
  params.set('offset', String(offset));
  params.set('rating', cfg.rating || GIPHY_RATING);
  if (q) params.set('lang', 'en');
  const base = cfg.base.replace(/\/+$/, '');
  return `${base}/v1/gifs/${q ? 'search' : 'trending'}?${params}`;
}

const int = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number.parseInt(v, 10) : NaN;
  return Number.isFinite(n) ? n : 0;
};

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Only GIPHY's ids pass the server's check (letters and numbers). */
const ID = /^[A-Za-z0-9]{1,64}$/;

const https = (u: string) => /^https?:\/\//.test(u);

/** GIPHY's answer as GIFs to show and send; anything odd in it is skipped. */
export function parseGiphy(body: unknown): GiphyPage {
  const b = (body ?? {}) as {
    data?: unknown;
    pagination?: { total_count?: unknown; count?: unknown; offset?: unknown };
  };
  const list = Array.isArray(b.data) ? b.data : [];
  const gifs: GiphyGif[] = [];
  for (const raw of list) {
    const g = (raw ?? {}) as {
      id?: unknown;
      title?: unknown;
      images?: Record<string, Record<string, unknown> | undefined>;
    };
    const id = str(g.id);
    const fixed = g.images?.fixed_height;
    if (!ID.test(id) || !fixed) continue;
    const url = str(fixed.url);
    const width = int(fixed.width);
    const height = int(fixed.height);
    if (!https(url) || width < 1 || height < 1) continue;
    const mp4 = str(fixed.mp4);
    const webp = str(fixed.webp);
    gifs.push({
      id,
      title: str(g.title).trim().slice(0, 200),
      url,
      mp4: https(mp4) ? mp4 : null,
      width: Math.min(width, 4000),
      height: Math.min(height, 4000),
      preview: https(webp) ? webp : url,
    });
  }
  const p = b.pagination ?? {};
  const offset = int(p.offset);
  const count = int(p.count) || list.length;
  const total = int(p.total_count);
  const next = offset + count;
  return {
    gifs,
    nextOffset: count > 0 && (total ? next < total : count >= GIPHY_PAGE) ? next : null,
  };
}

/** GIPHY's hourly searches ran out (HTTP 429). */
export class GiphyLimit extends Error {
  constructor() {
    super('Search limit reached');
    this.name = 'GiphyLimit';
  }
}

/** One page of GIFs from GIPHY. Throws GiphyLimit on a 429, any other Error otherwise. */
export async function fetchGiphy(
  cfg: GiphyConfig,
  query: string,
  offset: number,
  signal?: AbortSignal,
): Promise<GiphyPage> {
  const res = await fetch(giphyUrl(cfg, query, offset), {
    signal,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  if (res.status === 429) throw new GiphyLimit();
  if (!res.ok) throw new Error('GIPHY isn’t answering right now.');
  return parseGiphy(await res.json());
}

/** What a message stores for a GIPHY GIF (sendMessageSchema's giphy shape). */
export function giphyMessage(g: GiphyGif) {
  return {
    source: 'giphy' as const,
    id: g.id,
    title: g.title,
    url: g.url,
    mp4: g.mp4,
    width: g.width,
    height: g.height,
  };
}
