import { buildApp } from './app';
import { setupBanner } from './auth/setup';
import { unlock } from './boot';
import { loadConfig } from './config';
import { startMaintenance } from './maintenance';

async function main(): Promise<void> {
  // Everything the app writes (database, keys, files) is readable by the app's user only.
  process.umask(0o077);
  const config = loadConfig();
  const { db, masterKey, createdKey } = unlock(config);

  const { app, services } = await buildApp({
    config,
    db,
    masterKey,
    // Plain text (not JSON) so the code is easy to spot in the TrueNAS app logs.
    printSetupCode: (code, fromEnv) => console.log(setupBanner(code, fromEnv)),
  });
  if (createdKey) {
    app.log.warn(
      { keysDir: config.keysDir },
      'Created a new master key. After setup, print the recovery sheet (Settings → Recovery sheet).',
    );
  }
  const stopMaintenance = startMaintenance(services);

  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    app.log.info({ signal }, 'Shutting down');
    stopMaintenance();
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
