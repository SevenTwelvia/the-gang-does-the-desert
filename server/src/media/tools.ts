import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { UPLOAD_CHUNK_BYTES } from '@dg/shared';
import { currentLane } from '../jobs/runner';
import type { Services } from '../services';

// Running the media tools (ffmpeg, ffprobe, whisper-cli, vipsthumbnail, vipsheader) for the
// chat's and Media's jobs: child processes with argument lists (never a shell), only PATH in
// their environment, under `nice`, each with a time limit, in a private work folder in
// DATA_DIR/tmp. With MEDIA_SANDBOX set (the image), every tool runs through the setuid helper
// (sandbox/media-sandbox.c) as a separate media user, which can't read the keys, the database or
// the stored files (requirements §13). Each heavy job lane has a user of its own (569–572), so
// tools running side by side can't look into each other's work folders (SANDBOX_SLOTS).

/** A tool isn't installed where the settings say (the work waits until it is). */
export class ToolMissing extends Error {}

/**
 * MEDIA_SANDBOX is set, but the helper can't switch to the media user (the YAML still has
 * no-new-privileges). Conversions wait rather than run as the app's own user.
 */
export class SandboxBroken extends ToolMissing {}

/**
 * A tool ran but failed (or took too long); `stderr` is the end of what it printed. `transient`:
 * it didn't fail by itself (it couldn't start, took too long or was killed), so the file may
 * well be fine and is worth another try.
 */
export class ToolFailed extends Error {
  constructor(
    message: string,
    readonly stderr = '',
    readonly transient = false,
  ) {
    super(message);
  }
}

const STDERR_KEEP = 2048;
/** After a stop signal, how long the helper gets to stop the tool before it's killed outright. */
const HELPER_GRACE_MS = 5_000;
/**
 * After a tool ends, how long its output may take to drain: something it started (that the
 * helper couldn't stop, or without the helper) may hold the pipes open for good.
 */
const PIPE_GRACE_MS = 2_000;
const STDOUT_MAX = 1024 * 1024;
/** Work folders' names start with this (leftovers are found by it). */
export const TMP_PREFIX = 'media-';
/** What the sandbox check writes in its work folder. */
const CHECK_FILE = 'sandbox-check';
const CHECK_LIMIT_MS = 15_000;

export const SANDBOX_HELP =
  'Media conversion is waiting: the container can’t switch to the media user. Remove ' +
  'no-new-privileges from the app’s YAML (docs/SETUP.md) or set MEDIA_SANDBOX=off.';

type ToolServices = Pick<Services, 'config' | 'log'>;

