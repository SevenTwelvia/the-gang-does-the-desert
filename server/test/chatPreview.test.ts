import http from 'node:http';
import type net from 'node:net';
import zlib from 'node:zlib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@dg/shared';
import {
  PREVIEW_PAGE_BYTES,
  guardedGet,
  ipv6Words,
  isHtml,
  isPublicAddress,
  resolvePublic,
  type GuardOptions,
} from '../src/outside/http';
import {
  cleanText,
  decodeEntities,
  decodeHtml,
  parsePreview,
  previewsSettled,
  queuePreview,
} from '../src/chat/previews';
import { connect, gang, messages, ok, say, type Gang } from './chatKit';
import { eraseChatTrash } from '../src/chat/trash';
import { runMaintenance } from '../src/maintenance';
import { DAY, type Client, type TestApp } from './helpers';

// Link previews (requirements §8): which addresses the server may fetch, reading pages, and the
// previews themselves through the fake services (ready, none, the picture, a week's refresh).

describe('which addresses previews may connect to', () => {
  it('refuses private, loopback, link-local and reserved IPv4 addresses', () => {
    for (const ip of [
      '0.0.0.0',
      '0.1.2.3',
      '10.0.0.1',
      '10.255.255.255',
      '100.64.0.1',
      '100.127.255.254',
      '127.0.0.1',
      '127.53.53.53',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.255',
      '192.0.0.8',
      '192.0.2.10',
      '192.168.1.20',
      '198.18.0.1',
      '198.19.255.255',
      '198.51.100.7',
      '203.0.113.9',
      '224.0.0.251',
      '239.255.255.250',
      '240.0.0.1',
      '255.255.255.255',
    ]) {
      expect([ip, isPublicAddress(ip)]).toEqual([ip, false]);
    }
  });

  it('allows public IPv4 addresses, including neighbours of the private ranges', () => {
    for (const ip of [
      '1.1.1.1',
      '8.8.8.8',
      '9.255.255.255',
      '11.0.0.0',
      '100.63.255.255',
      '100.128.0.0',
      '172.15.255.255',
      '172.32.0.0',
      '192.0.1.1',
      '192.167.255.255',
      '192.169.0.0',
      '198.17.255.255',
      '198.20.0.0',
      '223.255.255.255',
      '140.90.101.62',
    ]) {
      expect([ip, isPublicAddress(ip)]).toEqual([ip, true]);
    }
  });

  it('refuses IPv6 loopback, unspecified, unique-local, link-local, multicast and documentation', () => {
    for (const ip of [
      '::',
      '::1',
      '0:0:0:0:0:0:0:1',
      'fc00::1',
      'fd12:3456:789a::1',
      'fe80::1',
      'fe80::1%eth0',
      'febf::1',
      'fec0::1',
      'ff02::1',
      'ff05::fb',
      '2001:db8::1',
      '2001:0db8:85a3::8a2e:370:7334',
      '2001::1',
      '100::1',
      '[::1]',
    ]) {
      expect([ip, isPublicAddress(ip)]).toEqual([ip, false]);
    }
  });

  it('checks IPv4 inside IPv6 (mapped, NAT64, 6to4) as IPv4', () => {
    expect(isPublicAddress('::ffff:127.0.0.1')).toBe(false);
    expect(isPublicAddress('::ffff:7f00:1')).toBe(false);
    expect(isPublicAddress('::ffff:192.168.0.1')).toBe(false);
    expect(isPublicAddress('::ffff:10.1.2.3')).toBe(false);
    expect(isPublicAddress('::ffff:8.8.8.8')).toBe(true);
    expect(isPublicAddress('64:ff9b::10.0.0.1')).toBe(false);
    expect(isPublicAddress('64:ff9b::a9fe:a9fe')).toBe(false);
    expect(isPublicAddress('64:ff9b::8.8.8.8')).toBe(true);
    expect(isPublicAddress('64:ff9b:1::1')).toBe(false);
    expect(isPublicAddress('2002:c0a8:0101::1')).toBe(false);
    expect(isPublicAddress('2002:0808:0808::1')).toBe(true);
    expect(isPublicAddress('::127.0.0.1')).toBe(false);
  });

  it('allows public IPv6 addresses and refuses what isn’t an address', () => {
    expect(isPublicAddress('2606:4700:4700::1111')).toBe(true);
    expect(isPublicAddress('2a00:1450:4001:82a::200e')).toBe(true);
    expect(isPublicAddress('2001:4860:4860::8888')).toBe(true);
    for (const junk of ['', 'localhost', '1.2.3', '1.2.3.256', '::g', '01.02.03.04.05']) {
      expect([junk, isPublicAddress(junk)]).toEqual([junk, false]);
    }
  });

  it('reads IPv6 addresses word by word', () => {
    expect(ipv6Words('::1')).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(ipv6Words('fe80::1:2')).toEqual([0xfe80, 0, 0, 0, 0, 0, 1, 2]);
    expect(ipv6Words('::ffff:1.2.3.4')).toEqual([0, 0, 0, 0, 0, 0xffff, 0x0102, 0x0304]);
    expect(ipv6Words('1:2:3:4:5:6:7:8')).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(ipv6Words('1.2.3.4')).toBeNull();
  });

  const dns =
    (answers: Record<string, string[]>) =>
    async (host: string): Promise<Array<{ address: string; family: number }>> => {
      const list = answers[host];
      if (!list) throw new Error('ENOTFOUND');
      return list.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    };

  it('refuses a host whose DNS answers mix public and private addresses', async () => {
    const resolve = dns({
      'good.example': ['93.184.216.34', '2606:2800:220:1::248'],
      'sneaky.example': ['93.184.216.34', '10.0.0.5'],
      'sneaky6.example': ['2606:2800:220:1::248', 'fd00::5'],
      'mapped.example': ['::ffff:192.168.1.1'],
      'empty.example': [],
      'metadata.example': ['169.254.169.254'],
    });
    expect(await resolvePublic('good.example', { resolve })).toEqual({
      address: '93.184.216.34',
      family: 4,
    });
    for (const host of [
      'sneaky.example',
      'sneaky6.example',
      'mapped.example',
      'empty.example',
      'metadata.example',
      'missing.example',
    ]) {
      await expect(resolvePublic(host, { resolve })).rejects.toThrow();
    }
    // Literal addresses are checked without a lookup.
    await expect(resolvePublic('127.0.0.1', { resolve })).rejects.toThrow(/public/);
    await expect(resolvePublic('[::1]', { resolve })).rejects.toThrow(/public/);
    expect((await resolvePublic('8.8.8.8', { resolve })).address).toBe('8.8.8.8');
  });

  it('refuses other schemes, ports, passwords and local addresses before connecting', async () => {
    const page = { maxBytes: 1000, truncate: true, accept: isHtml } satisfies GuardOptions;
    await expect(guardedGet('ftp://example.com/x', page)).rejects.toThrow(/ftp/);
    await expect(guardedGet('file:///etc/passwd', page)).rejects.toThrow(/file/);
    await expect(guardedGet('http://example.com:8080/', page)).rejects.toThrow(/port 8080/);
    await expect(guardedGet('https://a:b@example.com/', page)).rejects.toThrow(/password/);
    await expect(guardedGet('http://127.0.0.1/', page)).rejects.toThrow(/public/);
    await expect(guardedGet('http://[::1]/', page)).rejects.toThrow(/public/);
    await expect(guardedGet('http://169.254.169.254/latest/meta-data/', page)).rejects.toThrow(
      /public/,
    );
    await expect(guardedGet('http://localhost/', page)).rejects.toThrow(/public/);
  });
});

