import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { attachmentHeader, dayFolder } from '../src/media/download';
import { findTool } from '../src/media/tools';
import { planZip, safeName, uniqueNames, zipStream, type ZipInput } from '../src/media/zip';
import { newId } from '../src/util/crypto';
import {
  MARISOL,
  THEO,
  addMember,
  makeApp,
  setupOwner,
  type Client,
  type TestApp,
} from './helpers';
import { at, createTrip } from './moneyKit';

// Zips of originals and original downloads (design/briefs/MEDIA-BUILD.md "Viewing and
// downloading"): the layout worked out up front matches the bytes streamed (Content-Length),
// real unzip tools accept the result (plain and ZIP64, including one past 4 GB written as a
// sparse file), names are safe and unique, only what the downloader can see goes in, and
// originals download with their own names and Range.

const PYTHON = findTool('python3');
const UNZIP = findTool('unzip');

/** Python's zipfile checks every CRC, and lists names and each file's SHA-256. */
const PY_CHECK = `
import hashlib, json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    bad = z.testzip()
    out = {"bad": bad, "files": []}
    for i in z.infolist():
        if i.file_size > 64 * 1024 * 1024:
            out["files"].append([i.filename, i.file_size, None])
            continue
        out["files"].append([i.filename, i.file_size, hashlib.sha256(z.read(i)).hexdigest()])
print(json.dumps(out))
`;

let work: string;
beforeAll(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-zip-'));
});
afterAll(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const time = { year: 2027, month: 1, day: 28, hour: 9, minute: 41, second: 7 };

async function collect(stream: Readable): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const c of stream) parts.push(c as Buffer);
  return Buffer.concat(parts);
}

/** Streams these files as a zip, checking the plan's length against what came out. */
async function zipOf(files: Array<{ name: string; bytes: Buffer }>, forceZip64 = false) {
  const inputs: ZipInput[] = files.map((f) => ({ name: f.name, size: f.bytes.length, time }));
  const plan = planZip(inputs, { forceZip64 });
  const bytes = await collect(
    zipStream(plan, (i) =>
      Readable.from([files[i]!.bytes.subarray(0, 1000), files[i]!.bytes.subarray(1000)]),
    ),
  );
  expect(bytes.length).toBe(plan.total);
  return { plan, bytes };
}

function pyCheck(file: string) {
  return JSON.parse(execFileSync(PYTHON!, ['-I', '-c', PY_CHECK, file]).toString()) as {
    bad: string | null;
    files: Array<[string, number, string | null]>;
  };
}