/** The full path of a program (as given, or found on PATH), or null when it isn't there. */
export function findTool(bin: string): string | null {
  const canRun = (p: string) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  if (bin.includes('/')) return canRun(bin) ? path.resolve(bin) : null;
  for (const dir of (process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin').split(path.delimiter)) {
    if (dir && canRun(path.join(dir, bin))) return path.join(dir, bin);
  }
  return null;
}

let niceBin: string | null | undefined;
const TOOL_PATH = '/usr/local/bin:/usr/bin:/bin';
/**
 * The rest of a tool's environment (the helper sets the same): libvips' loaders for formats a
 * photo never is (PDF, SVG, MATLAB, FITS and the like, which vips marks untrusted) are off, so a
 * file passed off as a photo can't reach them; and temporary files go in the work folder (deleted
 * with it), not /tmp.
 */
const TOOL_ENV = { VIPS_BLOCK_UNTRUSTED: '1', TMPDIR: '.' };

/**
 * Starts a program and collects its output: no shell, only PATH in its environment, killed
 * (SIGKILL) after `timeoutMs`. Through the sandbox helper, killing the helper kills the tool too
 * (its parent-death signal).
 */
function spawnCollect(
  cmd: string,
  argv: string[],
  name: string,
  opts: { cwd: string; timeoutMs: number; helper?: boolean },
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, argv, {
      cwd: opts.cwd,
      env: { PATH: process.env.PATH ?? TOOL_PATH, ...TOOL_ENV },
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (d: Buffer) => {
      if (stdout.length < STDOUT_MAX) stdout += d.toString();
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-STDERR_KEEP);
    });
    let finalKill: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      if (!opts.helper) {
        child.kill('SIGKILL');
        return;
      }
      // The helper kills the tool and everything it started on a stop signal; it's killed
      // outright only if that doesn't happen soon (its parent-death signal still kills the tool).
      child.kill('SIGTERM');
      finalKill = setTimeout(() => child.kill('SIGKILL'), HELPER_GRACE_MS);
      finalKill.unref();
    }, opts.timeoutMs);
    timer.unref();
    let drain: NodeJS.Timeout | undefined;
    const stop = () => {
      clearTimeout(timer);
      if (finalKill) clearTimeout(finalKill);
      if (drain) clearTimeout(drain);
    };
    // 'close' waits for the output pipes too: once the tool has ended, they get a moment, then
    // they're let go (so a lane never waits on a leftover forever).
    child.on('exit', () => {
      drain = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, PIPE_GRACE_MS);
      drain.unref();
    });
    child.on('error', (err) => {
      stop();
      reject(new ToolFailed(`${name}: ${err.message}`, stderr, true));
    });
    child.on('close', (code, signal) => {
      stop();
      if (timedOut) reject(new ToolFailed(`${name} took too long`, stderr, true));
      else if (code !== 0) {
        // Killed by a signal (out of memory, say; through the helper, exit 128 + the signal), or
        // the helper's own refusal (126), isn't the file's fault.
        const transient = signal !== null || (!!opts.helper && (code === 126 || (code ?? 0) > 128));
        reject(new ToolFailed(`${name} stopped (${signal ?? `exit ${code}`})`, stderr, transient));
      } else resolve({ stdout, stderr });
    });
  });
}

/**
 * Runs a tool with an argument list in `cwd` (a work folder from withTemp), under `nice -n 10`
 * when there is one. With the sandbox on, it runs as the media user: give it file names
 * relative to `cwd` (the media user can't look inside DATA_DIR, only in its work folder).
 */
export async function runTool(
  s: ToolServices,
  bin: string,
  args: string[],
  opts: { cwd: string; timeoutMs: number },
): Promise<{ stdout: string; stderr: string }> {
  const exe = findTool(bin);
  if (!exe) throw new ToolMissing(`${bin} isn’t installed`);
  if (niceBin === undefined) niceBin = findTool('nice');
  const sandbox = s.config.mediaSandbox ? helperFor(s.config.mediaSandbox) : null;
  let argv = [exe, ...args];
  if (sandbox) {
    await requireSandbox(s, sandbox);
    argv = [sandbox, ...argv];
  }
  // nice execs the helper (same process), so stop signals reach it.
  if (niceBin) argv = [niceBin, '-n', '10', ...argv];
  const run = () =>
    spawnCollect(argv[0]!, argv.slice(1), path.basename(exe), { ...opts, helper: !!sandbox });
  if (!sandbox) return run();
  return oneAtATime(sandbox, () => {
    openToTool(s, opts.cwd, sandboxChecks.get(s.config)?.get(sandbox)?.gid ?? null);
    return run();
  });
}

/** What runs (or waits to run) through each helper. */
const helperQueue = new Map<string, Promise<unknown>>();

/**
 * One tool at a time through each helper, so per media user: when a tool ends, the helper kills
 * every process of its user (whatever the tool left running), which would take another tool of
 * that user with it. Each lane runs one tool at a time anyway; this covers tools run outside the
 * lanes (they share the first helper) and the helper's checks.
 */
function oneAtATime<T>(helper: string, fn: () => Promise<T>): Promise<T> {
  const before = helperQueue.get(helper) ?? Promise.resolve();
  const run = before.then(fn);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  helperQueue.set(helper, tail);
  void tail.then(() => {
    if (helperQueue.get(helper) === tail) helperQueue.delete(helper);
  });
  return run;
}

