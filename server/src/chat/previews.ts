import { tx } from '../db';
import { sniffAsset } from '../files/store';
import type { Services } from '../services';
import { linkPreviewChanged } from './repo';

// Link previews (requirements §8): the first link in a message gets its page's title,
// description, site and picture, fetched by the server through Outside (service `preview`,
// public addresses only), never by phones. One row per link address, shared by every message
// with it, refreshed after a week (send.ts decides when one is needed).

export const PREVIEW_TITLE_MAX = 200;
export const PREVIEW_DESCRIPTION_MAX = 300;
const SITE_MAX = 100;

export interface PagePreview {
  title: string;
  description: string;
  siteName: string;
  /** The picture's address as the page gives it (resolve it against the page). */
  image: string | null;
}

// ---- Reading a page ----

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  sbquo: '‚',
  ldquo: '“',
  rdquo: '”',
  bdquo: '„',
  laquo: '«',
  raquo: '»',
  middot: '·',
  bull: '•',
  copy: '©',
  reg: '®',
  trade: '™',
  deg: '°',
  times: '×',
  divide: '÷',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  euro: '€',
  pound: '£',
  cent: '¢',
  yen: '¥',
  sect: '§',
  para: '¶',
  iexcl: '¡',
  iquest: '¿',
  shy: '',
  zwj: '',
  zwnj: '',
  aacute: 'á',
  eacute: 'é',
  iacute: 'í',
  oacute: 'ó',
  uacute: 'ú',
  ntilde: 'ñ',
  Aacute: 'Á',
  Eacute: 'É',
  Iacute: 'Í',
  Oacute: 'Ó',
  Uacute: 'Ú',
  Ntilde: 'Ñ',
  auml: 'ä',
  ouml: 'ö',
  uuml: 'ü',
  Auml: 'Ä',
  Ouml: 'Ö',
  Uuml: 'Ü',
  szlig: 'ß',
  agrave: 'à',
  egrave: 'è',
  ccedil: 'ç',
  ecirc: 'ê',
  ocirc: 'ô',
};

/** Turns &amp;, &#39;, &#x1F335; and friends into the characters they stand for. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,8});?/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n =
        code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return '';
      return String.fromCodePoint(n);
    }
    return NAMED[code] ?? NAMED[code.toLowerCase()] ?? whole;
  });
}

/** One line of plain text: entities decoded, control characters and extra spaces gone, cut short. */
export function cleanText(s: string, max: number): string {
  const flat = decodeEntities(s)
    .replace(/<[^>]*>/g, ' ')
    // Control characters and direction overrides have no place in a preview.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...flat];
  return chars.length > max
    ? `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`
    : flat;
}