describe('the guarded fetcher', () => {
  let server: http.Server;
  let port: number;
  const seen: string[] = [];
  // Compression bombs: a few KB on the wire, 64 MB of zeros unpacked.
  const zeros = Buffer.alloc(64 * 1024 * 1024);
  const bombs: Record<string, { encoding: string; body: Buffer }> = {
    '/bomb-br': {
      encoding: 'br',
      body: zlib.brotliCompressSync(zeros, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
      }),
    },
    '/bomb-gzip': { encoding: 'gzip', body: zlib.gzipSync(zeros) },
    '/bomb-deflate': { encoding: 'deflate', body: zlib.deflateSync(zeros) },
  };
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      seen.push(`${req.headers.host} ${req.url}`);
      const url = req.url ?? '/';
      const hop = /^\/hop\/(\d+)$/.exec(url);
      if (hop) {
        const n = Number(hop[1]);
        res.writeHead(302, { location: n > 0 ? `/hop/${n - 1}` : '/page' });
        res.end();
      } else if (url === '/page') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<title>Made it</title>');
      } else if (url === '/to-other') {
        res.writeHead(301, { location: `http://127.0.0.2:${port}/page` });
        res.end();
      } else if (url === '/big') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<title>Big</title>${'x'.repeat(PREVIEW_PAGE_BYTES + 5000)}`);
      } else if (url === '/gzip') {
        res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
        res.end(zlib.gzipSync('<title>Squeezed</title>'));
      } else if (bombs[url]) {
        res.writeHead(200, {
          'content-type': 'text/html',
          'content-encoding': bombs[url].encoding,
        });
        res.end(bombs[url].body);
      } else if (url === '/pdf') {
        res.writeHead(200, { 'content-type': 'application/pdf' });
        res.end('%PDF');
      } else if (url === '/slow') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.write('<title>');
        // Never finishes.
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as net.AddressInfo).port;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  // Only 127.0.0.1 counts as "public" here, so the local server can stand in for a site.
  const opts = (more: Partial<GuardOptions> = {}): GuardOptions => ({
    maxBytes: PREVIEW_PAGE_BYTES,
    truncate: true,
    accept: isHtml,
    ports: [port],
    isAllowed: (ip) => ip === '127.0.0.1',
    resolve: async () => [{ address: '127.0.0.1', family: 4 }],
    ...more,
  });

  it('connects to the checked address, keeping the host name', async () => {
    const r = await guardedGet(`http://camp.example:${port}/page`, opts());
    expect(r.body.toString()).toBe('<title>Made it</title>');
    expect(r.contentType).toMatch(/text\/html/);
    expect(seen.at(-1)).toBe(`camp.example:${port} /page`);
  });

  it('follows up to three redirects, and no more', async () => {
    const r = await guardedGet(`http://camp.example:${port}/hop/2`, opts());
    expect(r.url).toBe(`http://camp.example:${port}/page`);
    await expect(guardedGet(`http://camp.example:${port}/hop/3`, opts())).rejects.toThrow(
      /too many redirects/,
    );
  });

  it('checks every redirect again', async () => {
    await expect(guardedGet(`http://127.0.0.1:${port}/to-other`, opts())).rejects.toThrow(
      /127\.0\.0\.2/,
    );
  });

  it('reads only the first 512 KB of a page, and unpacks gzip', async () => {
    const big = await guardedGet(`http://127.0.0.1:${port}/big`, opts());
    expect(big.body.length).toBe(PREVIEW_PAGE_BYTES);
    const gz = await guardedGet(`http://127.0.0.1:${port}/gzip`, opts());
    expect(gz.body.toString()).toBe('<title>Squeezed</title>');
  });

  it('stops unpacking a compression bomb once it has enough, and keeps none of the rest', async () => {
    for (const [path, make] of [
      ['/bomb-br', 'createBrotliDecompress'],
      ['/bomb-gzip', 'createGunzip'],
      ['/bomb-deflate', 'createInflate'],
    ] as const) {
      const real = zlib[make];
      let decoder: (zlib.Gunzip & { destroyed: boolean }) | null = null;
      let unpacked = 0;
      const spy = vi.spyOn(zlib, make).mockImplementation(((o?: zlib.ZlibOptions) => {
        const d = (real as (o?: zlib.ZlibOptions) => zlib.Gunzip)(o);
        d.on('data', (c: Buffer) => (unpacked += c.length));
        decoder = d as typeof decoder;
        return d;
      }) as never);
      try {
        const r = await guardedGet(`http://127.0.0.1:${port}${path}`, opts());
        expect(r.body.length).toBe(PREVIEW_PAGE_BYTES);
        await new Promise((done) => setTimeout(done, 100));
        expect([path, decoder!.destroyed]).toEqual([path, true]);
        // A little past the limit (the chunk that crossed it), nowhere near 64 MB.
        expect(unpacked).toBeLessThan(PREVIEW_PAGE_BYTES + 2 * 1024 * 1024);
      } finally {
        spy.mockRestore();
      }
    }
  });

  it('refuses pictures that are too big, pages that aren’t HTML, errors and slow sites', async () => {
    await expect(
      guardedGet(`http://127.0.0.1:${port}/big`, opts({ maxBytes: 1000, truncate: false })),
    ).rejects.toThrow(/too big/);
    await expect(guardedGet(`http://127.0.0.1:${port}/pdf`, opts())).rejects.toThrow(/kind/);
    await expect(guardedGet(`http://127.0.0.1:${port}/nope`, opts())).rejects.toThrow(/404/);
    await expect(
      guardedGet(`http://127.0.0.1:${port}/slow`, opts({ timeoutMs: 300 })),
    ).rejects.toThrow(/timed out/);
  });
});

