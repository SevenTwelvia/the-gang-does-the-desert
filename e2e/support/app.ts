import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { FakeServices } from '../../server/test/fakeServices';
import { startFakeServices } from './fakeServer';

export const repoRoot = path.resolve(import.meta.dirname, '../..');

/** A stand-in for whisper-cli that always hears the same words (see the script). */
export const FAKE_WHISPER = path.join(repoRoot, 'server/test/fixtures/fake-whisper.mjs');

/** The first-run setup code every test server starts with. */
export const SETUP_CODE = 'DESERT-SETUP-1234';

export interface TestApp {
  /** Where the browser opens the app. Passkeys need a host name, so this is localhost. */
  url: string;
  /** The stand-ins for the weather, warning, routing and map services. */
  fake: FakeServices;
  /** Everything the server printed. */
  logs(): string;
  stop(): Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

/**
 * Starts the built server (as it runs in the container) on a fresh encrypted database and
 * master key in a temporary folder. Each test file gets its own, so files can run side by side.
 */
export async function startApp(): Promise<TestApp> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-e2e-'));
  const port = await freePort();
  const fake = await startFakeServices();
  const output: string[] = [];
  const child = spawn(process.execPath, ['server/dist/index.mjs'], {
    cwd: repoRoot,
    env: {
      PATH: process.env.PATH,
      TZ: 'America/Los_Angeles',
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: path.join(dir, 'data'),
      KEYS_DIR: path.join(dir, 'keys'),
      WEB_DIR: path.join(repoRoot, 'web/dist'),
      SETUP_CODE,
      LOG_LEVEL: 'warn',
      APP_VERSION: 'e2e',
      // Every outside service goes to the fakes; nothing leaves this machine.
      OUTSIDE_SERVICES_URL: fake.url,
      ORS_API_KEY: 'e2e-ors-key',
      // GIF search goes from the browser to the fake GIPHY (OUTSIDE_SERVICES_URL/giphy).
      GIPHY_API_KEY: 'e2e-giphy-key',
      // Voice notes are transcribed by a stand-in for whisper-cli (its "model" just has to be
      // a file that exists); ffmpeg comes from PATH.
      WHISPER_BIN: FAKE_WHISPER,
      WHISPER_MODEL: FAKE_WHISPER,
      FFMPEG_BIN: process.env.FFMPEG_BIN ?? 'ffmpeg',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d: Buffer) => output.push(d.toString()));
  child.stderr.on('data', (d: Buffer) => output.push(d.toString()));
  const logs = () => output.join('');

  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await once(child, 'exit');
      clearTimeout(timer);
    }
    await fake.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  const deadline = Date.now() + 20_000;
  for (;;) {
    if (child.exitCode !== null) {
      await stop();
      throw new Error(`The app stopped while starting:\n${logs()}`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) break;
    } catch {
      // Not listening yet.
    }
    if (Date.now() > deadline) {
      await stop();
      throw new Error(`The app didn't start within 20 s:\n${logs()}`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return { url: `http://localhost:${port}`, fake: fake.services, logs, stop };
}
