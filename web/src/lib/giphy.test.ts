import { describe, expect, it } from 'vitest';
import { GIPHY_PAGE, giphyMessage, giphyUrl, parseGiphy } from './giphy';

const cfg = { apiKey: 'KEY', base: 'https://api.giphy.com/', rating: 'r' };

const gif = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  title: ' tumbleweed rolling GIF ',
  images: {
    fixed_height: {
      url: `https://media.giphy.com/media/${id}/200.gif`,
      width: '356',
      height: '200',
      mp4: `https://media.giphy.com/media/${id}/200.mp4`,
      webp: `https://media.giphy.com/media/${id}/200.webp`,
      ...over,
    },
    original: { url: 'https://media.giphy.com/x.gif', width: '480', height: '270' },
  },
});

describe('GIPHY addresses', () => {
  it('searches in English, up to R, 24 at a time', () => {
    const u = new URL(giphyUrl(cfg, ' tumble weed ', 24));
    expect(u.origin + u.pathname).toBe('https://api.giphy.com/v1/gifs/search');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      api_key: 'KEY',
      q: 'tumble weed',
      limit: String(GIPHY_PAGE),
      offset: '24',
      rating: 'r',
      lang: 'en',
    });
  });

  it('shows trending for an empty box', () => {
    const u = new URL(giphyUrl({ ...cfg, base: 'http://127.0.0.1:4100/giphy' }, '  '));
    expect(u.pathname).toBe('/giphy/v1/gifs/trending');
    expect(u.searchParams.has('q')).toBe(false);
    expect(u.searchParams.has('lang')).toBe(false);
    expect(u.searchParams.get('offset')).toBe('0');
  });
});

describe('GIPHY answers', () => {
  it('turns string sizes into numbers and keeps what a message needs', () => {
    const page = parseGiphy({
      data: [gif('abc123')],
      pagination: { total_count: 100, count: 1, offset: 0 },
      meta: { status: 200 },
    });
    expect(page.gifs).toEqual([
      {
        id: 'abc123',
        title: 'tumbleweed rolling GIF',
        url: 'https://media.giphy.com/media/abc123/200.gif',
        mp4: 'https://media.giphy.com/media/abc123/200.mp4',
        width: 356,
        height: 200,
        preview: 'https://media.giphy.com/media/abc123/200.webp',
      },
    ]);
    expect(page.nextOffset).toBe(1);
    expect(giphyMessage(page.gifs[0]!)).toEqual({
      source: 'giphy',
      id: 'abc123',
      title: 'tumbleweed rolling GIF',
      url: 'https://media.giphy.com/media/abc123/200.gif',
      mp4: 'https://media.giphy.com/media/abc123/200.mp4',
      width: 356,
      height: 200,
    });
  });

  it('skips GIFs with odd ids, sizes or addresses', () => {
    const page = parseGiphy({
      data: [
        gif('bad id!'),
        gif('nosize', { width: '0' }),
        gif('noturl', { url: 'javascript:alert(1)' }),
        gif('ok1', { mp4: '', webp: '' }),
        null,
      ],
      pagination: { total_count: 5, count: 5, offset: 0 },
    });
    expect(page.gifs.map((g) => g.id)).toEqual(['ok1']);
    expect(page.gifs[0]!.mp4).toBeNull();
    expect(page.gifs[0]!.preview).toBe(page.gifs[0]!.url);
    expect(page.nextOffset).toBeNull();
  });

  it('knows when there are more pages', () => {
    const full = { data: [], pagination: { total_count: 0, count: GIPHY_PAGE, offset: 48 } };
    expect(parseGiphy(full).nextOffset).toBe(72);
    expect(
      parseGiphy({ data: [], pagination: { total_count: 50, count: 2, offset: 48 } }).nextOffset,
    ).toBeNull();
    expect(parseGiphy(null)).toEqual({ gifs: [], nextOffset: null });
  });
});