// ---- The sandbox ----

/**
 * Which helper (and so which media user) each job lane's tools run through: slot 0 is
 * MEDIA_SANDBOX itself (user 569: Media's photos, and anything outside these lanes), slot N is
 * MEDIA_SANDBOX-N (user 569+N), each its own setuid copy in the image. One user per lane,
 * because a lane runs one tool at a time: a tool that was taken over finds no other tool of its
 * user to spy on (through /proc) or tamper with.
 */
export const SANDBOX_SLOTS: Readonly<Record<string, number>> = {
  'media-photos': 0,
  'media-videos': 1,
  video: 2,
  voice: 3,
};

/** The helper for the job lane this runs in (see SANDBOX_SLOTS). */
export function helperFor(base: string, lane: string | null = currentLane()): string {
  const slot = (lane !== null && SANDBOX_SLOTS[lane]) || 0;
  return slot ? `${base}-${slot}` : base;
}

/** Servers already told their work folders can't use the lanes' groups. */
const toldNoGroups = new WeakSet<object>();

/**
 * Lets a lane's media user into a work folder: it may create files there and open the ones it's
 * told about (write and enter, but not list), and read the inputs the app put there. With the
 * lane's group (`gid`; the app is in the media users' groups, the YAML's group_add), the folder
 * and inputs belong to that group and other users get nothing (01730, inputs 0640), so another
 * lane's tool can't even enter; without it, everyone may write and enter (01733, inputs 0644).
 * The sticky bit keeps the tool from renaming or deleting the app's inputs. What the tool writes
 * comes back 0644 (the helper's umask), so the app can read it, and the app owns the folder, so
 * it can delete it all afterwards.
 */
function openToTool(s: Pick<Services, 'config' | 'log'>, dir: string, gid: number | null): void {
  const uid = process.getuid?.() ?? -1;
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK, O_DIRECTORY } = fs.constants;
  let group = gid;
  const share = (fd: number, isDir: boolean) => {
    if (group !== null) {
      try {
        fs.fchownSync(fd, uid, group);
      } catch (err) {
        if (!toldNoGroups.has(s.config)) {
          toldNoGroups.add(s.config);
          s.log.warn(
            { err: (err as Error).message },
            'The app isn’t in the media users’ groups (group_add in the app’s YAML, docs/SETUP.md), so each conversion’s work folder is open to every media user.',
          );
        }
        group = null;
      }
    }
    const open = group === null;
    fs.fchmodSync(fd, isDir ? (open ? 0o1733 : 0o1730) : open ? 0o644 : 0o640);
  };
  const walk = (d: string, dfd: number) => {
    share(dfd, true);
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!e.isDirectory() && !e.isFile()) continue;
      const p = path.join(d, e.name);
      // Through a descriptor opened without following links: an earlier tool may have swapped a
      // name for a link to one of the app's own files, which a plain chmod would open up.
      let fd: number;
      try {
        fd = fs.openSync(
          p,
          O_RDONLY | O_NOFOLLOW | O_NONBLOCK | (e.isDirectory() ? O_DIRECTORY : 0),
        );
      } catch {
        continue;
      }
      try {
        const st = fs.fstatSync(fd);
        // Only the app's own files: what the tool wrote is already readable (and isn't ours).
        if (st.uid !== uid) continue;
        if (st.isFile()) share(fd, false);
        else if (st.isDirectory()) walk(p, fd);
      } finally {
        fs.closeSync(fd);
      }
    }
  };
  const top = fs.openSync(dir, O_RDONLY | O_NOFOLLOW | O_DIRECTORY);
  try {
    walk(dir, top);
  } finally {
    fs.closeSync(top);
  }
}

interface SandboxCheck {
  check: Promise<void>;
  failedAt: number | null;
  /** The user the helper ran its check as (once it passed). */
  uid: string | null;
  /** Its group. */
  gid: number | null;
}
/** Per server (its config), per helper. */
const sandboxChecks = new WeakMap<object, Map<string, SandboxCheck>>();
/** A failed check is tried again after this long (the log says how to fix it each time). */
const RECHECK_MS = 10 * 60_000;