describe('zip layout', () => {
  const files = [
    {
      name: 'Golden Hour/Day 2 - Thu, Jan 28/0941 Marisol - IMG_1.JPG',
      bytes: crypto.randomBytes(5000),
    },
    {
      name: 'Golden Hour/Day 2 - Thu, Jan 28/1005 Théo - Ünïcødé 🌵.mov',
      bytes: crypto.randomBytes(70_000),
    },
    { name: 'Golden Hour/Day 3 - Fri, Jan 29/empty.txt', bytes: Buffer.alloc(0) },
  ];

  for (const forceZip64 of [false, true]) {
    it(`streams exactly the planned bytes, and unzip tools accept it (${forceZip64 ? 'ZIP64' : 'plain'})`, async () => {
      const { plan, bytes } = await zipOf(files, forceZip64);
      expect(plan.zip64End).toBe(forceZip64);
      expect(plan.entries.every((e) => e.zip64 === forceZip64)).toBe(true);
      // Each entry starts where the plan says.
      for (const e of plan.entries) expect(bytes.readUInt32LE(e.offset)).toBe(0x04034b50);
      expect(bytes.readUInt32LE(plan.centralOffset)).toBe(0x02014b50);
      const file = path.join(work, `${crypto.randomUUID()}.zip`);
      fs.writeFileSync(file, bytes);
      if (PYTHON) {
        const r = pyCheck(file);
        expect(r.bad).toBe(null);
        expect(r.files).toEqual(files.map((f) => [f.name, f.bytes.length, sha(f.bytes)]));
      }
      if (UNZIP) {
        const out = execFileSync(UNZIP, ['-t', file]).toString();
        expect(out).toMatch(/No errors detected/);
      }
    });
  }

  it('works out a zip past 4 GB with ZIP64, without writing it', () => {
    const big = 5 * 1024 ** 3;
    const plan = planZip([
      { name: 'a/big.mov', size: big, time },
      { name: 'a/after.jpg', size: 1000, time },
    ]);
    const [first, second] = plan.entries;
    expect(first).toMatchObject({
      zip64: true,
      offset: 0,
      headerLength: 30 + 9 + 20,
      descriptorLength: 24,
    });
    // The second starts past 4 GB, so it needs ZIP64 for its offset too.
    expect(second!.offset).toBe(first!.headerLength + big + 24);
    expect(second).toMatchObject({ zip64: true });
    expect(plan.zip64End).toBe(true);
    // Central entries: 46 + name + extra (2 sizes + offset, 8 bytes each, plus 4).
    expect(plan.centralLength).toBe(46 + 9 + 28 + (46 + 11 + 28));
    expect(plan.endLength).toBe(22 + 56 + 20);
    expect(plan.total).toBe(plan.centralOffset + plan.centralLength + plan.endLength);
    // Small zips stay plain; very many entries need the ZIP64 end records.
    expect(planZip([{ name: 'x', size: 10, time }]).zip64End).toBe(false);
    const many = Array.from({ length: 70_000 }, (_, i) => ({ name: `f${i}`, size: 1, time }));
    expect(planZip(many).zip64End).toBe(true);
  });

  it.skipIf(!PYTHON)(
    'makes a real zip past 4 GB that unzip tools accept (a sparse file)',
    async () => {
      const big = 4 * 1024 ** 3 + 123_457;
      const tail = crypto.randomBytes(3000);
      const plan = planZip([
        { name: 'trip/huge.mov', size: big, time },
        { name: 'trip/after.jpg', size: tail.length, time },
      ]);
      const zero = Buffer.alloc(8 * 1024 * 1024);
      async function* zeros() {
        for (let left = big; left > 0; left -= zero.length) {
          yield left >= zero.length ? zero : zero.subarray(0, left);
        }
      }
      const file = path.join(work, 'huge.zip');
      const fd = fs.openSync(file, 'w');
      let pos = 0;
      try {
        for await (const chunk of zipStream(plan, (i) =>
          i === 0 ? zeros() : Readable.from([tail]),
        )) {
          const c = chunk as Buffer;
          // The zeros are left as holes, so the file takes almost no room.
          if (c.buffer !== zero.buffer) fs.writeSync(fd, c, 0, c.length, pos);
          pos += c.length;
        }
        fs.ftruncateSync(fd, pos);
      } finally {
        fs.closeSync(fd);
      }
      expect(pos).toBe(plan.total);
      const r = pyCheck(file);
      expect(r.bad).toBe(null);
      expect(r.files).toEqual([
        ['trip/huge.mov', big, null],
        ['trip/after.jpg', tail.length, sha(tail)],
      ]);
      fs.rmSync(file);
    },
    180_000,
  );
});

