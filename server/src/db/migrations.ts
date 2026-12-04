/**
 * Database migrations, applied in order at startup (PRAGMA user_version tracks progress).
 * Never edit a released migration; add a new one. Times are milliseconds since 1970 (UTC).
 */
export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const migrations: Migration[] = [
  {
    version: 1,
    name: 'accounts',
    sql: /* sql */ `
      CREATE TABLE app_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) STRICT;

      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL COLLATE NOCASE UNIQUE,
        first_name TEXT NOT NULL,
        last_name TEXT NOT NULL DEFAULT '',
        nickname TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('member', 'guest')),
        is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
        is_owner INTEGER NOT NULL DEFAULT 0 CHECK (is_owner IN (0, 1)),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed', 'left')),
        color TEXT NOT NULL,
        avatar_file_id TEXT,
        pay_handles TEXT NOT NULL DEFAULT '{}',
        password_hash TEXT,
        password_set_at INTEGER,
        onboarding_step TEXT NOT NULL DEFAULT 'profile',
        appearance TEXT NOT NULL DEFAULT 'system',
        lock_screen_preview TEXT NOT NULL DEFAULT 'full',
        invited_by TEXT REFERENCES users(id),
        created_at INTEGER NOT NULL,
        status_changed_at INTEGER,
        status_changed_by TEXT REFERENCES users(id)
      ) STRICT;
      CREATE UNIQUE INDEX users_one_owner ON users(is_owner) WHERE is_owner = 1;

      -- Anyone in the group can change anyone's nickname; every change is kept.
      CREATE TABLE nickname_changes (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id),
        old_nickname TEXT,
        new_nickname TEXT NOT NULL,
        changed_by TEXT REFERENCES users(id),
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX nickname_changes_user ON nickname_changes(user_id, created_at);

      CREATE TABLE passkeys (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id),
        public_key BLOB NOT NULL,
        counter INTEGER NOT NULL DEFAULT 0,
        transports TEXT NOT NULL DEFAULT '[]',
        device_type TEXT NOT NULL,
        backed_up INTEGER NOT NULL DEFAULT 0,
        rp_id TEXT NOT NULL,
        aaguid TEXT,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER
      ) STRICT;
      CREATE INDEX passkeys_user ON passkeys(user_id);

      -- Sessions are looked up by a SHA-256 fingerprint of the cookie; the cookie itself isn't stored.
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id),
        auth_method TEXT NOT NULL,
        device_label TEXT NOT NULL,
        device_hash TEXT,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        reauth_at INTEGER NOT NULL,
        needs_credential INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE INDEX sessions_user ON sessions(user_id);
      CREATE INDEX sessions_expiry ON sessions(expires_at);

      -- Devices a person has signed in on, to alert them about new ones.
      CREATE TABLE known_devices (
        user_id TEXT NOT NULL REFERENCES users(id),
        device_hash TEXT NOT NULL,
        label TEXT NOT NULL,
        first_seen_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, device_hash)
      ) STRICT;

      -- Single-use invite links. Only an HMAC fingerprint of the link's token is stored.
      CREATE TABLE invites (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL CHECK (kind IN ('member', 'guest')),
        trip_id TEXT,
        created_by TEXT NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER,
        used_by TEXT REFERENCES users(id),
        revoked_at INTEGER,
        revoked_by TEXT REFERENCES users(id)
      ) STRICT;
      CREATE INDEX invites_created ON invites(created_at);

      -- One-time recovery codes an admin hands over privately (24 hours, one use).
      CREATE TABLE recovery_codes (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id),
        code_hash TEXT NOT NULL,
        created_by TEXT NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        used_at INTEGER,
        revoked_at INTEGER
      ) STRICT;
      CREATE INDEX recovery_codes_user ON recovery_codes(user_id);

      -- Passkey ceremonies in progress (a few minutes each, single use).
      CREATE TABLE webauthn_challenges (
        id TEXT PRIMARY KEY,
        challenge TEXT NOT NULL,
        purpose TEXT NOT NULL,
        user_id TEXT,
        session_id TEXT,
        data TEXT NOT NULL DEFAULT '{}',
        rp_id TEXT NOT NULL,
        origin TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      ) STRICT;

      -- Addresses blocked automatically (scans, repeated failed sign-ins) or by an admin.
      CREATE TABLE blocked_addresses (
        address TEXT PRIMARY KEY,
        reason TEXT NOT NULL,
        blocked_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        strikes INTEGER NOT NULL DEFAULT 1
      ) STRICT;

      CREATE TABLE security_events (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        user_id TEXT REFERENCES users(id),
        actor_id TEXT REFERENCES users(id),
        address TEXT,
        data TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX security_events_time ON security_events(created_at);

      -- In-app alerts (also pushed when the person has notifications on).
      CREATE TABLE notifications (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id),
        type TEXT NOT NULL,
        data TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        read_at INTEGER
      ) STRICT;
      CREATE INDEX notifications_user ON notifications(user_id, created_at);
    `,
  },
  {
    version: 2,
    name: 'push',
    sql: /* sql */ `
      -- Which notification types each person has on ({"chat": false} = chat muted).
      ALTER TABLE users ADD COLUMN notify TEXT NOT NULL DEFAULT '{}';

      -- Web Push subscriptions, one per signed-in browser. Signing out removes it.
      CREATE TABLE push_subscriptions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id),
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        -- The address it was made on (push is tied to it, like passkeys).
        origin TEXT NOT NULL,
        device_label TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_sent_at INTEGER,
        failures INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE INDEX push_subscriptions_user ON push_subscriptions(user_id);
      CREATE INDEX push_subscriptions_session ON push_subscriptions(session_id);
    `,
  },
];