/**
 * Checks (once per server and helper, while it works) that the helper really switches to its
 * media user and can write in a work folder: setuid ignored under no-new-privileges, or on a
 * nosuid mount, would run tools as the app's own user, so the helper refuses and conversions
 * wait. Two helpers running tools as the same user fail too (the lanes would share it). Throws
 * SandboxBroken. `helper` defaults to MEDIA_SANDBOX itself (slot 0).
 */
export function requireSandbox(s: ToolServices, helper = s.config.mediaSandbox!): Promise<void> {
  let checks = sandboxChecks.get(s.config);
  if (!checks) sandboxChecks.set(s.config, (checks = new Map()));
  const known = checks.get(helper);
  if (known && (known.failedAt === null || Date.now() - known.failedAt < RECHECK_MS)) {
    return known.check;
  }
  const entry: SandboxCheck = { check: Promise.resolve(), failedAt: null, uid: null, gid: null };
  const others = checks;
  entry.check = checkSandbox(s, helper).then(({ uid, gid }) => {
    for (const [other, e] of others) {
      if (other !== helper && e.uid === uid) {
        throw new SandboxBroken(`${helper} and ${other} both run tools as user ${uid}.`);
      }
    }
    entry.uid = uid;
    entry.gid = gid;
  });
  checks.set(helper, entry);
  entry.check.catch((err: unknown) => {
    entry.failedAt = Date.now();
    s.log.error({ sandbox: helper, err: (err as Error).message }, SANDBOX_HELP);
  });
  return entry.check;
}

/** Runs the helper's --check; answers the user (and group) it ran the check as. */
async function checkSandbox(
  s: ToolServices,
  helper: string,
): Promise<{ uid: string; gid: number | null }> {
  if (!findTool(helper)) throw new SandboxBroken(`The media helper ${helper} isn’t there.`);
  startMediaWork(s);
  // The helper belongs to the media user, so on a writable filesystem a tool that was taken
  // over could replace it (and then run as the app). No worse than no helper at all, so it's
  // only a warning.
  if (readOnlyMount(helper) === false) {
    s.log.warn(
      { sandbox: helper },
      'The container’s filesystem isn’t read-only: keep read_only: true in the app’s YAML (docs/SETUP.md), so the media tools can’t change their own helper.',
    );
  }
  const dir = makeWorkDir(s.config.dataDir);
  try {
    openToTool(s, dir, null);
    let out: string;
    try {
      out = (
        await oneAtATime(helper, () =>
          spawnCollect(helper, ['--check'], 'media-sandbox', {
            cwd: dir,
            timeoutMs: CHECK_LIMIT_MS,
            helper: true,
          }),
        )
      ).stdout;
    } catch (err) {
      throw new SandboxBroken(
        `${(err as Error).message}: ${err instanceof ToolFailed ? err.stderr.trim() : ''}`,
      );
    }
    const me = process.getuid?.();
    const uid = /\buid=(\d+)/.exec(out)?.[1];
    const euid = /\beuid=(\d+)/.exec(out)?.[1];
    if (!uid || uid !== euid || Number(uid) === me || Number(uid) === 0) {
      throw new SandboxBroken(`The helper ran tools as ${uid ?? '?'}/${euid ?? '?'}.`);
    }
    // The tool could write in its work folder, and the app can read it back and delete it.
    const check = path.join(dir, CHECK_FILE);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(check);
      await readOutput(s, check, 4096, uid);
    } catch {
      throw new SandboxBroken('The media user couldn’t write in its work folder.');
    }
    if (String(st.uid) !== uid) throw new SandboxBroken('The check file has the wrong owner.');
    const gid = /\bgid=(\d+)/.exec(out)?.[1];
    return { uid, gid: gid ? Number(gid) : null };
  } finally {
    removeDir(s, dir);
  }
}

/**
 * Whether the filesystem holding a file is mounted read-only (from /proc/self/mountinfo), or
 * null where that can't be told.
 */
