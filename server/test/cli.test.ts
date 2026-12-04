import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { masterKeyPath, toRecoverySheet } from '../src/keys';
import { Client, MARISOL, addMember, makeApp, setupOwner, type TestApp } from './helpers';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(serverDir, 'src/cli.ts');

let t: TestApp;
beforeEach(async () => {
  t = await makeApp();
  // The command line runs on the real clock.
  t.clock.t = Date.now();
  await setupOwner(t);
});
afterEach(async () => {
  await t.close();
});

function cli(...args: string[]) {
  const r = spawnSync(process.execPath, ['--import', 'tsx', CLI, ...args], {
    cwd: serverDir,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DATA_DIR: t.config.dataDir,
      KEYS_DIR: t.config.keysDir,
    },
    encoding: 'utf8',
    timeout: 30_000,
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe('owner command line', () => {
  it('prints the recovery sheet', () => {
    const r = cli('recovery-sheet');
    expect(r.code).toBe(0);
    for (const g of toRecoverySheet(t.s.masterKey).groups) expect(r.out).toContain(g);
  });

  it('makes a recovery code when no other admin can', async () => {
    const owner = new Client(t);
    await owner.signInWithPassword('dustin.hale');
    await addMember(t, owner, MARISOL);
    const r = cli('recovery-code', 'MARI');
    expect(r.code).toBe(0);
    const code = /: ([0-9A-Z]{4}-[0-9A-Z]{4})/.exec(r.out)![1]!;
    const res = await new Client(t).post('/api/auth/recovery', { username: 'mari', code });
    expect(res.status).toBe(200);

    const missing = cli('recovery-code', 'nobody');
    expect(missing.code).toBe(1);
    expect(missing.err).toMatch(/No active person/);
  });

  it('lists and lifts blocks', async () => {
    expect(cli('blocked').out).toMatch(/No addresses are blocked/);
    const scanner = new Client(t, { ip: '203.0.113.80' });
    for (const p of ['/wp-login.php', '/.env', '/.git/config']) await scanner.get(p);
    expect((await scanner.get('/api/bootstrap')).status).toBe(403);
    expect(cli('blocked').out).toContain('203.0.113.80');
    const r = cli('unblock', '--all');
    expect(r.out).toMatch(/Unblocked 1 address/);
    // Takes effect at once, without a restart.
    t.clock.t = Date.now();
    expect((await scanner.get('/api/bootstrap')).status).toBe(200);
  });

  it('puts back a lost key from the sheet', async () => {
    const groups = toRecoverySheet(t.s.masterKey).groups;
    await t.stop();
    fs.rmSync(masterKeyPath(t.config.keysDir));
    const r = cli('restore-key', ...groups.map((g) => g.toLowerCase()));
    expect(r.code).toBe(0);
    await t.start();
    expect((await new Client(t).signInWithPassword('dustin.hale')).status).toBe(200);
    // It won't replace a key that's there without --force.
    expect(cli('restore-key', ...groups).code).toBe(1);
  });

  it('explains itself', () => {
    expect(cli('help').out).toMatch(/recovery-sheet/);
    expect(cli('frobnicate').code).toBe(1);
  });
});