const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function attributes(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  const inner = tag.replace(/^<\s*[a-z]+/i, '').replace(/\/?\s*>$/, '');
  for (const m of inner.matchAll(ATTR)) {
    const name = m[1]!.toLowerCase();
    if (!out.has(name)) out.set(name, m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

/**
 * Reads a page's preview: Open Graph (og:title, og:description, og:site_name, og:image), then
 * Twitter's tags, then <title> and the meta description. Tolerant of messy HTML: it only looks
 * at <meta> tags and the first <title>, ignoring scripts, styles and comments.
 */
export function parsePreview(html: string): PagePreview {
  const clean = html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ');
  const meta = new Map<string, string>();
  for (const m of clean.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attributes(m[0]);
    const key = (a.get('property') ?? a.get('name') ?? a.get('itemprop') ?? '').toLowerCase();
    const content = a.get('content');
    if (!key || !content || !decodeEntities(content).trim()) continue;
    // The first of each wins (pages often repeat og:image with smaller sizes after).
    if (!meta.has(key)) meta.set(key, content);
  }
  const first = (...keys: string[]) => keys.map((k) => meta.get(k)).find((v) => !!v) ?? '';
  const titleTag = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(clean)?.[1] ?? '';
  const image = first(
    'og:image:secure_url',
    'og:image:url',
    'og:image',
    'twitter:image',
    'twitter:image:src',
  );
  return {
    title: cleanText(first('og:title', 'twitter:title') || titleTag, PREVIEW_TITLE_MAX),
    description: cleanText(
      first('og:description', 'twitter:description', 'description'),
      PREVIEW_DESCRIPTION_MAX,
    ),
    siteName: cleanText(first('og:site_name', 'application-name'), SITE_MAX),
    image: image ? decodeEntities(image).trim() : null,
  };
}

/** The text of an HTML page in its declared character set (UTF-8 unless it says otherwise). */
export function decodeHtml(body: Buffer, contentType: string): string {
  let charset = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1];
  if (!charset) {
    // A <meta charset> near the top.
    const head = body.subarray(0, 2048).toString('latin1');
    charset = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1];
  }
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}

/** "www.weather.gov" → "weather.gov". */
export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

// ---- Fetching and storing ----

/** Fetches in progress, one per link address, per server. */
const inFlight = new WeakMap<Services, Map<string, Promise<void>>>();

function flights(s: Services): Map<string, Promise<void>> {
  let m = inFlight.get(s);
  if (!m) inFlight.set(s, (m = new Map()));
  return m;
}

/**
 * Queues a link's preview (the chat calls this through `s.chat.onPreviewNeeded` just after a
 * message is saved). It runs in the background, so sending never waits for it; a link already
 * being fetched isn't fetched twice.
 */
export function queuePreview(s: Services, url: string): Promise<void> {
  const running = flights(s);
  const existing = running.get(url);
  if (existing) return existing;
  const p = fetchPreview(s, url)
    .catch((err: unknown) => {
      s.log.warn({ err: (err as Error).message }, 'Link preview failed');
    })
    .finally(() => running.delete(url));
  running.set(url, p);
  return p;
}

/** Waits for every preview being fetched (tests, and a clean shutdown). */
export async function previewsSettled(s: Services): Promise<void> {
  while (flights(s).size) await Promise.all([...flights(s).values()]);
}

/** Wires the chat's preview hook to the fetcher. */
export function registerPreviews(s: Services): void {
  s.chat.onPreviewNeeded = (url) => {
    void queuePreview(s, url);
  };
}

/**
 * Picks up previews left 'pending' (the server stopped while fetching them): from maintenance.
 */
export function retryPendingPreviews(s: Services): number {
  const stuck = s.db
    .prepare("SELECT url FROM link_previews WHERE status = 'pending' AND fetched_at <= ?")
    .all(s.now() - 10 * 60_000) as { url: string }[];
  for (const r of stuck) void queuePreview(s, r.url);
  return stuck.length;
}

interface PreviewRow {
  url: string;
  status: 'pending' | 'ready' | 'none';
  image_file_id: string | null;
}

/**
 * Fetches one link's preview and saves it: 'ready' with the title, description, site and
 * picture (stored encrypted), or 'none' when the page has nothing useful or can't be fetched.
 * A refresh that fails keeps the preview there was. Then the messages showing it update.
 */
export async function fetchPreview(s: Services, url: string): Promise<void> {
  const before = s.db.prepare('SELECT * FROM link_previews WHERE url = ?').get(url) as
    PreviewRow | undefined;
  if (!before) return;
  let found: (PagePreview & { site: string; imageFileId: string | null }) | null = null;
  let failed = false;
  try {
    const page = await s.outside.previewFetch(url, 'page');
    const p = parsePreview(decodeHtml(page.body, page.contentType));
    const site = p.siteName || siteOf(page.url) || siteOf(url);
    if (p.title || p.description) {
      found = { ...p, title: p.title || site, site, imageFileId: null };
      const imageUrl = p.image ? resolveImage(p.image, page.url) : null;
      if (imageUrl) found.imageFileId = await storeImage(s, imageUrl);
    }
  } catch {
    // Outside already logged why; the preview just isn't shown.
    failed = true;
  }
  const now = s.now();
  const oldImage = before.image_file_id;
  const changed = tx(s.db, () => {
    const row = s.db.prepare('SELECT * FROM link_previews WHERE url = ?').get(url) as
      PreviewRow | undefined;
    if (!row) return false;
    if (found) {
      s.db
        .prepare(
          `UPDATE link_previews SET status = 'ready', site = ?, title = ?, description = ?,
             image_file_id = ?, fetched_at = ? WHERE url = ?`,
        )
        .run(found.site, found.title, found.description, found.imageFileId, now, url);
    } else if (failed && row.status === 'ready') {
      // Keep last week's preview rather than lose it to a site that's down for a moment.
      s.db.prepare('UPDATE link_previews SET fetched_at = ? WHERE url = ?').run(now, url);
      return false;
    } else {
      s.db
        .prepare(
          `UPDATE link_previews SET status = 'none', site = '', title = '', description = '',
             image_file_id = NULL, fetched_at = ? WHERE url = ?`,
        )
        .run(now, url);
    }
    // The old picture isn't shown anywhere else (previews own theirs).
    if (oldImage && oldImage !== (found?.imageFileId ?? null)) s.files.remove(oldImage);
    return true;
  });
  if (!changed && found?.imageFileId) s.files.remove(found.imageFileId);
  if (changed) linkPreviewChanged(s, url);
}

function resolveImage(src: string, pageUrl: string): string | null {
  try {
    const u = new URL(src, pageUrl);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Fetches a preview's picture (JPEG, PNG, WebP or GIF by its bytes) and stores it encrypted. */
async function storeImage(s: Services, url: string): Promise<string | null> {
  try {
    const img = await s.outside.previewFetch(url, 'image');
    const mime = sniffAsset(img.body.subarray(0, 16));
    if (!mime || mime === 'video/mp4') return null;
    return s.files.put({ kind: 'chat-preview', mime, bytes: img.body, createdBy: null }, s.now());
  } catch {
    return null;
  }
}
