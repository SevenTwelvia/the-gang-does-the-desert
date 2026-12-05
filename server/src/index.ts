import fs from 'node:fs';
import { buildApp } from './app';
import { setupBanner } from './auth/setup';
import { unlock } from './boot';
import { loadConfig, type Config } from './config';
import { isKeyProblem, waitForKey } from './locked';
import { SANDBOX_SLOTS, helperFor, requireSandbox, startMediaWork } from './media/tools';

/**
 * In the container, the database and the key must live on folders mounted from the NAS. A folder
 * on the container's own filesystem disappears when the app is updated.
 */
function notMounted(dir: string): boolean {
  try {
    return fs.statSync(dir).dev === fs.statSync('/').dev;
  } catch {
    return false;
  }
}

/** Opens the data, or, if its key is missing or wrong, waits for the owner to restore it. */
async function unlockOrWait(config: Config): Promise<ReturnType<typeof unlock>> {
  for (;;) {
    try {
      return unlock(config);
    } catch (err) {
      if (!isKeyProblem(err)) throw err;
      await waitForKey(config, err.message);
    }
  }
}

async function main(): Promise<void> {
  // Everything the app writes (database, keys, files) is readable by the app's user only.
  process.umask(0o077);
  const config = loadConfig();
  const { db, masterKey, createdKey } = await unlockOrWait(config);

  const { app, services } = await buildApp({
    config,
    db,
    masterKey,
    // Plain text (not JSON) so the code is easy to spot in the TrueNAS app logs.
    printSetupCode: (code, fromEnv) => console.log(setupBanner(code, fromEnv)),
  });
  if (config.production) {
    for (const [name, dir] of [
      ['DATA_DIR', config.dataDir],
      ['KEYS_DIR', config.keysDir],
    ] as const) {
      if (notMounted(dir)) {
        app.log.warn(
          { [name]: dir },
          `${dir} is inside the container, not a folder from the NAS: it will be lost when the app is updated. Mount a dataset there (see docs/SETUP.md).`,
        );
      }
    }
  }
  if (createdKey) {
    app.log.warn(
      { keysDir: config.keysDir },
      'Created a new master key. After setup, print the recovery sheet (Settings → Recovery sheet).',
    );
  }
  // Before any media job: clear work folders a stopped run left, and (with the media user's
  // helper) lock DATA_DIR down to the app's user. Then check each lane's helper really switches
  // users; if one doesn't, the log says how to fix it and that lane's conversions wait.
  startMediaWork(services);
  if (config.mediaSandbox) {
    const base = config.mediaSandbox;
    for (const lane of Object.keys(SANDBOX_SLOTS)) {
      requireSandbox(services, helperFor(base, lane)).catch(() => undefined);
    }
  } else if (config.production) {
    app.log.warn(
      'MEDIA_SANDBOX is off: ffmpeg, Whisper and the photo tools run as the app’s own user.',
    );
  }
  // Weather refreshes, warning checks, reminders and tidying (see maintenance.ts).
  const stopJobs = services.jobs.start();

  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    app.log.info({ signal }, 'Shutting down');
    stopJobs();
    await app.close();
    db.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGINT', () => void stop('SIGINT'));

  await app.listen({ port: config.port, host: config.host });
  app.log.info(
    { version: config.version, dataDir: config.dataDir },
    'The Gang Does the Desert is running',
  );
}

main().catch((err: unknown) => {
  console.error(`\nCould not start: ${(err as Error).message}\n`);
  process.exit(1);
});