export function readOnlyMount(file: string, mountinfo?: string): boolean | null {
  let info = mountinfo;
  let real: string;
  try {
    info ??= fs.readFileSync('/proc/self/mountinfo', 'utf8');
    real = mountinfo === undefined ? fs.realpathSync(file) : file;
  } catch {
    return null;
  }
  let best: { point: string; ro: boolean } | null = null;
  for (const line of info.split('\n')) {
    const f = line.split(' ');
    if (f.length < 6) continue;
    // Spaces and the like are written as octal escapes (\040).
    const point = f[4]!.replace(/\\([0-7]{3})/g, (_, o: string) =>
      String.fromCharCode(parseInt(o, 8)),
    );
    const inside = point === '/' || real === point || real.startsWith(`${point}/`);
    // The last match of the longest mount point wins (later mounts cover earlier ones).
    if (inside && (!best || point.length >= best.point.length)) {
      best = { point, ro: f[5]!.split(',').includes('ro') };
    }
  }
  return best ? best.ro : null;
}

// ---- Work folders ----

function tmpRoot(dataDir: string): string {
  return path.join(dataDir, 'tmp');
}

function makeWorkDir(dataDir: string): string {
  const root = tmpRoot(dataDir);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = fs.mkdtempSync(path.join(root, TMP_PREFIX));
  fs.chmodSync(dir, 0o700);
  return dir;
}

function removeDir(s: Pick<Services, 'log'>, dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    s.log.warn({ dir, err: (err as Error).message }, 'Couldn’t delete a media work folder');
  }
}

function tryRemove(dir: string): boolean {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Deletes what a media user left in a work folder that the app can't (a folder the tool made and
 * closed to others), as that user, through its helper. The names are passed (the tool may not
 * list the folder). Whatever isn't that user's stays (another helper's turn).
 */
function clearAs(helper: string, dir: string): void {
  const uid = process.getuid?.();
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => {
      try {
        return fs.lstatSync(path.join(dir, n)).uid !== uid;
      } catch {
        return false;
      }
    });
  } catch {
    return;
  }
  const chmod = findTool('chmod');
  const rm = findTool('rm');
  if (!names.length || !chmod || !rm) return;
  const run = (argv: string[]) =>
    spawnSync(helper, argv, {
      cwd: dir,
      env: { PATH: TOOL_PATH },
      stdio: 'ignore',
      timeout: CHECK_LIMIT_MS,
    });
  // A folder the tool closed even to itself (mode 0) opens first.
  run([chmod, '-R', 'u+rwX', '--', ...names]);
  run([rm, '-rf', '--', ...names]);
}

/** A work folder goes, with whatever the lane's media user left in it. */
async function removeWorkDir(s: Pick<Services, 'config' | 'log'>, dir: string): Promise<void> {
  if (tryRemove(dir)) return;
  if (s.config.mediaSandbox) {
    const helper = helperFor(s.config.mediaSandbox);
    await oneAtATime(helper, async () => clearAs(helper, dir));
  }
  removeDir(s, dir);
}

const started = new WeakSet<object>();

/**
 * Before the first media job runs (once per server; index.ts calls it at startup, and the jobs
 * again in case): deletes work folders a stopped server left behind (decrypted copies), and,
 * with the sandbox on, sets the folders' permissions so the media user can reach its work
 * folders and nothing else: DATA_DIR and DATA_DIR/tmp 0711 (enter, not list), the database
 * files 0600, files/ 0700. Only on the first call: later, another job's folder may be in use.
 */