describe('reading a page', () => {
  it('reads Open Graph tags, with entities decoded', () => {
    expect(
      parsePreview(`<html><head>
        <meta property="og:title" content="Wind &amp; dust &#8212; Friday">
        <meta property='og:description' content='Gusts to 45&nbsp;mph &#x1F335;'>
        <meta content="Desert Times" property="og:site_name" />
        <meta property=og:image content=/img/a.png>
        <title>Ignored</title></head></html>`),
    ).toEqual({
      title: 'Wind & dust — Friday',
      description: 'Gusts to 45 mph 🌵',
      siteName: 'Desert Times',
      image: '/img/a.png',
    });
  });

  it('falls back to Twitter’s tags, then the title and description', () => {
    expect(
      parsePreview(`<meta name="twitter:title" content="Tweety">
        <meta name="twitter:description" content="From Twitter">
        <meta name="twitter:image" content="https://x.example/t.jpg">`),
    ).toMatchObject({
      title: 'Tweety',
      description: 'From Twitter',
      image: 'https://x.example/t.jpg',
    });
    expect(
      parsePreview(`<TITLE>  Area Forecast
        Discussion </TITLE><META NAME="Description" CONTENT="NWS Las Vegas">`),
    ).toEqual({
      title: 'Area Forecast Discussion',
      description: 'NWS Las Vegas',
      siteName: '',
      image: null,
    });
  });

  it('ignores tags inside scripts and comments, and keeps the first of each', () => {
    const p =
      parsePreview(`<script>document.write('<meta property="og:title" content="Fake">')</script>
      <!-- <meta property="og:title" content="Commented"> -->
      <meta property="og:title" content="Real">
      <meta property="og:title" content="Second">
      <meta property="og:image" content="">
      <meta property="og:image" content="https://x.example/real.png">`);
    expect(p.title).toBe('Real');
    expect(p.image).toBe('https://x.example/real.png');
  });

  it('cuts long titles and descriptions, and drops control characters and markup', () => {
    const p = parsePreview(
      `<meta property="og:title" content="${'a'.repeat(300)}"><meta property="og:description" content="${'b '.repeat(400)}">`,
    );
    expect([...p.title].length).toBe(200);
    expect(p.title.endsWith('…')).toBe(true);
    expect([...p.description].length).toBeLessThanOrEqual(300);
    expect(cleanText('a\u0000b\u202ec <b>bold</b>', 50)).toBe('a b c bold');
    expect(decodeEntities('&lt;b&gt; &#0; &#xD800; &bogus; &AMP;')).toBe('<b>   &bogus; &');
  });

  it('reads hostile pages quickly (nothing goes back over the page)', () => {
    const big = 512 * 1024;
    const fill = (s: string) => s.repeat(Math.ceil(big / s.length)).slice(0, big);
    for (const [name, page] of [
      ['<meta repeated', fill('<meta ')],
      ['<title> repeated', fill('<title>')],
      ['a meta content full of <', `<meta property="og:title" content="${fill('<')}">`],
      ['an open meta content full of <', `<meta content="${fill('<')}`],
      ['a title full of <', `<title>${fill('<')}</title>`],
      ['an open title full of <', `<title>${fill('<')}`],
      ['<script repeated', fill('<script ')],
      ['comments that never close', fill('<!-- <meta ')],
    ] as const) {
      const started = performance.now();
      parsePreview(page);
      expect([name, performance.now() - started < 200]).toEqual([name, true]);
    }
    const started = performance.now();
    cleanText(`<b ${fill('<')}`, 300);
    expect(performance.now() - started).toBeLessThan(200);
  });

  it('reads only the head', () => {
    expect(
      parsePreview(`<head><title>Head</title></head><body>
        <meta property="og:title" content="In the body">`).title,
    ).toBe('Head');
    expect(
      parsePreview(`<title>T</title><body><meta property="og:description" content="Body">`),
    ).toMatchObject({ title: 'T', description: '' });
    // A huge head: only the first 64 KB is read.
    expect(
      parsePreview(`${' '.repeat(70 * 1024)}<meta property="og:title" content="Late">`).title,
    ).toBe('');
  });

  it('decodes pages in their character set', () => {
    const latin = Buffer.from('<title>Caf\xe9</title>', 'latin1');
    expect(decodeHtml(latin, 'text/html; charset=ISO-8859-1')).toBe('<title>Café</title>');
    expect(decodeHtml(latin, 'text/html')).not.toContain('é');
    const meta = Buffer.concat([
      Buffer.from('<meta charset="windows-1252"><title>'),
      Buffer.from([0x93, 0x48, 0x69, 0x94]),
    ]);
    expect(decodeHtml(meta, 'text/html')).toContain('“Hi”');
  });
});

