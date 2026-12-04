import crypto from 'node:crypto';
import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecoverySheet } from '@dg/shared';
import { unlock } from '../src/boot';
import { DatabaseKeyError, databasePath } from '../src/db';
import {
  KeyError,
  fromRecoverySheet,
  masterKeyPath,
  readMasterKey,
  toRecoverySheet,
  writeMasterKey,
} from '../src/keys';
import { isKeyProblem, waitForKey } from '../src/locked';
import { MARISOL, MIN, addMember, makeApp, setupOwner, type TestApp } from './helpers';

describe('recovery sheet encoding', () => {
  it('turns the key into 14 groups of 4 and back', () => {
    for (let i = 0; i < 20; i++) {
      const key = crypto.randomBytes(32);
      const sheet = toRecoverySheet(key);
      expect(sheet.groups).toHaveLength(14);
      for (const g of sheet.groups) expect(g).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}$/);
      expect(fromRecoverySheet(sheet.groups.join(' ')).equals(key)).toBe(true);
    }
  });

  it('forgives case, spacing and look-alike letters, but catches typos', () => {
    const key = crypto.randomBytes(32);
    const text = toRecoverySheet(key).groups.join('-');
    expect(fromRecoverySheet(text.toLowerCase()).equals(key)).toBe(true);
    expect(fromRecoverySheet(text.replace(/0/g, 'O').replace(/1/g, 'l')).equals(key)).toBe(true);
    const i = text.search(/[0-9A-Z]/);
    const typo = text.slice(0, i) + (text[i] === 'A' ? 'B' : 'A') + text.slice(i + 1);
    expect(() => fromRecoverySheet(typo)).toThrow(KeyError);
    expect(() => fromRecoverySheet(text.slice(5))).toThrow(/56 characters/);
  });
});

describe('master key', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await makeApp();
    await setupOwner(t);
  });
  afterEach(async () => {
    await t.close();
  });

  it('encrypts the database file', () => {
    const header = fs.readFileSync(databasePath(t.config.dataDir)).subarray(0, 16);
    expect(header.toString('latin1')).not.toBe('SQLite format 3\u0000');
    const all = fs.readFileSync(databasePath(t.config.dataDir));
    expect(all.includes(Buffer.from('dustin.hale'))).toBe(false);
  });

  it('keeps the key file private to the app', () => {
    const file = masterKeyPath(t.config.keysDir);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(t.config.keysDir).mode & 0o777).toBe(0o700);
    expect(readMasterKey(t.config.keysDir)?.equals(t.s.masterKey)).toBe(true);
  });

  it('won’t make a new key when there is data but no key', async () => {
    await t.stop();
    const keyFile = masterKeyPath(t.config.keysDir);
    const saved = fs.readFileSync(keyFile);
    fs.rmSync(keyFile);
    expect(() => unlock(t.config)).toThrow(/master key is missing/);
    expect(fs.existsSync(keyFile)).toBe(false);
    fs.writeFileSync(keyFile, saved, { mode: 0o600 });
  });

  it('refuses a key that doesn’t fit the data', async () => {
    await t.stop();
    const keyFile = masterKeyPath(t.config.keysDir);
    const saved = fs.readFileSync(keyFile);
    writeMasterKey(t.config.keysDir, crypto.randomBytes(32), { overwrite: true });
    expect(() => unlock(t.config)).toThrow(DatabaseKeyError);
    fs.writeFileSync(keyFile, 'dgk1.garbage.00000000\n');
    expect(() => unlock(t.config)).toThrow(/damaged/);
    fs.writeFileSync(keyFile, saved);
    await t.start();
    expect(t.s.setup.required).toBe(false);
  });

  it('comes back from the printed sheet', async () => {
    const sheet = toRecoverySheet(t.s.masterKey);
    await t.stop();
    fs.rmSync(masterKeyPath(t.config.keysDir));
    writeMasterKey(t.config.keysDir, fromRecoverySheet(sheet.groups.join(' ')));
    const { db } = unlock(t.config);
    const n = db.prepare('SELECT count(*) AS n FROM users').get() as { n: number };
    expect(n.n).toBe(1);
    db.close();
  });

  it('won’t overwrite an existing key by accident', () => {
    expect(() => writeMasterKey(t.config.keysDir, crypto.randomBytes(32))).toThrow(
      /already exists/,
    );
  });
});

describe('recovery sheet in the app', () => {
  let t: TestApp;
  afterEach(async () => {
    await t.close();
  });

  it('is shown to the owner only, after a recent sign-in', async () => {
    t = await makeApp();
    const owner = await setupOwner(t);
    const res = await owner.get<RecoverySheet>('/api/admin/recovery-sheet');
    expect(res.status).toBe(200);
    expect(res.body.groups).toEqual(toRecoverySheet(t.s.masterKey).groups);
    expect(res.body.createdAt).toBeGreaterThan(0);

    const { client: mari, me } = await addMember(t, owner, MARISOL);
    await owner.put(`/api/admin/members/${me.id}/admin`, { isAdmin: true });
    expect((await mari.get('/api/admin/recovery-sheet')).status).toBe(403);

    t.clock.advance(11 * MIN);
    const stale = await owner.get('/api/admin/recovery-sheet');
    expect(stale.body).toMatchObject({ error: { code: 'recent_auth_required' } });
    const events = t.db
      .prepare("SELECT count(*) AS n FROM security_events WHERE type = 'recovery_sheet_viewed'")
      .get() as { n: number };
    expect(events.n).toBe(1);
  });
});

describe('locked, waiting for the key', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await makeApp();
    await setupOwner(t);
    await t.stop();
  });
  afterEach(async () => {
    await t.close();
  });

  it('keeps answering while the key is missing, then unlocks once it is restored', async () => {
    const keyFile = masterKeyPath(t.config.keysDir);
    const saved = fs.readFileSync(keyFile);
    fs.rmSync(keyFile);
    let problem = '';
    try {
      unlock(t.config);
    } catch (err) {
      expect(isKeyProblem(err)).toBe(true);
      problem = (err as Error).message;
    }
    const logged: string[] = [];
    let port = 0;
    let unlocked = false;
    const waiting = waitForKey({ ...t.config, port: 0, host: '127.0.0.1' }, problem, {
      log: (m) => logged.push(m),
      pollMs: 20,
      onListening: (p) => (port = p),
    }).then(() => (unlocked = true));
    await vi.waitFor(() => expect(port).toBeGreaterThan(0));

    // Visitors see that it's unavailable, but not why; the owner reads the logs.
    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    expect(health.status).toBe(503);
    expect(await health.json()).toEqual({ ok: false, locked: true });
    const page = await fetch(`http://127.0.0.1:${port}/`);
    expect(page.status).toBe(503);
    const html = await page.text();
    expect(html).toContain('unavailable');
    expect(html).not.toContain(t.config.keysDir);
    expect(logged.join('\n')).toContain('desert-gang restore-key');
    expect(logged.join('\n')).toContain('master key is missing');

    fs.writeFileSync(keyFile, saved, { mode: 0o600 });
    await waiting;
    expect(unlocked).toBe(true);
    const { db } = unlock(t.config);
    db.close();
  });

  it('recognises a key that doesn’t fit the data as something to wait out', () => {
    writeMasterKey(t.config.keysDir, crypto.randomBytes(32), { overwrite: true });
    let caught: unknown;
    try {
      unlock(t.config);
    } catch (err) {
      caught = err;
    }
    expect(isKeyProblem(caught)).toBe(true);
    expect(isKeyProblem(new Error('disk full'))).toBe(false);
  });
});
