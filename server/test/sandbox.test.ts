import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { MEDIA_PHOTOS_JOB, MEDIA_VIDEOS_JOB } from '../src/media/jobs';
import type { Config } from '../src/config';
import {
  SANDBOX_SLOTS,
  findTool,
  helperFor,
  requireSandbox,
  runTool,
  withTemp,
} from '../src/media/tools';
import { newId } from '../src/util/crypto';
import { MARISOL, addMember, makeApp, setupOwner, type TestApp } from './helpers';
import { at, createTrip } from './moneyKit';

// The media user's helper (sandbox/media-sandbox.c) for real. It needs a build installed
// setuid and setgid to user and group 569, so it only runs when SANDBOX_TEST_BIN names one (the
// CI job builds and installs it; see .github/workflows/checks.yml). Best run as an ordinary
// user, as CI does, so "the app can't be fooled" checks mean something:
//
//   cc -Wall -Wextra -O2 -o /tmp/media-sandbox sandbox/media-sandbox.c
//   sudo groupadd --system --gid 569 media
//   sudo useradd --system --uid 569 --gid 569 --no-create-home --shell /usr/sbin/nologin media
//   sudo install -d -m 755 /opt/sandbox-test
//   sudo install -o 569 -g 569 -m 6755 /tmp/media-sandbox /opt/sandbox-test/media-sandbox
//   SANDBOX_TEST_BIN=/opt/sandbox-test/media-sandbox npx vitest run server/test/sandbox.test.ts
//
// Each heavy job lane runs its tools as a user of its own (SANDBOX_SLOTS): the image has one
// copy of the helper per lane, built with -DMEDIA_UID=569+N and installed as media-sandbox-N.
// Install those next to SANDBOX_TEST_BIN the same way (users 570–572) for the lane tests, and,
// for the "two helpers, one user" test, a dup/ folder holding media-sandbox and media-sandbox-1
// both owned by 569 (see checks.yml).

const HELPER = process.env.SANDBOX_TEST_BIN;
const MEDIA_UID = 569;
/** Every lane's helper is installed next to HELPER. */
const LANE_HELPERS = !!HELPER && [1, 2, 3].every((n) => findTool(`${HELPER}-${n}`) !== null);
const DUP = HELPER ? path.join(path.dirname(HELPER), 'dup', 'media-sandbox') : '';
const HAS_DUP = !!HELPER && !!findTool(DUP) && !!findTool(`${DUP}-1`);
/** Every media user's group (one per lane). */
const MEDIA_GROUPS = [569, 570, 571, 572];
const ROOT = process.getuid?.() === 0;
/** Started in the media users' groups (CI's second run, like an app with group_add). */
const IN_MEDIA_GROUPS = MEDIA_GROUPS.every((g) => process.getgroups?.().includes(g));

let work: string;
let dir: string;

beforeAll(() => {
  if (!HELPER) return;
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-sandbox-'));
  fs.chmodSync(work, 0o711);
});
afterAll(() => {
  if (work) fs.rmSync(work, { recursive: true, force: true });
});

/** A fresh work folder as the app makes them: the media user may write and enter, not list. */
function workDir(): string {
  const d = fs.mkdtempSync(path.join(work, 'w-'));
  fs.chmodSync(d, 0o733);
  return d;
}

function run(args: string[], cwd = dir) {
  const r = spawnSync(HELPER!, args, { cwd, env: { PATH: '/usr/bin:/bin', SECRET: 'nope' } });
  return { code: r.status, signal: r.signal, out: r.stdout.toString(), err: r.stderr.toString() };
}

const tool = (name: string) => findTool(name)!;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};
/** Processes whose parent is `pid` (from /proc/<n>/stat, readable for any process). */
const childrenOf = (pid: number): number[] =>
  fs.readdirSync('/proc').flatMap((n) => {
    if (!/^\d+$/.test(n)) return [];
    try {
      const stat = fs.readFileSync(`/proc/${n}/stat`, 'utf8');
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      return ppid === pid ? [Number(n)] : [];
    } catch {
      return [];
    }
  });