describe('names', () => {
  it('makes names safe on any computer', () => {
    expect(safeName('../../etc/passwd')).toBe('_.._etc_passwd');
    expect(safeName('.hidden')).toBe('hidden');
    expect(safeName('a/b\\c:d*e?f"g<h>i|j')).toBe('a_b_c_d_e_f_g_h_i_j');
    expect(safeName('tab\there\nnew\u0000line')).toBe('tab_here_new_line');
    expect(safeName('  spaced   out  .jpg. ')).toBe('spaced out .jpg');
    expect(safeName('evil\u202egpj.exe')).toBe('evil_gpj.exe');
    expect(safeName('')).toBe('file');
    expect(safeName('CON.txt')).toBe('_CON.txt');
    const long = safeName(`${'x'.repeat(300)}.HEIC`, 120);
    expect([...long].length).toBe(120);
    expect(long.endsWith('.HEIC')).toBe(true);
    expect(safeName('Ünïcødé 🌵.mov')).toBe('Ünïcødé 🌵.mov');
  });

  it('makes names unique, ignoring case', () => {
    expect(
      uniqueNames(['t/d/a.jpg', 't/d/A.JPG', 't/d/a.jpg', 't/e/a.jpg', 't/d/noext', 't/d/noext']),
    ).toEqual([
      't/d/a.jpg',
      't/d/A (2).JPG',
      't/d/a (3).jpg',
      't/e/a.jpg',
      't/d/noext',
      't/d/noext (2)',
    ]);
  });

  it('names day folders like the timeline', () => {
    const trip = { start_date: '2027-01-27', end_date: '2027-01-30' };
    expect(dayFolder('2027-01-27', trip)).toBe('Day 1 - Wed, Jan 27');
    expect(dayFolder('2027-01-26', trip)).toBe('Tue, Jan 26 - before the trip');
    expect(dayFolder('2027-01-31', trip)).toBe('Sun, Jan 31 - after');
  });

  it('writes Content-Disposition with a plain fallback and the UTF-8 name', () => {
    expect(attachmentHeader('IMG_1234.HEIC')).toBe(
      `attachment; filename="IMG_1234.HEIC"; filename*=UTF-8''IMG_1234.HEIC`,
    );
    expect(attachmentHeader('Café "día" 1.jpg')).toBe(
      `attachment; filename="Cafe _dia_ 1.jpg"; filename*=UTF-8''Caf%C3%A9%20_d%C3%ADa_%201.jpg`,
    );
    expect(attachmentHeader('🌵.mov')).toBe(
      `attachment; filename="download.mov"; filename*=UTF-8''%F0%9F%8C%B5.mov`,
    );
  });
});

