import fs from 'node:fs';
import type { Config } from './config';
import { databasePath, openDatabase, type DB } from './db';
import { deriveKeys, generateMasterKey, KeyError, readMasterKey, writeMasterKey } from './keys';

/**
 * Unlocks (or, on a brand-new install, creates) the master key and opens the database.
 * Never makes a new key when data already exists: that would leave the data unreadable.
 */
export function unlock(config: Config): { db: DB; masterKey: Buffer; createdKey: boolean } {
  const dbFile = databasePath(config.dataDir);
  let masterKey = readMasterKey(config.keysDir);
  let createdKey = false;
  if (!masterKey) {
    if (fs.existsSync(dbFile)) {
      throw new KeyError(
        `The master key is missing from ${config.keysDir}, but there is data in ${config.dataDir}. ` +
          'Restore the key from the recovery sheet (see docs/SETUP.md, "Restoring the master key"). ' +
          'The app will not make a new key, because the existing data could never be opened again.',
      );
    }
    masterKey = generateMasterKey();
    writeMasterKey(config.keysDir, masterKey);
    createdKey = true;
  }
  const db = openDatabase(dbFile, deriveKeys(masterKey).db);
  if (createdKey) {
    db.prepare(
      "INSERT OR REPLACE INTO app_state (key, value) VALUES ('master_key_created_at', ?)",
    ).run(String(Date.now()));
  }
  return { db, masterKey, createdKey };
}