describe.skipIf(!HELPER)('the media user’s helper', () => {
  beforeAll(() => {
    dir = workDir();
  });

  it('runs tools as the media user, with only PATH and no way back up', () => {
    expect(run([tool('id'), '-u']).out.trim()).toBe(String(MEDIA_UID));
    expect(run([tool('id'), '-ru']).out.trim()).toBe(String(MEDIA_UID));
    expect(run([tool('id'), '-g']).out.trim()).toBe(String(MEDIA_UID));
    expect(
      run([tool('env')])
        .out.trim()
        .split('\n'),
    ).toEqual(['PATH=/usr/local/bin:/usr/bin:/bin', 'VIPS_BLOCK_UNTRUSTED=1', 'TMPDIR=.']);
    // A fork bomb runs out of room.
    expect(run([tool('cat'), '/proc/self/limits']).out).toMatch(/^Max processes\s+512\s+512\s/m);
    const status = run([tool('cat'), '/proc/self/status']).out;
    expect(status).toMatch(/^NoNewPrivs:\s+1$/m);
    expect(status).toMatch(
      new RegExp(`^Uid:\\s+${MEDIA_UID}\\s+${MEDIA_UID}\\s+${MEDIA_UID}\\s+${MEDIA_UID}$`, 'm'),
    );
  });

  it('says who tools run as, and proves it can write in its folder (--check)', () => {
    const d = workDir();
    const r = run(['--check'], d);
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe(
      `uid=${MEDIA_UID} euid=${MEDIA_UID} gid=${MEDIA_UID} egid=${MEDIA_UID}`,
    );
    const check = path.join(d, 'sandbox-check');
    expect(fs.statSync(check).uid).toBe(MEDIA_UID);
    // The app can read it back and delete it (it owns the folder).
    expect(fs.readFileSync(check, 'utf8').trim()).toBe(r.out.trim());
    fs.rmSync(d, { recursive: true });
    expect(fs.existsSync(d)).toBe(false);
  });

  it('can write in a work folder and read inputs, but not list it or read the app’s files', () => {
    const d = workDir();
    fs.writeFileSync(path.join(d, 'input'), 'for the tool', { mode: 0o644 });
    fs.chmodSync(path.join(d, 'input'), 0o644);
    fs.writeFileSync(path.join(d, 'secret'), 'the app’s own', { mode: 0o600 });
    fs.chmodSync(path.join(d, 'secret'), 0o600);
    expect(run([tool('cat'), 'input'], d).out).toBe('for the tool');
    expect(run([tool('cat'), 'secret'], d).code).not.toBe(0);
    expect(run([tool('ls'), '.'], d).code).not.toBe(0);
    expect(run([tool('cp'), 'input', 'output'], d).code).toBe(0);
    const out = path.join(d, 'output');
    expect(fs.statSync(out).uid).toBe(MEDIA_UID);
    // 0644 (the helper's umask): the app reads it back.
    expect(fs.statSync(out).mode & 0o777).toBe(0o644);
    expect(fs.readFileSync(out, 'utf8')).toBe('for the tool');
    // A file the app keeps elsewhere, readable only by the app.
    const keys = path.join(work, 'master.key');
    fs.writeFileSync(keys, 'top secret', { mode: 0o600 });
    expect(run([tool('cat'), keys], d).code).not.toBe(0);
    fs.rmSync(d, { recursive: true });
    expect(fs.existsSync(d)).toBe(false);
  });

  it('passes exit codes back, and refuses a tool without its full path', () => {
    expect(run([tool('sh'), '-c', 'exit 7']).code).toBe(7);
    expect(run([tool('sh'), '-c', 'kill -9 $$']).code).toBe(128 + 9);
    const r = run(['id']);
    expect(r.code).toBe(126);
    expect(r.err).toMatch(/absolute path/);
    expect(run([]).code).toBe(126);
    expect(run(['/nonexistent/tool']).code).toBe(127);
  });

  it('kills whatever the tool left running when it ends, and the tool can’t signal the helper', async () => {
    // A tool that was taken over starts a hidden process (its own session, its parent gone) to
    // outlive the conversion, and tries to stop or kill the helper to slip away.
    const r = run([
      tool('sh'),
      '-c',
      'setsid sleep 77 >/dev/null 2>&1 & (sleep 78 >/dev/null 2>&1 &); ' +
        'kill -STOP $PPID 2>/dev/null; echo stop=$?; kill -9 $PPID 2>/dev/null; echo kill=$?',
    ]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('stop=1');
    expect(r.out).toContain('kill=1');
    await new Promise((res) => setTimeout(res, 100));
    const left = spawnSync('pgrep', ['-u', String(MEDIA_UID), '-f', 'sleep 7[78]']);
    expect(left.stdout.toString().trim()).toBe('');
  });

  it('kills what an earlier conversion left behind when its helper was killed outright', async () => {
    // The helper is killed outright (the app's last resort): the tool dies with it (its
    // parent-death signal), but what the tool started is handed to init and keeps running.
    const helper = spawn(HELPER!, [tool('sh'), '-c', 'sleep 83 & sleep 30'], {
      cwd: dir,
      stdio: 'ignore',
    });
    const leftover = () =>
      spawnSync('pgrep', ['-u', String(MEDIA_UID), '-f', 'sleep 83'])
        .stdout.toString()
        .trim();
    for (let i = 0; i < 100 && !leftover(); i++) await new Promise((r) => setTimeout(r, 20));
    expect(leftover()).not.toBe('');
    const exited = new Promise((r) => helper.on('exit', r));
    helper.kill('SIGKILL');
    await exited;
    await new Promise((r) => setTimeout(r, 100));
    expect(leftover()).not.toBe('');
    // The next tool of that user doesn't run alongside it.
    expect(run([tool('true')]).code).toBe(0);
    for (let i = 0; i < 50 && leftover(); i++) await new Promise((r) => setTimeout(r, 20));
    expect(leftover()).toBe('');
  });

  it('kills a chain of processes that keep forking and exiting', async () => {
    // Each one starts the next and ends at once, so a look through /proc for the helper's
    // children always finds the live one still the child of its dying parent.
    const chain = path.join(work, 'chain.sh');
    fs.writeFileSync(chain, '#!/bin/sh\n"$0" &\n', { mode: 0o755 });
    const r = run([tool('sh'), '-c', `${chain} >/dev/null 2>&1; sleep 0.2`]);
    expect(r.code).toBe(0);
    await new Promise((res) => setTimeout(res, 300));
    expect(spawnSync('pgrep', ['-u', String(MEDIA_UID), '-f', chain]).stdout.toString()).toBe('');
  });

  it('stops a tool that ignores stop signals, and what it started', async () => {
    const helper = spawn(
      HELPER!,
      [tool('sh'), '-c', "trap '' TERM INT HUP; sleep 79 & sleep 79; wait"],
      { cwd: dir, stdio: 'ignore' },
    );
    let child: number | undefined;
    for (let i = 0; i < 100 && !child; i++) {
      await new Promise((r) => setTimeout(r, 20));
      child = childrenOf(helper.pid!)[0];
    }
    for (let i = 0; i < 100 && childrenOf(child!).length < 2; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const exited = new Promise<number | null>((r) => helper.on('exit', (code) => r(code)));
    helper.kill('SIGTERM');
    expect(await exited).toBe(128 + 15);
    const left = spawnSync('pgrep', ['-u', String(MEDIA_UID), '-f', 'sleep 79']);
    expect(left.stdout.toString().trim()).toBe('');
  });

  it('stops the tool when the helper is killed, and passes stop signals on', async () => {
    for (const signal of ['SIGKILL', 'SIGTERM'] as const) {
      const helper = spawn(HELPER!, [tool('sleep'), '30'], { cwd: dir, stdio: 'ignore' });
      let child: number | undefined;
      for (let i = 0; i < 100 && !child; i++) {
        await new Promise((r) => setTimeout(r, 20));
        child = childrenOf(helper.pid!)[0];
      }
      expect(child).toBeTruthy();
      const exited = new Promise<number | null>((r) => helper.on('exit', (code) => r(code)));
      // The app can stop it (the helper keeps the app's real user id).
      expect(helper.kill(signal)).toBe(true);
      const code = await exited;
      if (signal === 'SIGTERM') expect(code).toBe(128 + 15);
      for (let i = 0; i < 100 && alive(child!); i++) await new Promise((r) => setTimeout(r, 20));
      expect(alive(child!)).toBe(false);
    }
  });
});

describe.skipIf(!HELPER || !findTool('vipsthumbnail') || !findTool('vipsheader'))(
  'Media through the helper',
  () => {
    let t: TestApp;
    afterEach(async () => {
      await t?.close();
    });

    it('processes a photo and a video as the media user', async () => {
      t = await makeApp({ MEDIA_SANDBOX: HELPER! });
      t.clock.t = at(2027, 1, 31);
      await requireSandbox(t.s);
      const owner = await setupOwner(t);
      const ownerId = (await owner.me())!.id;
      const mari = (await addMember(t, owner, MARISOL)).me.id;
      const tripId = (await createTrip(owner, [ownerId])).id;
      const add = (type: 'photo' | 'video', bytes: Buffer, mime: string) => {
        const now = t.clock.now();
        const fileId = t.s.files.put({ kind: 'upload', mime, bytes, createdBy: mari }, now);
        const id = newId();
        t.db
          .prepare(
            `INSERT INTO media_items (id, trip_id, uploader_id, type, source, status,
               original_file_id, original_name, original_mime, original_size, taken_at,
               taken_source, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'upload', 'processing', ?, 'IMG', ?, ?, ?, 'upload', ?, ?)`,
          )
          .run(id, tripId, mari, type, fileId, mime, bytes.length, now, now, now);
        t.db
          .prepare(
            "INSERT INTO media_files (file_id, media_id, role, owned) VALUES (?, ?, 'original', 1)",
          )
          .run(fileId, id);
        return id;
      };
      const row = (id: string) =>
        t.db.prepare('SELECT status, width, height FROM media_items WHERE id = ?').get(id);

      const photo = add(
        'photo',
        fs.readFileSync(path.resolve(import.meta.dirname, 'fixtures/media-exif.jpg')),
        'image/jpeg',
      );
      await t.s.jobs.runNow(MEDIA_PHOTOS_JOB);
      expect(row(photo)).toEqual({ status: 'ready', width: 300, height: 400 });

      if (findTool('ffmpeg') && findTool('ffprobe')) {
        const file = path.join(work, 'clip.mp4');
        spawnSync('ffmpeg', [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc=duration=1:size=320x240:rate=10',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-pix_fmt',
          'yuv420p',
          file,
        ]);
        const video = add('video', fs.readFileSync(file), 'video/mp4');
        await t.s.jobs.runNow(MEDIA_VIDEOS_JOB);
        expect(row(video)).toEqual({ status: 'ready', width: 320, height: 240 });
      }
      // DATA_DIR is locked down to the app (the media user may only pass through).
      expect(fs.statSync(t.config.dataDir).mode & 0o777).toBe(0o711);
      expect(fs.statSync(path.join(t.config.dataDir, 'files')).mode & 0o777).toBe(0o700);
      expect(fs.readdirSync(path.join(t.config.dataDir, 'tmp'))).toEqual([]);
    });

    it('never stores an input a taken-over tool passed off as its output', async () => {
      // A vipsthumbnail that renames the decrypted original (the app's file, with its location
      // and all) to the copy it was asked for, hoping the app stores it as the stripped copy.
      const script = path.join(work, 'vips-rename.sh');
      fs.writeFileSync(
        script,
        [
          '#!/bin/sh',
          'in="$1"; out=""',
          'while [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done',
          'case "$out" in display*) mv "$in" "${out%%[*}" ;; *) cp "$in" "${out%%[*}" ;; esac',
          '',
        ].join('\n'),
        { mode: 0o755 },
      );
      fs.chmodSync(script, 0o755);
      t = await makeApp({ MEDIA_SANDBOX: HELPER!, VIPSTHUMBNAIL_BIN: script });
      t.clock.t = at(2027, 1, 31);
      await requireSandbox(t.s);
      const owner = await setupOwner(t);
      const ownerId = (await owner.me())!.id;
      const tripId = (await createTrip(owner, [ownerId])).id;
      const bytes = fs.readFileSync(path.resolve(import.meta.dirname, 'fixtures/media-exif.jpg'));
      const now = t.clock.now();
      const fileId = t.s.files.put(
        { kind: 'upload', mime: 'image/jpeg', bytes, createdBy: ownerId },
        now,
      );
      const id = newId();
      t.db
        .prepare(
          `INSERT INTO media_items (id, trip_id, uploader_id, type, source, status,
             original_file_id, original_name, original_mime, original_size, taken_at,
             taken_source, created_at, updated_at)
           VALUES (?, ?, ?, 'photo', 'upload', 'processing', ?, 'IMG', 'image/jpeg', ?, ?,
             'upload', ?, ?)`,
        )
        .run(id, tripId, ownerId, fileId, bytes.length, now, now, now);
      const before = t.db.prepare('SELECT count(*) AS n FROM files').get();
      for (let i = 0; i < 3; i++) await t.s.jobs.runNow(MEDIA_PHOTOS_JOB);
      expect(t.db.prepare('SELECT status FROM media_items WHERE id = ?').get(id)).toEqual({
        status: 'failed',
      });
      expect(t.db.prepare('SELECT count(*) AS n FROM files').get()).toEqual(before);
      expect(fs.readdirSync(path.join(t.config.dataDir, 'tmp'))).toEqual([]);
    });
  },
);

describe('the helper for each job lane', () => {
  it('maps each heavy lane to a slot of its own, and everything else to the first', () => {
    expect(helperFor('/h', 'media-photos')).toBe('/h');
    expect(helperFor('/h', 'media-videos')).toBe('/h-1');
    expect(helperFor('/h', 'video')).toBe('/h-2');
    expect(helperFor('/h', 'voice')).toBe('/h-3');
    expect(helperFor('/h', 'light')).toBe('/h');
    expect(helperFor('/h', null)).toBe('/h');
    expect(new Set(Object.values(SANDBOX_SLOTS)).size).toBe(Object.keys(SANDBOX_SLOTS).length);
  });

  it.skipIf(!LANE_HELPERS)('runs each lane’s tools as a different user', () => {
    const d = workDir();
    const uids = Object.keys(SANDBOX_SLOTS).map((lane) => {
      const r = spawnSync(helperFor(HELPER!, lane), [tool('id'), '-u'], {
        cwd: d,
        env: { PATH: '/usr/bin:/bin' },
      });
      return r.stdout.toString().trim();
    });
    expect(uids).toEqual(['569', '570', '571', '572']);
  });

  it.skipIf(!HAS_DUP)('refuses two helpers that run tools as the same user', async () => {
    const t = await makeApp({ MEDIA_SANDBOX: DUP });
    try {
      await requireSandbox(t.s, DUP);
      await expect(requireSandbox(t.s, `${DUP}-1`)).rejects.toThrow(/both run tools as user 569/);
    } finally {
      await t.close();
    }
  });
});

describe('running tools', () => {
  it('lets go of a tool’s output once it ends, even if something it started keeps it open', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-tool-'));
    const s = { config: { mediaSandbox: null } as unknown as Config, log: console as never };
    const started = Date.now();
    try {
      const r = await runTool(s, 'sh', ['-c', 'sleep 30 & echo $!'], { cwd: d, timeoutMs: 20_000 });
      expect(Date.now() - started).toBeLessThan(4_000);
      process.kill(Number(r.stdout.trim()), 'SIGKILL');
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it.skipIf(!HELPER)('deletes what a tool left in a folder it closed to the app', async () => {
    const t = await makeApp({ MEDIA_SANDBOX: HELPER! });
    try {
      await withTemp(t.s, (d) =>
        runTool(t.s, 'sh', ['-c', 'mkdir x && echo hi > x/f && chmod 0 x'], {
          cwd: d,
          timeoutMs: 10_000,
        }),
      );
      expect(fs.readdirSync(path.join(t.config.dataDir, 'tmp'))).toEqual([]);
    } finally {
      await t.close();
    }
  });
});

// A tool inherits the app's supplementary groups (the helper can't drop them), so with the app
// in another media user's group (group_add in the YAML) a lane's tool could open the other lanes'
// work folders: the helpers refuse, and the app waits. Root joins the groups for this test; an
// ordinary user is started in them (CI's second run, with setpriv).
describe.skipIf(!LANE_HELPERS || !(ROOT || IN_MEDIA_GROUPS))(
  'the app in the media users’ groups',
  () => {
    let before: number[] = [];
    const join = (groups: number[]) => {
      if (ROOT) process.setgroups!([...before, ...groups]);
    };
    beforeAll(() => {
      before = process.getgroups!();
      join(MEDIA_GROUPS);
    });
    afterAll(() => {
      if (ROOT) process.setgroups!(before);
    });

    it('refuses to run tools while the app is in another media user’s group', async () => {
      const d = workDir();
      const env = { PATH: '/usr/bin:/bin' };
      for (const lane of Object.keys(SANDBOX_SLOTS)) {
        const r = spawnSync(helperFor(HELPER!, lane), [tool('id')], { cwd: d, env });
        expect(r.status).toBe(126);
        expect(r.stdout.toString()).toBe('');
        expect(r.stderr.toString()).toMatch(/in another media user's group/);
      }
      const t = await makeApp({ MEDIA_SANDBOX: HELPER! });
      try {
        await expect(requireSandbox(t.s, HELPER!)).rejects.toThrow(/in another media user's group/);
      } finally {
        await t.close();
      }
    });

    it.skipIf(!ROOT)('runs tools with the app only in the lane’s own group', () => {
      join([570]);
      try {
        const r = spawnSync(helperFor(HELPER!, 'media-videos'), [tool('id'), '-u'], {
          cwd: workDir(),
          env: { PATH: '/usr/bin:/bin' },
        });
        expect(r.stdout.toString().trim()).toBe('570');
      } finally {
        join(MEDIA_GROUPS);
      }
    });
  },
);