describe('downloads', () => {
  let t: TestApp;
  let owner: Client;
  let mari: Client;
  let theo: Client;
  let ids: { owner: string; mari: string; theo: string };
  let tripId: string;

  async function start() {
    t = await makeApp();
    t.clock.t = at(2027, 1, 31);
    owner = await setupOwner(t);
    const ownerId = (await owner.me())!.id;
    const m = await addMember(t, owner, MARISOL);
    const th = await addMember(t, owner, THEO);
    mari = m.client;
    theo = th.client;
    ids = { owner: ownerId, mari: m.me.id, theo: th.me.id };
    tripId = (await createTrip(owner, [ownerId])).id;
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    await t?.close();
  });

  /** A ready item with its original (processing has its own tests). */
  function addReady(
    uploader: string,
    bytes: Buffer,
    opts: {
      name?: string;
      takenAt?: number;
      status?: string;
      hidden?: boolean;
      trip?: string;
    } = {},
  ): string {
    const now = t.clock.now();
    const fileId = t.s.files.put(
      { kind: 'upload', mime: 'image/jpeg', bytes, createdBy: uploader },
      now,
    );
    const id = newId();
    t.db
      .prepare(
        `INSERT INTO media_items (id, trip_id, uploader_id, type, source, status, original_file_id,
           original_name, original_mime, original_size, taken_at, taken_source, created_at,
           updated_at, ready_at, hidden_at)
         VALUES (?, ?, ?, 'photo', 'upload', ?, ?, ?, 'image/jpeg', ?, ?, 'camera', ?, ?, ?, ?)`,
      )
      .run(
        id,
        opts.trip ?? tripId,
        uploader,
        opts.status ?? 'ready',
        fileId,
        opts.name ?? 'IMG_0001.JPG',
        bytes.length,
        opts.takenAt ?? at(2027, 1, 28, 9),
        now,
        now,
        now,
        opts.hidden ? now : null,
      );
    t.db
      .prepare(
        "INSERT INTO media_files (file_id, media_id, role, owned) VALUES (?, ?, 'original', 1)",
      )
      .run(fileId, id);
    return id;
  }

  async function get(c: Client, url: string, headers: Record<string, string> = {}) {
    const res = await t.app.inject({ method: 'GET', url, headers: { ...c.headers(), ...headers } });
    return { status: res.statusCode, bytes: res.rawPayload, headers: res.headers };
  }

  function unzipped(bytes: Buffer) {
    const file = path.join(work, `${crypto.randomUUID()}.zip`);
    fs.writeFileSync(file, bytes);
    return pyCheck(file);
  }

  it.skipIf(!PYTHON)(
    'zips what the downloader can see, in day folders, with an exact length',
    async () => {
      await start();
      const a = crypto.randomBytes(3000);
      const b = crypto.randomBytes(4000);
      const c = crypto.randomBytes(5000);
      addReady(ids.mari, a, { name: 'IMG_1.JPG', takenAt: at(2027, 1, 28, 9) + 41 * 60_000 });
      addReady(ids.theo, b, { name: 'IMG_1.JPG', takenAt: at(2027, 1, 28, 9) + 42 * 60_000 });
      addReady(ids.mari, c, { name: '../sneaky/.name.jpg', takenAt: at(2027, 1, 26, 22) });
      const hidden = addReady(ids.mari, crypto.randomBytes(100), { hidden: true });
      const pending = addReady(ids.mari, crypto.randomBytes(100), { status: 'processing' });
      const other = (
        await createTrip(owner, [ids.owner], {
          name: 'Spring Fling',
          startDate: '2027-04-01',
          endDate: '2027-04-03',
        })
      ).id;
      addReady(ids.mari, crypto.randomBytes(100), { trip: other });

      // Non-admins can't download the whole trip (only admins can).
      expect((await get(theo, `/api/media/zip?trip=${tripId}`)).status).toBe(403);
      expect((await get(mari, `/api/media/zip?trip=${tripId}`)).status).toBe(403);

      // Admins get the whole trip (every visible item, including hidden ones, not processing).
      const res = await get(owner, `/api/media/zip?trip=${tripId}`);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/zip');
      expect(res.headers['content-disposition']).toBe(
        `attachment; filename="Golden Hour.zip"; filename*=UTF-8''Golden%20Hour.zip`,
      );
      expect(Number(res.headers['content-length'])).toBe(res.bytes.length);
      const z = unzipped(res.bytes);
      expect(z.bad).toBe(null);
      // Timeline order; camp time; names made safe and unique (includes Marisol's hidden item).
      expect(z.files).toHaveLength(4);
      expect(z.files.slice(0, 3)).toEqual([
        [
          'Golden Hour/Tue, Jan 26 - before the trip/2200 Marisol - _sneaky_.name.jpg',
          5000,
          sha(c),
        ],
        ['Golden Hour/Day 2 - Thu, Jan 28/0900 Marisol - IMG_0001.JPG', 100, expect.any(String)],
        ['Golden Hour/Day 2 - Thu, Jan 28/0941 Marisol - IMG_1.JPG', 3000, sha(a)],
      ]);
      expect(z.files[3]).toEqual([
        'Golden Hour/Day 2 - Thu, Jan 28/0942 Theo - IMG_1.JPG',
        4000,
        sha(b),
      ]);

      // Chosen items: each member can zip items they can see.
      expect((await get(theo, `/api/media/zip?trip=${tripId}&ids=${hidden}`)).status).toBe(404);
      expect((await get(theo, `/api/media/zip?trip=${tripId}&ids=${pending}`)).status).toBe(404);
      const picked = unzipped(
        (await get(mari, `/api/media/zip?trip=${tripId}&ids=${hidden},${pending}`)).bytes,
      );
      expect(picked.files.map((f) => f[1])).toEqual([100, 100]);
      expect(picked.files[1]![0]).toMatch(/0900 Marisol - IMG_0001 \(2\)\.JPG$/);
      // Another trip's items, and a trip the downloader can't open.
      expect((await get(theo, `/api/media/zip?trip=${other}&ids=${hidden}`)).status).toBe(404);
      expect((await get(owner, `/api/media/zip?trip=nope`)).status).toBe(404);
      // Another trip's zip has only its own.
      const empty = await get(owner, `/api/media/zip?trip=${other}`);
      expect(unzipped(empty.bytes).files).toHaveLength(1);
    },
  );

  it('downloads an original with its own name, and with Range', async () => {
    await start();
    const bytes = crypto.randomBytes(200_000);
    const id = addReady(ids.mari, bytes, { name: 'Café día 1.jpg' });
    const whole = await get(theo, `/api/media/items/${id}/original`);
    expect(whole.status).toBe(200);
    expect(whole.bytes.equals(bytes)).toBe(true);
    expect(whole.headers['content-disposition']).toBe(
      `attachment; filename="Cafe dia 1.jpg"; filename*=UTF-8''Caf%C3%A9%20d%C3%ADa%201.jpg`,
    );
    expect(whole.headers['accept-ranges']).toBe('bytes');
    const part = await get(theo, `/api/media/items/${id}/original`, { range: 'bytes=70000-70099' });
    expect(part.status).toBe(206);
    expect(part.headers['content-range']).toBe(`bytes 70000-70099/${bytes.length}`);
    expect(part.bytes.equals(bytes.subarray(70000, 70100))).toBe(true);
    expect(
      (await get(theo, `/api/media/items/${id}/original`, { range: 'bytes=999999-' })).status,
    ).toBe(416);

    // In the trash: only admins still can (Recently deleted is theirs alone).
    t.db.prepare('UPDATE media_items SET deleted_at = ? WHERE id = ?').run(t.clock.now(), id);
    expect((await get(mari, `/api/media/items/${id}/original`)).status).toBe(404);
    expect((await get(owner, `/api/media/items/${id}/original`)).status).toBe(200);
    expect((await get(theo, `/api/media/items/${id}/original`)).status).toBe(404);
    // Signed out: nothing.
    const anon = await t.app.inject({ method: 'GET', url: `/api/media/items/${id}/original` });
    expect(anon.statusCode).toBe(401);
  });

  it('answers HEAD with the headers only, reading no file', async () => {
    await start();
    const bytes = crypto.randomBytes(3 * 1024 * 1024);
    const id = addReady(ids.mari, bytes, { name: 'big.jpg' });
    const opened: Readable[] = [];
    const real = t.s.files.stream.bind(t.s.files);
    vi.spyOn(t.s.files, 'stream').mockImplementation((...args) => {
      const s = real(...args);
      if (s) opened.push(s);
      return s;
    });
    const head = (c: Client, url: string, headers: Record<string, string> = {}) =>
      t.app.inject({ method: 'HEAD', url, headers: { ...c.headers(), ...headers } });
    const zip = await head(owner, `/api/media/zip?trip=${tripId}`);
    expect(zip.statusCode).toBe(200);
    expect(Number(zip.headers['content-length'])).toBeGreaterThan(bytes.length);
    expect(zip.rawPayload.length).toBe(0);
    const original = await head(mari, `/api/media/items/${id}/original`);
    expect(original.statusCode).toBe(200);
    expect(original.headers['content-length']).toBe(String(bytes.length));
    const part = await head(mari, `/api/media/items/${id}/original`, { range: 'bytes=10-19' });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-length']).toBe('10');
    await new Promise((r) => setTimeout(r, 50));
    // Nothing was decrypted, and whatever was opened is closed.
    expect(opened.every((s) => !s.readableDidRead && s.destroyed)).toBe(true);
  });

  it('stops reading files when the downloader goes away', async () => {
    await start();
    addReady(ids.mari, crypto.randomBytes(6 * 1024 * 1024), { name: 'big.jpg' });
    const opened: Readable[] = [];
    const real = t.s.files.stream.bind(t.s.files);
    vi.spyOn(t.s.files, 'stream').mockImplementation((...args) => {
      const s = real(...args);
      if (s) opened.push(s);
      return s;
    });
    await t.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = t.app.server.address() as AddressInfo;
    await new Promise<void>((resolve, reject) => {
      const req = http.get(
        {
          host: '127.0.0.1',
          port,
          path: `/api/media/zip?trip=${tripId}`,
          headers: owner.headers(),
        },
        (res) => {
          expect(res.statusCode).toBe(200);
          res.once('data', () => {
            req.destroy();
            resolve();
          });
        },
      );
      req.on('error', (err) => {
        if ((err as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(err);
      });
    });
    for (let i = 0; i < 100 && !opened.every((s) => s.destroyed); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(opened.length).toBeGreaterThan(0);
    expect(opened.every((s) => s.destroyed)).toBe(true);
    // Still answering.
    expect((await get(owner, `/api/media/zip?trip=${tripId}`)).status).toBe(200);
  });
});
