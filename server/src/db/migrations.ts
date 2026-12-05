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
  {
    version: 3,
    name: 'trips',
    sql: /* sql */ `
      -- Stored files (trip covers for now; Media later). Each file is encrypted with its own
      -- key, which is kept here wrapped by the files key. The bytes live in DATA_DIR/files.
      CREATE TABLE files (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        wrapped_key BLOB NOT NULL,
        created_by TEXT REFERENCES users(id),
        created_at INTEGER NOT NULL
      ) STRICT;

      -- Dates are camp-local calendar dates (YYYY-MM-DD). No campsite is stored: only the
      -- closest paved-road off-ramp.
      CREATE TABLE trips (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        offramp_name TEXT,
        offramp_lat REAL,
        offramp_lon REAL,
        -- Camp's time zone, from the weather service once the off-ramp is set.
        time_zone TEXT,
        cover_file_id TEXT REFERENCES files(id),
        accent TEXT,
        created_by TEXT NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX trips_start ON trips(start_date);

      CREATE TABLE trip_organizers (
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id),
        added_by TEXT REFERENCES users(id),
        added_at INTEGER NOT NULL,
        PRIMARY KEY (trip_id, user_id)
      ) STRICT;

      -- Going or not going. first_at is when they first answered (used for uneven splits).
      CREATE TABLE rsvps (
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id),
        status TEXT NOT NULL CHECK (status IN ('going', 'not_going')),
        first_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        updated_by TEXT REFERENCES users(id),
        PRIMARY KEY (trip_id, user_id)
      ) STRICT;
      CREATE INDEX rsvps_user ON rsvps(user_id);

      -- Guests belong to trips: from their guest invite, or added by an admin later.
      CREATE TABLE trip_guests (
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id),
        added_by TEXT REFERENCES users(id),
        added_at INTEGER NOT NULL,
        PRIMARY KEY (trip_id, user_id)
      ) STRICT;
      CREATE INDEX trip_guests_user ON trip_guests(user_id);

      -- Every change to a trip's details, kept for good.
      CREATE TABLE trip_edits (
        id TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        actor_id TEXT REFERENCES users(id),
        changes TEXT NOT NULL,
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX trip_edits_trip ON trip_edits(trip_id, created_at);

      -- Reminders and nudges already sent, so each goes out once.
      CREATE TABLE trip_reminders_sent (
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        user_id TEXT NOT NULL,
        sent_at INTEGER NOT NULL,
        PRIMARY KEY (trip_id, kind, user_id)
      ) STRICT;

      -- Answers from the weather service, so screens load fast and work when it's down.
      CREATE TABLE weather_cache (
        key TEXT PRIMARY KEY,
        fetched_at INTEGER NOT NULL,
        body TEXT NOT NULL
      ) STRICT;

      -- National Weather Service alerts for camp. An update or upgrade of an alert is a new
      -- alert that refers to the old one; chain_id follows them, so a hidden alert stays
      -- hidden through updates and comes back when its level goes up.
      CREATE TABLE weather_alerts (
        id TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        chain_id TEXT NOT NULL,
        event TEXT NOT NULL,
        severity TEXT NOT NULL,
        headline TEXT NOT NULL,
        description TEXT NOT NULL,
        instruction TEXT NOT NULL,
        onset INTEGER,
        ends INTEGER,
        level INTEGER NOT NULL,
        first_seen_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        ended_at INTEGER,
        pushed_at INTEGER
      ) STRICT;
      CREATE INDEX weather_alerts_trip ON weather_alerts(trip_id, ended_at);

      CREATE TABLE alert_dismissals (
        user_id TEXT NOT NULL REFERENCES users(id),
        chain_id TEXT NOT NULL,
        level INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, chain_id)
      ) STRICT;

      -- The built-in job queue: recurring jobs by name, with when each runs next.
      CREATE TABLE jobs (
        name TEXT PRIMARY KEY,
        next_run_at INTEGER NOT NULL,
        last_run_at INTEGER,
        last_ok_at INTEGER,
        last_error TEXT,
        failures INTEGER NOT NULL DEFAULT 0
      ) STRICT;
    `,
  },
  {
    version: 4,
    name: 'money',
    sql: /* sql */ `
      -- Money pools (requirements §6). Amounts are whole cents (USD). A pool belongs to a trip.
      -- mode: pledge any amount, even split among everyone going, or opt-in split.
      -- status: open until the collector marks it bought ("already bought" pools start bought).
      CREATE TABLE pools (
        id TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('pledge', 'even', 'optin')),
        status TEXT NOT NULL CHECK (status IN ('open', 'bought')),
        goal_cents INTEGER NOT NULL,
        final_cents INTEGER,
        bought_at INTEGER,
        bought_by TEXT REFERENCES users(id),
        -- Optional camp-local dates (YYYY-MM-DD).
        pay_by TEXT,
        buy_on TEXT,
        notes TEXT NOT NULL DEFAULT '',
        link TEXT,
        -- The itemized list: JSON [{ name, qty, unitCents }].
        items TEXT NOT NULL DEFAULT '[]',
        collector_id TEXT NOT NULL REFERENCES users(id),
        receipt_file_id TEXT REFERENCES files(id),
        created_by TEXT NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        -- Deleted pools sit in the trash for 30 days, then they're erased.
        deleted_at INTEGER,
        deleted_by TEXT REFERENCES users(id)
      ) STRICT;
      CREATE INDEX pools_trip ON pools(trip_id, created_at);

      CREATE TABLE pool_photos (
        pool_id TEXT NOT NULL REFERENCES pools(id) ON DELETE CASCADE,
        file_id TEXT NOT NULL REFERENCES files(id),
        added_by TEXT REFERENCES users(id),
        added_at INTEGER NOT NULL,
        PRIMARY KEY (pool_id, file_id)
      ) STRICT;

      -- Pledges (pledge pools: pledge_cents) and opt-ins (opt-in pools: pledge_cents is NULL).
      -- Even splits need no rows: everyone going shares them.
      CREATE TABLE pool_members (
        pool_id TEXT NOT NULL REFERENCES pools(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id),
        pledge_cents INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (pool_id, user_id)
      ) STRICT;

      CREATE TABLE pool_comments (
        id TEXT PRIMARY KEY,
        pool_id TEXT NOT NULL REFERENCES pools(id) ON DELETE CASCADE,
        author_id TEXT NOT NULL REFERENCES users(id),
        body TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        deleted_at INTEGER,
        deleted_by TEXT REFERENCES users(id)
      ) STRICT;
      CREATE INDEX pool_comments_pool ON pool_comments(pool_id, created_at);

      -- "I paid": a payer sends money to a recipient, counted toward one person's share (pay) or
      -- a collector pays back an overpayment (refund). It counts once the recipient taps Got it.
      CREATE TABLE payments (
        id TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('pay', 'refund')),
        payer_id TEXT NOT NULL REFERENCES users(id),
        recipient_id TEXT NOT NULL REFERENCES users(id),
        for_user_id TEXT NOT NULL REFERENCES users(id),
        cents INTEGER NOT NULL,
        app TEXT,
        status TEXT NOT NULL CHECK (status IN ('waiting', 'confirmed', 'disputed', 'cancelled')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        confirmed_at INTEGER,
        -- When the recipient was reminded to confirm it.
        nudged_at INTEGER
      ) STRICT;
      CREATE INDEX payments_trip ON payments(trip_id, status);
      CREATE INDEX payments_recipient ON payments(recipient_id, status);

      -- Which pools a payment covers, and how much of it each.
      CREATE TABLE payment_parts (
        payment_id TEXT NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
        pool_id TEXT NOT NULL REFERENCES pools(id) ON DELETE CASCADE,
        cents INTEGER NOT NULL,
        PRIMARY KEY (payment_id, pool_id)
      ) STRICT;
      CREATE INDEX payment_parts_pool ON payment_parts(pool_id);

      -- A collector forgiving (part of) a debt, or someone letting the collector keep a refund.
      CREATE TABLE pool_adjustments (
        id TEXT PRIMARY KEY,
        pool_id TEXT NOT NULL REFERENCES pools(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id),
        kind TEXT NOT NULL CHECK (kind IN ('forgive', 'waive')),
        cents INTEGER NOT NULL,
        by_id TEXT NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX pool_adjustments_pool ON pool_adjustments(pool_id);

      -- The change history, visible to everyone on the trip (visible_to, a JSON list of user
      -- IDs, limits the few private entries such as "Didn't get it").
      CREATE TABLE money_events (
        id TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        pool_id TEXT REFERENCES pools(id) ON DELETE SET NULL,
        pool_name TEXT,
        payment_id TEXT,
        actor_id TEXT REFERENCES users(id),
        type TEXT NOT NULL,
        data TEXT NOT NULL DEFAULT '{}',
        visible_to TEXT,
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX money_events_trip ON money_events(trip_id, created_at);
      CREATE INDEX money_events_pool ON money_events(pool_id, created_at);

      -- Money reminders already sent: once-only ones by key, repeating ones by when.
      CREATE TABLE money_reminders (
        key TEXT NOT NULL,
        user_id TEXT NOT NULL,
        sent_at INTEGER NOT NULL,
        PRIMARY KEY (key, user_id)
      ) STRICT;
    `,
  },
];