export function startMediaWork(s: Pick<Services, 'config' | 'log'>): void {
  if (started.has(s)) return;
  started.add(s);
  const root = tmpRoot(s.config.dataDir);
  let names: string[] = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    // No tmp folder yet.
  }
  for (const n of names) {
    if (!n.startsWith(TMP_PREFIX)) continue;
    const dir = path.join(root, n);
    if (tryRemove(dir)) continue;
    // What a media user left: deleted as that user (whichever lane's it was; no tool runs yet).
    if (s.config.mediaSandbox) {
      const base = s.config.mediaSandbox;
      for (const slot of new Set(Object.values(SANDBOX_SLOTS))) {
        clearAs(slot ? `${base}-${slot}` : base, dir);
      }
    }
    removeDir(s, dir);
  }
  if (!s.config.mediaSandbox) return;
  const data = s.config.dataDir;
  const set = (p: string, mode: number) => {
    try {
      if (fs.existsSync(p)) fs.chmodSync(p, mode);
    } catch (err) {
      s.log.warn({ path: p, err: (err as Error).message }, 'Couldn’t set a folder’s permissions');
    }
  };
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  set(data, 0o711);
  set(root, 0o711);
  set(path.join(data, 'files'), 0o700);
  let entries: string[];
  try {
    entries = fs.readdirSync(data);
  } catch {
    return;
  }
  // The database and its journal files (and anything else the app keeps at the top).
  for (const n of entries) {
    const p = path.join(data, n);
    try {
      if (fs.lstatSync(p).isFile()) set(p, 0o600);
    } catch {
      // Gone meanwhile.
    }
  }
}

/** A private work folder in DATA_DIR/tmp, deleted afterwards whatever happens. */
export async function withTemp<T>(
  s: Pick<Services, 'config' | 'log'>,
  fn: (dir: string) => Promise<T>,
): Promise<T> {
  startMediaWork(s);
  const dir = makeWorkDir(s.config.dataDir);
  try {
    return await fn(dir);
  } finally {
    await removeWorkDir(s, dir);
  }
}

// ---- What tools made ----

/** The media user this lane's tools run as (once its helper's check passed), with the sandbox. */
function laneUser(s: Pick<Services, 'config'>): string | null {
  if (!s.config.mediaSandbox) return null;
  return sandboxChecks.get(s.config)?.get(helperFor(s.config.mediaSandbox))?.uid ?? null;
}

/**
 * Opens a file a tool made in its work folder, for reading, refusing anything but a plain file
 * the tool wrote itself: a tool that was taken over could leave a link (or, with the sandbox, a
 * hard link or a renamed input) in its place to have the app read one of its own files (the
 * keys, the database, someone's original) and store it as a photo's copy. Throws ToolFailed.
 */