describe('link previews in the chat', () => {
  let g: Gang;
  let t: TestApp;
  let mari: Client;
  let theo: Client;
  beforeEach(async () => {
    g = await gang();
    ({ t, mari, theo } = g);
  });
  afterEach(async () => {
    await t.close();
  });

  const find = async (c: Client, id: string): Promise<ChatMessage> =>
    (await messages(c)).messages.find((m) => m.id === id)!;
  const previewCalls = () => t.fake.calls.filter((c) => c.startsWith('preview '));
  const row = (url: string) =>
    t.db.prepare('SELECT * FROM link_previews WHERE url = ?').get(url) as {
      status: string;
      image_file_id: string | null;
      fetched_at: number;
    };

  it('fetches the first link’s preview after sending, with its picture', async () => {
    const theoApp = await connect(t, theo);
    const sent = await say(mari, 'Wind tonight https://example.com/x and https://example.com/y');
    expect(sent.preview).toBeNull();
    await previewsSettled(t.s);
    expect(previewCalls()).toEqual([
      `preview /${encodeURIComponent('https://example.com/x')}`,
      `preview /${encodeURIComponent('https://example.com/preview-media/cactus.png')}`,
    ]);
    const m = await find(theo, sent.id);
    expect(m.preview).toEqual({
      url: 'https://example.com/x',
      site: 'Desert Times',
      title: 'Wind advisory for the Mojave & Joshua Tree',
      description: 'Gusts to 45 mph Friday afternoon. Secure your tents.',
      image: { url: expect.stringMatching(/^\/api\/files\//), mime: 'image/png' },
    });
    // Open apps hear about it.
    const events = theoApp.events.filter((e) => e.type === 'chat');
    expect(events.length).toBeGreaterThanOrEqual(2);
    theoApp.close();

    // The picture is stored here, encrypted, for people in the group.
    const pic = await t.app.inject({
      method: 'GET',
      url: m.preview!.image!.url,
      headers: theo.headers(),
    });
    expect(pic.statusCode).toBe(200);
    expect(pic.rawPayload.subarray(1, 4).toString()).toBe('PNG');
    const stranger = await t.app.inject({ method: 'GET', url: m.preview!.image!.url });
    expect(stranger.statusCode).toBe(401);
  });

  it('shows no preview for pages with nothing to show, or that can’t be fetched', async () => {
    const plain = await say(mari, 'https://example.com/plain');
    const gone = await say(mari, 'https://example.com/gone');
    await previewsSettled(t.s);
    expect((await find(mari, plain.id)).preview).toBeNull();
    expect((await find(mari, gone.id)).preview).toBeNull();
    expect(row('https://example.com/plain').status).toBe('none');
    expect(row('https://example.com/gone').status).toBe('none');
  });

  it('uses the page’s address for the site when it names none, and skips a bad picture', async () => {
    t.fake.pages.set(
      'https://www.weather.gov/vef/',
      '<title>NWS Las Vegas</title><meta property="og:image" content="https://example.com/missing.jpg">',
    );
    t.fake.pages.set('https://example.com/missing.jpg', {
      status: 200,
      type: 'image/jpeg',
      body: 'not a picture',
    });
    const sent = await say(mari, 'Forecast: https://www.weather.gov/vef/');
    await previewsSettled(t.s);
    expect((await find(mari, sent.id)).preview).toEqual({
      url: 'https://www.weather.gov/vef/',
      site: 'weather.gov',
      title: 'NWS Las Vegas',
      description: '',
      image: null,
    });
  });

  it('fetches each link once, shared by every message with it', async () => {
    const a = await say(mari, 'https://example.com/shared');
    const b = await say(theo, 'Same: https://example.com/shared');
    await previewsSettled(t.s);
    expect(
      previewCalls().filter((c) => c.includes(encodeURIComponent('https://example.com/shared'))),
    ).toHaveLength(1);
    const [ma, mb] = [await find(theo, a.id), await find(theo, b.id)];
    expect(ma.preview!.title).toBe('Wind advisory for the Mojave & Joshua Tree');
    expect(mb.preview).toEqual(ma.preview);
    // Asked for again while it's being fetched: the same fetch.
    const one = queuePreview(t.s, 'https://example.com/shared');
    expect(queuePreview(t.s, 'https://example.com/shared')).toBe(one);
    await previewsSettled(t.s);
  });

  it('drops a preview and its picture once no message shows the link', async () => {
    const url = 'https://example.com/x';
    const a = await say(mari, `Private doc ${url}`);
    const b = await say(theo, `Same ${url}`);
    await previewsSettled(t.s);
    const image = row(url).image_file_id!;
    const fileThere = () => !!t.db.prepare('SELECT 1 FROM files WHERE id = ?').get(image);
    expect(fileThere()).toBe(true);
    // One unsent and erased: the other still shows it.
    await ok(mari.del(`/api/chat/messages/${a.id}`));
    t.clock.advance(31 * DAY);
    eraseChatTrash(t.s);
    expect(row(url)).toBeDefined();
    // The other unsent: kept while it can be restored, gone once erased.
    await ok(theo.del(`/api/chat/messages/${b.id}`));
    runMaintenance(t.s);
    expect(row(url)).toBeDefined();
    t.clock.advance(31 * DAY);
    eraseChatTrash(t.s);
    expect(row(url)).toBeUndefined();
    expect(fileThere()).toBe(false);

    // An edit that takes the link out: maintenance drops it.
    const c = await say(mari, 'https://example.com/plain');
    await previewsSettled(t.s);
    expect(row('https://example.com/plain')).toBeDefined();
    await ok(mari.patch(`/api/chat/messages/${c.id}`, { text: 'Never mind' }));
    runMaintenance(t.s);
    expect(row('https://example.com/plain')).toBeUndefined();
  });

  it('refreshes a preview a week later, and keeps it if the refresh fails', async () => {
    const url = 'https://example.com/news';
    const first = await say(mari, url);
    await previewsSettled(t.s);
    const oldImage = row(url).image_file_id!;
    t.fake.pages.set(url, '<meta property="og:title" content="Updated news">');

    // Within the week: nothing is fetched again.
    t.clock.advance(6 * DAY);
    await say(mari, `Again ${url}`);
    await previewsSettled(t.s);
    expect((await find(mari, first.id)).preview!.title).toBe(
      'Wind advisory for the Mojave & Joshua Tree',
    );

    // After it: the new page, for every message with the link; the old picture is gone.
    t.clock.advance(2 * DAY);
    await say(mari, `Once more ${url}`);
    await previewsSettled(t.s);
    expect((await find(theo, first.id)).preview).toMatchObject({
      title: 'Updated news',
      image: null,
    });
    expect(t.db.prepare('SELECT 1 FROM files WHERE id = ?').get(oldImage)).toBeUndefined();

    // A week later the site is down: the preview stays.
    t.fake.pages.set(url, { status: 503, type: 'text/plain', body: 'down' });
    t.clock.advance(8 * DAY);
    await say(mari, url);
    await previewsSettled(t.s);
    expect((await find(theo, first.id)).preview!.title).toBe('Updated news');
    expect(row(url).status).toBe('ready');
  });
  it('fetches two previews at a time, and ten new links a minute from one person', async () => {
    let open = 0;
    let most = 0;
    const real = t.s.outside.previewFetch.bind(t.s.outside);
    t.s.outside.previewFetch = async (url, what) => {
      open++;
      most = Math.max(most, open);
      await new Promise((done) => setTimeout(done, 5));
      open--;
      return real(url, what);
    };
    for (let i = 0; i < 12; i++) await say(mari, `https://example.com/plain?${i}`);
    await previewsSettled(t.s);
    expect(most).toBe(2);
    const pending = t.db
      .prepare("SELECT count(*) AS n FROM link_previews WHERE status = 'pending'")
      .get() as { n: number };
    // The two past the limit wait for maintenance.
    expect(pending.n).toBe(2);
    expect(previewCalls().filter((c) => c.includes('plain'))).toHaveLength(10);
  });
});
