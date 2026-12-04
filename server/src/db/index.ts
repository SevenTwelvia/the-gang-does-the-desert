import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { migrations } from './migrations';

export type DB = Database.Database;

export class DatabaseKeyError extends Error {}

export function databasePath(dataDir: string): string {
  return path.join(dataDir, 'app.db');
}

/**
 * Opens the SQLCipher-encrypted database. The whole file (and its WAL) is encrypted with a
 * raw 256-bit key derived from the master key, so there's no slow passphrase step.
 */
export function openDatabase(file: string, key: Buffer): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new Database(file);
  try {
    db.pragma(`cipher='sqlcipher'`);
    db.pragma('legacy=4');
    db.pragma(`key="x'${key.toString('hex')}'"`);
    // Touching the schema proves the key is right; a wrong key reads as garbage.
    db.prepare('SELECT count(*) FROM sqlite_master').get();
  } catch (err) {
    db.close();
    throw new DatabaseKeyError(
      `Can't unlock the database at ${file} with this master key (${(err as Error).message}). ` +
        'If the key file was replaced, restore the original from the recovery sheet.',
    );
  }
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

/** Applies pending migrations in order, each in its own transaction. */
export function migrate(db: DB): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (const m of migrations) {
    if (m.version <= current) continue;
    db.transaction(() => {
      db.exec(m.sql);
      db.pragma(`user_version = ${m.version}`);
    })();
  }
}

/** Runs fn in an IMMEDIATE transaction (takes the write lock up front). */
export function tx<T>(db: DB, fn: () => T): T {
  return db.transaction(fn).immediate();
}