export async function openOutput(
  s: Pick<Services, 'config'>,
  file: string,
  owner: string | null = laneUser(s),
): Promise<{ fh: fs.promises.FileHandle; size: number }> {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  let fh: fs.promises.FileHandle;
  try {
    fh = await fs.promises.open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch {
    throw new ToolFailed(`${path.basename(file)} wasn’t made`);
  }
  try {
    const st = await fh.stat();
    const sandboxed = !!s.config.mediaSandbox;
    if (!st.isFile() || st.nlink !== 1 || (sandboxed && st.uid === process.getuid?.())) {
      throw new ToolFailed(`${path.basename(file)} isn’t a file the tool made`);
    }
    // Made by this lane's media user, not another lane's (which might have found the folder).
    if (sandboxed && owner !== null && String(st.uid) !== owner) {
      throw new ToolFailed(`${path.basename(file)} was made by another user`);
    }
    return { fh, size: st.size };
  } catch (err) {
    await fh.close();
    throw err;
  }
}

/** A small file a tool made (a playlist, a transcript, a 1×1 picture), up to `max` bytes. */
export async function readOutput(
  s: Pick<Services, 'config'>,
  file: string,
  max = 4 * 1024 * 1024,
  owner: string | null = laneUser(s),
): Promise<Buffer> {
  const { fh, size } = await openOutput(s, file, owner);
  try {
    if (size > max) throw new ToolFailed(`${path.basename(file)} is too big`);
    const buf = Buffer.alloc(size);
    const { bytesRead } = await fh.read(buf, 0, size, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

/** The size of a plain file a tool made, or 0 when there's none (links don't count). */
export function outputSize(file: string): number {
  try {
    const st = fs.lstatSync(file);
    return st.isFile() ? st.size : 0;
  } catch {
    return 0;
  }
}

// ---- Moving files between the store and work folders ----

/**
 * Decrypts a stored file into a work folder a piece at a time (originals can be 10 GB, and the
 * server keeps answering meanwhile), working out its SHA-256 on the way. Null when it's gone.
 */
export async function decryptWithHash(
  s: Pick<Services, 'files'>,
  fileId: string,
  target: string,
): Promise<{ sha256: string; size: number } | null> {
  const row = s.files.row(fileId);
  if (!row) return null;
  const source = s.files.stream(fileId, 0, Math.max(0, row.size - 1));
  if (!source) return null;
  const hash = crypto.createHash('sha256');
  let size = 0;
  const tap = new Transform({
    transform(chunk: Buffer, _enc, done) {
      hash.update(chunk);
      size += chunk.length;
      done(null, chunk);
    },
  });
  // A new file only ('wx': never through a link, never over something already there).
  await pipeline(source, tap, fs.createWriteStream(target, { mode: 0o600, flags: 'wx' }));
  return { sha256: hash.digest('hex'), size };
}

/** Decrypts a stored file into a work folder (no hash). False when it's gone. */
export async function decryptTo(
  s: Pick<Services, 'files'>,
  fileId: string,
  target: string,
): Promise<boolean> {
  return (await decryptWithHash(s, fileId, target)) !== null;
}

/**
 * Stores a file from a work folder encrypted, a piece at a time, letting other work in between
 * pieces (an HLS stream of a long video is big). Returns the new file's id.
 */
export async function storeFile(
  s: Pick<Services, 'files' | 'now' | 'config'>,
  file: string,
  args: { kind: string; mime: string; createdBy: string | null },
): Promise<string> {
  const { fh, size } = await openOutput(s, file);
  if (!size) {
    await fh.close();
    throw new ToolFailed(`${path.basename(file)} came out empty`);
  }
  const f = s.files.beginPieces();
  try {
    try {
      const buf = Buffer.alloc(UPLOAD_CHUNK_BYTES);
      for (let at = 0; at < size; at += UPLOAD_CHUNK_BYTES) {
        const want = Math.min(UPLOAD_CHUNK_BYTES, size - at);
        const { bytesRead } = await fh.read(buf, 0, want, at);
        if (bytesRead !== want) throw new ToolFailed(`${path.basename(file)} changed size`);
        s.files.writePiece({ ...f, size }, at, buf.subarray(0, bytesRead));
        await nextTurn();
      }
    } finally {
      await fh.close();
    }
    s.files.finishPieces(f, { ...args, size }, s.now());
  } catch (err) {
    s.files.discardPieces(f.fileId);
    throw err;
  }
  return f.fileId;
}

// ---- ffprobe and ffmpeg ----

export interface Probe {
  /** As shown (rotation applied). */
  width: number | null;
  height: number | null;
  durationMs: number | null;
  rotation: number;
  video: boolean;
  audio: boolean;
  /** The container's metadata tags (tests check they're gone). */
  tags: Record<string, string>;
  /** When it was filmed, from the file's own tags (ms), if it says and it's believable. */
  createdAt: number | null;
}

interface ProbeJson {
  format?: { duration?: string; tags?: Record<string, string> };
  streams?: Array<{
    codec_type?: string;
    width?: number;
    height?: number;
    duration?: string;
    tags?: Record<string, string>;
    side_data_list?: Array<{ rotation?: number }>;
  }>;
}

/**
 * Video frames bigger than this (pixels) aren't decoded: 8K (8192×4320) is plenty, and a few
 * kilobytes of video can otherwise claim frames that take gigabytes to decode.
 */
export const MAX_VIDEO_PIXELS = 8192 * 4320;

/**
 * What ffmpeg and ffprobe may open: plain video and sound containers, from local files only.
 * Without it an "upload" could be a DASH manifest or playlist that makes ffmpeg fetch addresses
 * on the home network (requirements §12). The protocol list alone doesn't stop DASH; the format
 * list does, before anything is fetched.
 */
export const INPUT_FORMATS = [
  '-format_whitelist',
  'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts,ogg,mp3,aac,wav,flac',
  '-protocol_whitelist',
  'file',
  // The decoders refuse bigger frames, even ones that only show up after the probe.
  '-max_pixels',
  String(MAX_VIDEO_PIXELS),
];

const PROBE_LIMIT_MS = 60_000;
/** Capture dates before this aren't believed (cameras with an unset clock say 1970 or 2000). */
const EARLIEST_CAPTURE = Date.UTC(2000, 0, 2);
const DAY_MS = 24 * 3_600_000;

/** A capture time is believable: after 2000 and not more than a day ahead of now. */
export function believable(ms: number | null, now: number): ms is number {
  return ms !== null && Number.isFinite(ms) && ms >= EARLIEST_CAPTURE && ms <= now + DAY_MS;
}

/**
 * A date as video files write it: "2027-01-28T18:41:07.000000Z" (creation_time, UTC) or Apple's
 * "2027-01-28T10:41:07-0800" (com.apple.quicktime.creationdate, with its offset).
 */
export function parseVideoDate(text: string | undefined): number | null {
  const m =
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(
      (text ?? '').trim(),
    );
  if (!m) return null;
  const [, y, mo, d, h, mi, sec, zone] = m;
  let ms = Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!, +sec!);
  if (zone && zone !== 'Z') {
    const sign = zone.startsWith('-') ? -1 : 1;
    const digits = zone.slice(1).replace(':', '');
    ms -= sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2))) * 60_000;
  }
  return Number.isFinite(ms) ? ms : null;
}

