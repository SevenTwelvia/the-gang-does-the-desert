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
  // Cut first: everything after is linear, but there's no need to read more than can show.
  let raw = s.slice(0, max * 8);
  if (/[\ud800-\udbff]$/.test(raw)) raw = raw.slice(0, -1);
  const flat = decodeEntities(raw)
    // [^<>] keeps this linear even with many '<' and no '>'.
    .replace(/<[^<>]*>/g, ' ')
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

/** Only this much of a page is read: its head is near the top. */
export const PREVIEW_HEAD_MAX = 64 * 1024;
/** A <meta> tag longer than this is skipped. */
const META_TAG_MAX = 2048;
/** At most this much of a <title> is read. */
const TITLE_RAW_MAX = 4096;
/** Tags whose insides aren't the page's head (their text may look like tags). */
const SKIPPED = new Set(['script', 'style', 'noscript', 'template', 'svg']);

/** Lower-cases A–Z only, so every index still lines up with the original. */
const asciiLower = (s: string) => s.replace(/[A-Z]+/g, (c) => c.toLowerCase());

/** The tag name starting at `at` ("meta" in "<meta property=…"), lower case, or ''. */
function tagNameAt(lower: string, at: number): string {
  let end = at;
  while (end < lower.length) {
    const c = lower.charCodeAt(end);
    const letter = c >= 97 && c <= 122;
    const digit = c >= 48 && c <= 57;
    if (!letter && !(digit && end > at)) break;
    end++;
  }
  return lower.slice(at, end);
}

/**
 * Reads a page's preview: Open Graph (og:title, og:description, og:site_name, og:image), then
 * Twitter's tags, then <title> and the meta description. Tolerant of messy HTML: it only looks
 * at <meta> tags and the first <title> in the head (the first 64 KB, up to </head> or <body>),
 * skipping scripts, styles and comments. One pass with indexOf, never a regex that can go back
 * over the page: a hostile page can't keep the server busy.
 */
export function parsePreview(html: string): PagePreview {
  const src = html.slice(0, PREVIEW_HEAD_MAX);
  const lower = asciiLower(src);
  const meta = new Map<string, string>();
  let titleTag: string | null = null;
  for (let i = lower.indexOf('<'); i >= 0; i = lower.indexOf('<', i)) {
    if (lower.startsWith('<!--', i)) {
      const end = lower.indexOf('-->', i + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    if (lower.startsWith('</head', i)) break;
    const name = tagNameAt(lower, i + 1);
    if (name === 'body') break;
    if (name !== 'meta' && name !== 'title' && !SKIPPED.has(name)) {
      i += 1 + name.length;
      continue;
    }
    const close = lower.indexOf('>', i);
    // No '>' anywhere after: there are no more whole tags to read.
    if (close < 0) break;
    if (SKIPPED.has(name)) {
      const end = lower.indexOf(`</${name}`, close);
      if (end < 0) break;
      i = end + 2 + name.length;
      continue;
    }
    if (name === 'title') {
      if (titleTag === null) {
        const end = lower.indexOf('</title', close);
        if (end < 0) break;
        titleTag = src.slice(close + 1, Math.min(end, close + 1 + TITLE_RAW_MAX));
        i = end + 7;
        continue;
      }
    } else if (close - i <= META_TAG_MAX) {
      const a = attributes(src.slice(i, close + 1));
      const key = (a.get('property') ?? a.get('name') ?? a.get('itemprop') ?? '').toLowerCase();
      const content = a.get('content');
      // The first of each wins (pages often repeat og:image with smaller sizes after).
      if (key && content && decodeEntities(content).trim() && !meta.has(key)) {
        meta.set(key, content);
      }
    }
    i = close + 1;
  }
  const first = (...keys: string[]) => keys.map((k) => meta.get(k)).find((v) => !!v) ?? '';
  const image = first(
    'og:image:secure_url',
    'og:image:url',
    'og:image',
    'twitter:image',
    'twitter:image:src',
  );
  return {
    title: cleanText(first('og:title', 'twitter:title') || (titleTag ?? ''), PREVIEW_TITLE_MAX),
    description: cleanText(
      first('og:description', 'twitter:description', 'description'),
      PREVIEW_DESCRIPTION_MAX,
    ),
    siteName: cleanText(first('og:site_name', 'application-name'), SITE_MAX),
    image: image ? decodeEntities(image.slice(0, 4096)).trim() : null,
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

/** Previews fetched at once, server-wide (each one downloads and reads a page). */
export const PREVIEWS_AT_ONCE = 2;
/** Previews waiting for a turn; past this they stay 'pending' and maintenance retries them. */
export const PREVIEW_QUEUE_MAX = 50;

interface Flights {
  /** One per link address, waiting or being fetched. */
  byUrl: Map<string, Promise<void>>;
  active: number;
  waiting: Array<() => void>;
}

const inFlight = new WeakMap<Services, Flights>();

function flights(s: Services): Flights {
  let f = inFlight.get(s);
  if (!f) inFlight.set(s, (f = { byUrl: new Map(), active: 0, waiting: [] }));
  return f;
}

/** Waits for one of the PREVIEWS_AT_ONCE turns. */
function turn(f: Flights): Promise<void> {
  if (f.active < PREVIEWS_AT_ONCE) {
    f.active++;
    return Promise.resolve();
  }
  return new Promise((resolve) => f.waiting.push(resolve));
}

function release(f: Flights): void {
  const next = f.waiting.shift();
  if (next) next();
  else f.active--;
}

/**
 * Queues a link's preview (the chat calls this through `s.chat.onPreviewNeeded` just after a
 * message is saved). It runs in the background, so sending never waits for it; a link already
 * being fetched isn't fetched twice, only PREVIEWS_AT_ONCE run at a time, and when too many are
 * waiting the rest stay 'pending' for maintenance to pick up later.
 */
export function queuePreview(s: Services, url: string): Promise<void> {
  const f = flights(s);
  const existing = f.byUrl.get(url);
  if (existing) return existing;
  if (f.waiting.length >= PREVIEW_QUEUE_MAX) return Promise.resolve();
  const p = turn(f)
    .then(() =>
      fetchPreview(s, url)
        .catch((err: unknown) => {
          s.log.warn({ err: (err as Error).message }, 'Link preview failed');
        })
        .finally(() => release(f)),
    )
    .finally(() => f.byUrl.delete(url));
  f.byUrl.set(url, p);
  return p;
}

/** Waits for every preview being fetched (tests, and a clean shutdown). */
export async function previewsSettled(s: Services): Promise<void> {
  const f = flights(s);
  while (f.byUrl.size) await Promise.all([...f.byUrl.values()]);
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

/**
 * Drops previews no message shows anymore (the last one with the link was erased, or edited to
 * another link), with their pictures: the address someone posted can carry a private share
 * token, and erased means gone (requirements §4 and §8). Messages in the trash keep theirs, as
 * they may be restored. Returns how many went.
 */
export function dropOrphanPreviews(s: Services): number {
  const orphans = s.db
    .prepare(
      `SELECT url, image_file_id FROM link_previews WHERE url NOT IN (
         SELECT json_extract(data, '$.link') FROM messages
         WHERE erased_at IS NULL AND json_extract(data, '$.link') IS NOT NULL)`,
    )
    .all() as { url: string; image_file_id: string | null }[];
  for (const p of orphans) {
    tx(s.db, () => {
      // The row first: it points at the picture's file.
      s.db.prepare('DELETE FROM link_previews WHERE url = ?').run(p.url);
      if (p.image_file_id) s.files.remove(p.image_file_id);
    });
  }
  return orphans.length;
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
