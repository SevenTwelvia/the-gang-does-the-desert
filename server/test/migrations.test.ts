import Database from 'better-sqlite3-multiple-ciphers';
import { describe, expect, it } from 'vitest';
import { migrate } from '../src/db';
import { migrations } from '../src/db/migrations';

describe('migration 16 (remove-guests)', () => {
  it('promotes guest users, revokes pending guest invites, and drops trip_guests', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    for (const m of migrations) {
      if (m.version >= 16) break;
      db.exec(m.sql);
      db.pragma(`user_version = ${m.version}`);
    }

    const now = Date.UTC(2027, 0, 5, 18);
    db.prepare(
      `INSERT INTO users (id, username, first_name, last_name, nickname, kind, is_admin, is_owner, color, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('u-owner', 'dustin', 'Dustin', 'Hale', 'Dustin', 'member', 1, 1, '#bf5522', now);
    db.prepare(
      `INSERT INTO users (id, username, first_name, last_name, nickname, kind, is_admin, is_owner, color, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('u-former', 'jess', 'Jess', 'Moreno', 'Jess', 'guest', 0, 0, '#2e3170', now);

    db.prepare(
      `INSERT INTO trips (id, name, start_date, end_date, time_zone, guest_chat_end, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      't1',
      'Golden Hour',
      '2027-01-27',
      '2027-01-30',
      'America/Los_Angeles',
      '2027-02-10',
      'u-owner',
      now,
      now,
    );

    db.prepare(
      `INSERT INTO trip_guests (trip_id, user_id, added_by, added_at) VALUES (?, ?, ?, ?)`,
    ).run('t1', 'u-former', 'u-owner', now);

    const insertInvite = db.prepare(
      `INSERT INTO invites (id, token_hash, kind, trip_id, created_by, created_at, expires_at, used_at, used_by, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insertInvite.run(
      'inv-pending-guest',
      'h1',
      'guest',
      't1',
      'u-owner',
      now,
      now + 86_400_000,
      null,
      null,
      null,
    );
    insertInvite.run(
      'inv-used-guest',
      'h2',
      'guest',
      't1',
      'u-owner',
      now,
      now + 86_400_000,
      now + 1000,
      'u-former',
      null,
    );
    insertInvite.run(
      'inv-pending-member',
      'h3',
      'member',
      null,
      'u-owner',
      now,
      now + 86_400_000,
      null,
      null,
      null,
    );

    migrate(db);

    expect(db.pragma('user_version', { simple: true })).toBe(16);
    expect(db.prepare('SELECT kind FROM users WHERE id = ?').get('u-former')).toEqual({
      kind: 'member',
    });

    const pendingGuest = db
      .prepare('SELECT trip_id, revoked_at FROM invites WHERE id = ?')
      .get('inv-pending-guest') as { trip_id: string | null; revoked_at: number | null };
    expect(pendingGuest.trip_id).toBeNull();
    expect(typeof pendingGuest.revoked_at).toBe('number');

    const usedGuest = db
      .prepare('SELECT trip_id, used_at, revoked_at FROM invites WHERE id = ?')
      .get('inv-used-guest') as {
      trip_id: string | null;
      used_at: number | null;
      revoked_at: number | null;
    };
    expect(usedGuest).toEqual({ trip_id: null, used_at: now + 1000, revoked_at: null });

    const pendingMember = db
      .prepare('SELECT revoked_at FROM invites WHERE id = ?')
      .get('inv-pending-member') as { revoked_at: number | null };
    expect(pendingMember.revoked_at).toBeNull();

    expect(db.prepare('SELECT guest_chat_end FROM trips WHERE id = ?').get('t1')).toEqual({
      guest_chat_end: null,
    });
    expect(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'trip_guests'")
        .get(),
    ).toBeUndefined();

    db.close();
  });
});