export async function probe(
  s: ToolServices & Partial<Pick<Services, 'now'>>,
  file: string,
  cwd: string,
): Promise<Probe> {
  const { stdout } = await runTool(
    s,
    s.config.ffprobeBin,
    [
      '-v',
      'error',
      ...INPUT_FORMATS,
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      file,
    ],
    { cwd, timeoutMs: PROBE_LIMIT_MS },
  );
  let j: ProbeJson;
  try {
    j = JSON.parse(stdout) as ProbeJson;
  } catch {
    throw new ToolFailed('ffprobe said something unreadable');
  }
  const streams = j.streams ?? [];
  const v = streams.find((x) => x.codec_type === 'video');
  const a = streams.find((x) => x.codec_type === 'audio');
  const rotation = (() => {
    const side = v?.side_data_list?.find((d) => typeof d.rotation === 'number')?.rotation;
    const tag = Number(v?.tags?.rotate ?? 0);
    return Math.round(Number(side ?? tag) || 0);
  })();
  const sideways = Math.abs(rotation) % 180 === 90;
  const seconds = Number(j.format?.duration ?? v?.duration ?? a?.duration ?? NaN);
  const tags = j.format?.tags ?? {};
  // Apple's tag keeps the phone's own offset; creation_time is UTC (and often missing).
  const now = s.now?.() ?? Date.now();
  const createdAt =
    [tags['com.apple.quicktime.creationdate'], tags.creation_time, v?.tags?.creation_time]
      .map(parseVideoDate)
      .find((ms) => believable(ms, now)) ?? null;
  return {
    width: v?.width ? (sideways ? v.height! : v.width) : null,
    height: v?.height ? (sideways ? v.width! : v.height) : null,
    durationMs: Number.isFinite(seconds) ? Math.round(seconds * 1000) : null,
    rotation,
    video: !!v,
    audio: !!a,
    tags,
    createdAt,
  };
}

const FFMPEG_START = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y'];
/** No location, dates, device names or chapters in what we make. */
export const NO_METADATA = ['-map_metadata', '-1', '-map_chapters', '-1'];

export function ffmpeg(s: ToolServices, args: string[], cwd: string, timeoutMs: number) {
  return runTool(s, s.config.ffmpegBin, [...FFMPEG_START, ...args], { cwd, timeoutMs });
}
