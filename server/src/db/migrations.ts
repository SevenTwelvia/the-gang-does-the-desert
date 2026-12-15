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
      -- a collector pays back an overpayment (refund). It counts once the recipient taps Received.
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
      -- IDs, limits the few private entries such as "Not received").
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
  {
    version: 5,
    name: 'chat',
    sql: /* sql */ `
      -- Guests see the chat from when they RSVP'd going (requirements §3).
      ALTER TABLE rsvps ADD COLUMN going_at INTEGER;
      UPDATE rsvps SET going_at = updated_at WHERE status = 'going';
      -- The guest chat window's last day (YYYY-MM-DD, camp time). NULL: a week after the trip.
      ALTER TABLE trips ADD COLUMN guest_chat_end TEXT;

      -- One group chat (requirements §8). seq is arrival order (unread counts, catching up);
      -- written_at is where it sits (late messages go back where they were written).
      -- rev changes whenever anything about the message changes (edits, reactions, votes,
      -- pins, processing), so open apps fetch only what changed.
      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        seq INTEGER NOT NULL UNIQUE,
        rev INTEGER NOT NULL,
        client_id TEXT,
        -- NULL for automatic posts.
        author_id TEXT REFERENCES users(id),
        kind TEXT NOT NULL CHECK (kind IN ('text', 'media', 'voice', 'gif', 'sticker', 'poll', 'location', 'system')),
        body TEXT NOT NULL DEFAULT '',
        -- Kind-specific details (JSON): gif, sticker id, poll question and options, voice
        -- length, peaks and transcript, the automatic post's details, mentions, link preview.
        data TEXT NOT NULL DEFAULT '{}',
        reply_to TEXT REFERENCES messages(id),
        thread_id TEXT REFERENCES messages(id),
        -- Thread replies show only in their thread unless also sent to the chat.
        in_chat INTEGER NOT NULL DEFAULT 1 CHECK (in_chat IN (0, 1)),
        -- Automatic posts about one trip (guests see them only if they can see that trip).
        trip_id TEXT REFERENCES trips(id) ON DELETE SET NULL,
        written_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        edited_at INTEGER,
        -- Unsent by the writer ('unsent') or removed by an admin ('removed'): 30-day trash.
        deleted TEXT CHECK (deleted IN ('unsent', 'removed')),
        deleted_at INTEGER,
        deleted_by TEXT REFERENCES users(id),
        -- Set once the trash is emptied: the text and files are gone for good.
        erased_at INTEGER
      ) STRICT;
      CREATE UNIQUE INDEX messages_client ON messages(author_id, client_id) WHERE client_id IS NOT NULL;
      CREATE INDEX messages_place ON messages(written_at, seq);
      CREATE INDEX messages_rev ON messages(rev);
      CREATE INDEX messages_thread ON messages(thread_id, written_at);

      -- Stored files a message uses (photos, videos and posters, voice notes, link preview
      -- pictures), so a file is served only to people who can see the message.
      CREATE TABLE message_files (
        file_id TEXT PRIMARY KEY REFERENCES files(id),
        message_id TEXT NOT NULL REFERENCES messages(id),
        role TEXT NOT NULL CHECK (role IN ('photo', 'video', 'poster', 'voice', 'preview')),
        attachment_id TEXT
      ) STRICT;
      CREATE INDEX message_files_message ON message_files(message_id);

      -- Photos and videos in a message, in order. A video waits for conversion (status).
      CREATE TABLE message_attachments (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL REFERENCES messages(id),
        position INTEGER NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('photo', 'video')),
        status TEXT NOT NULL CHECK (status IN ('ready', 'processing', 'failed')),
        -- The upload still to be converted (videos), then the finished files.
        source_file_id TEXT REFERENCES files(id),
        file_id TEXT REFERENCES files(id),
        poster_file_id TEXT REFERENCES files(id),
        width INTEGER,
        height INTEGER,
        duration_ms INTEGER,
        caption TEXT NOT NULL DEFAULT '',
        add_to_media INTEGER NOT NULL DEFAULT 0,
        tries INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE INDEX message_attachments_message ON message_attachments(message_id, position);

      CREATE TABLE message_reactions (
        message_id TEXT NOT NULL REFERENCES messages(id),
        user_id TEXT NOT NULL REFERENCES users(id),
        emoji TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (message_id, user_id, emoji)
      ) STRICT;

      CREATE TABLE poll_votes (
        message_id TEXT NOT NULL REFERENCES messages(id),
        user_id TEXT NOT NULL REFERENCES users(id),
        option_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (message_id, user_id)
      ) STRICT;

      -- Anyone can pin; the 3 newest rotate in the banner.
      CREATE TABLE message_pins (
        message_id TEXT PRIMARY KEY REFERENCES messages(id),
        pinned_by TEXT REFERENCES users(id),
        pinned_at INTEGER NOT NULL
      ) STRICT;

      -- Private bookmarks.
      CREATE TABLE message_bookmarks (
        user_id TEXT NOT NULL REFERENCES users(id),
        message_id TEXT NOT NULL REFERENCES messages(id),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, message_id)
      ) STRICT;

      -- How far each person has read (read receipts and unread counts), and their chat mute.
      -- muted_until: ms, or -1 for good; NULL when not muted.
      CREATE TABLE chat_members (
        user_id TEXT PRIMARY KEY REFERENCES users(id),
        last_read_seq INTEGER NOT NULL DEFAULT 0,
        read_at INTEGER,
        muted_until INTEGER,
        mentions_only INTEGER NOT NULL DEFAULT 0
      ) STRICT;

      -- Live location: the sharer's last position, erased when sharing ends.
      CREATE TABLE live_locations (
        message_id TEXT PRIMARY KEY REFERENCES messages(id),
        user_id TEXT NOT NULL REFERENCES users(id),
        lat REAL,
        lon REAL,
        accuracy_m REAL,
        started_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        -- NULL: until stopped.
        ends_at INTEGER,
        stopped_at INTEGER
      ) STRICT;

      -- Link previews fetched by the server, shared by every message with the same link.
      CREATE TABLE link_previews (
        url TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK (status IN ('pending', 'ready', 'none')),
        site TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        image_file_id TEXT REFERENCES files(id),
        fetched_at INTEGER NOT NULL
      ) STRICT;

      -- Custom emoji, stickers and house GIFs: any member adds, admins (or whoever added it)
      -- remove. Removed ones stay readable in old messages.
      CREATE TABLE chat_assets (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('emoji', 'sticker', 'gif')),
        name TEXT NOT NULL,
        file_id TEXT NOT NULL REFERENCES files(id),
        mime TEXT NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        added_by TEXT REFERENCES users(id),
        added_at INTEGER NOT NULL,
        removed_at INTEGER,
        removed_by TEXT REFERENCES users(id)
      ) STRICT;
      CREATE UNIQUE INDEX chat_assets_emoji ON chat_assets(name) WHERE kind = 'emoji' AND removed_at IS NULL;

      -- Resumable uploads in progress. The file is written encrypted as pieces arrive.
      CREATE TABLE uploads (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id),
        purpose TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        received INTEGER NOT NULL DEFAULT 0,
        file_id TEXT NOT NULL,
        -- The file's key (wrapped) and nonce prefix, until it's finished.
        wrapped_key BLOB NOT NULL,
        nonce_prefix BLOB NOT NULL,
        width INTEGER,
        height INTEGER,
        duration_ms INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        done_at INTEGER,
        -- Set once a message uses it.
        used_at INTEGER
      ) STRICT;
      CREATE INDEX uploads_user ON uploads(user_id);

      -- Search inside the encrypted database (requirements §4): text, transcripts, GIF titles.
      CREATE VIRTUAL TABLE chat_search USING fts5(
        text,
        message_id UNINDEXED,
        source UNINDEXED,
        tokenize = 'unicode61 remove_diacritics 2'
      );

      -- Automatic posts already made (countdown, reminders), each once.
      CREATE TABLE chat_posts_sent (
        key TEXT PRIMARY KEY,
        sent_at INTEGER NOT NULL
      ) STRICT;
    `,
  },
  {
    version: 6,
    name: 'chat-about-trip',
    sql: /* sql */ `
      -- Which trip an automatic post is about, kept after the trip is deleted (trip_id is
      -- cleared then), so guests who couldn't see that trip never see its posts (§12).
      ALTER TABLE messages ADD COLUMN about_trip TEXT;
      UPDATE messages SET about_trip = trip_id WHERE trip_id IS NOT NULL;
    `,
  },
  {
    version: 7,
    name: 'media',
    sql: /* sql */ `
      -- Media (requirements §7; design/briefs/MEDIA-BUILD.md). One row per photo or video in a
      -- trip's Media: uploaded full quality (source 'upload', the original kept), or a chat
      -- photo or video sent with "Also add to Media" (source 'chat', showing the message's own
      -- files). taken_at orders the timeline (capture time, else the file's time, else upload).
      CREATE TABLE media_items (
        id TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL REFERENCES trips(id),
        uploader_id TEXT NOT NULL REFERENCES users(id),
        type TEXT NOT NULL CHECK (type IN ('photo', 'video')),
        source TEXT NOT NULL CHECK (source IN ('upload', 'chat')),
        message_id TEXT REFERENCES messages(id),
        attachment_id TEXT,
        upload_id TEXT,
        -- processing until the thumbnails (and a video's streams) are made; duplicate: the same
        -- bytes were already in this trip (the item and its upload are then dropped).
        status TEXT NOT NULL CHECK (status IN ('processing', 'ready', 'failed', 'duplicate')),
        duplicate_of TEXT REFERENCES media_items(id),
        tries INTEGER NOT NULL DEFAULT 0,
        original_file_id TEXT REFERENCES files(id),
        original_name TEXT NOT NULL DEFAULT '',
        original_mime TEXT NOT NULL DEFAULT '',
        original_size INTEGER NOT NULL DEFAULT 0,
        -- SHA-256 of the original (hex), for "already uploaded by …".
        sha256 TEXT,
        -- As shown (rotation applied).
        width INTEGER,
        height INTEGER,
        duration_ms INTEGER,
        -- A photo's average colour (#rrggbb): the trip's accent when it's the cover.
        accent TEXT,
        taken_at INTEGER NOT NULL,
        taken_source TEXT NOT NULL CHECK (taken_source IN ('camera', 'file', 'upload', 'chat')),
        -- The phone's File.lastModified, a hint when the photo itself has no date.
        client_modified_at INTEGER,
        caption TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        -- When it first became ready: the Media badge and the daily digest count from here.
        ready_at INTEGER,
        updated_at INTEGER NOT NULL,
        -- Hidden: only the uploader and admins still see it.
        hidden_at INTEGER,
        hidden_by TEXT REFERENCES users(id),
        -- Deleted: the 30-day trash, then erased (the row and its own files go).
        deleted_at INTEGER,
        deleted_by TEXT REFERENCES users(id)
      ) STRICT;
      CREATE INDEX media_trip ON media_items(trip_id, taken_at);
      CREATE INDEX media_ready ON media_items(ready_at);
      CREATE INDEX media_hash ON media_items(trip_id, sha256);
      CREATE INDEX media_uploader ON media_items(uploader_id);
      CREATE UNIQUE INDEX media_upload ON media_items(upload_id) WHERE upload_id IS NOT NULL;
      CREATE UNIQUE INDEX media_chat ON media_items(attachment_id) WHERE attachment_id IS NOT NULL;

      -- Stored files an item shows, so a file is served to people who can see the item.
      -- owned = 1: Media's own (erased with the item); 0: a chat message's file (the chat's).
      CREATE TABLE media_files (
        file_id TEXT NOT NULL REFERENCES files(id),
        media_id TEXT NOT NULL REFERENCES media_items(id),
        role TEXT NOT NULL CHECK (role IN ('original', 'thumb', 'display', 'poster', 'video', 'rendition')),
        owned INTEGER NOT NULL CHECK (owned IN (0, 1)),
        PRIMARY KEY (file_id, media_id)
      ) STRICT;
      CREATE INDEX media_files_media ON media_files(media_id);

      -- A video's HLS streams: one fMP4 file per size (init and segments, by byte range) and
      -- its playlist, with {{FILE}} where the file's address goes.
      CREATE TABLE media_renditions (
        media_id TEXT NOT NULL REFERENCES media_items(id),
        -- The short side: 360, 720 or 1080.
        label INTEGER NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        bandwidth INTEGER NOT NULL,
        codecs TEXT NOT NULL,
        file_id TEXT NOT NULL REFERENCES files(id),
        playlist TEXT NOT NULL,
        PRIMARY KEY (media_id, label)
      ) STRICT;

      -- People in a photo or video.
      CREATE TABLE media_tags (
        media_id TEXT NOT NULL REFERENCES media_items(id),
        user_id TEXT NOT NULL REFERENCES users(id),
        tagged_by TEXT REFERENCES users(id),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (media_id, user_id)
      ) STRICT;
      CREATE INDEX media_tags_user ON media_tags(user_id);

      -- Hashtags, stored without the # and in lower case.
      CREATE TABLE media_hashtags (
        media_id TEXT NOT NULL REFERENCES media_items(id),
        tag TEXT NOT NULL,
        PRIMARY KEY (media_id, tag)
      ) STRICT;
      CREATE INDEX media_hashtags_tag ON media_hashtags(tag);

      -- Favorites (a star) build the Best of album.
      CREATE TABLE media_favorites (
        media_id TEXT NOT NULL REFERENCES media_items(id),
        user_id TEXT NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (media_id, user_id)
      ) STRICT;

      CREATE TABLE media_reactions (
        media_id TEXT NOT NULL REFERENCES media_items(id),
        user_id TEXT NOT NULL REFERENCES users(id),
        emoji TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (media_id, user_id, emoji)
      ) STRICT;

      CREATE TABLE media_comments (
        id TEXT PRIMARY KEY,
        media_id TEXT NOT NULL REFERENCES media_items(id),
        author_id TEXT NOT NULL REFERENCES users(id),
        body TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        -- Deleted comments can be restored (Undo) and are erased after 30 days.
        deleted_at INTEGER,
        deleted_by TEXT REFERENCES users(id)
      ) STRICT;
      CREATE INDEX media_comments_item ON media_comments(media_id, created_at);

      -- Private take-down requests, seen only by the requester, the uploader and admins.
      CREATE TABLE media_takedowns (
        id TEXT PRIMARY KEY,
        media_id TEXT NOT NULL REFERENCES media_items(id),
        requester_id TEXT NOT NULL REFERENCES users(id),
        reason TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        resolved_at INTEGER,
        resolved_by TEXT REFERENCES users(id),
        outcome TEXT CHECK (outcome IN ('hidden', 'deleted', 'kept'))
      ) STRICT;
      CREATE INDEX media_takedowns_item ON media_takedowns(media_id);
      CREATE UNIQUE INDEX media_takedowns_open ON media_takedowns(media_id, requester_id) WHERE resolved_at IS NULL;

      -- When each person last opened Media (the badge counts what's ready since) and got the
      -- daily digest. No row: since they joined.
      CREATE TABLE media_members (
        user_id TEXT PRIMARY KEY REFERENCES users(id),
        seen_at INTEGER NOT NULL DEFAULT 0,
        digest_at INTEGER
      ) STRICT;

      -- Media uploads name their trip and keep the file's name (for downloads).
      ALTER TABLE uploads ADD COLUMN trip_id TEXT;
      ALTER TABLE uploads ADD COLUMN name TEXT;

      -- A cover picked from Media (it can't be deleted while it's the cover).
      ALTER TABLE trips ADD COLUMN cover_media_id TEXT;

      -- Search (requirements §4): captions, hashtags and the names of people tagged.
      CREATE VIRTUAL TABLE media_search USING fts5(
        text,
        media_id UNINDEXED,
        tokenize = 'unicode61 remove_diacritics 2'
      );
    `,
  },
  {
    version: 8,
    name: 'media-tag-alerts',
    sql: /* sql */ `
      -- Who has had their tag alert for an item (one per person per item, §12), kept with the
      -- item: read alerts are pruned after 180 days, so they can't say who was told.
      CREATE TABLE media_tag_alerts (
        media_id TEXT NOT NULL REFERENCES media_items(id),
        user_id TEXT NOT NULL,
        PRIMARY KEY (media_id, user_id)
      ) STRICT, WITHOUT ROWID;
      INSERT OR IGNORE INTO media_tag_alerts (media_id, user_id)
        SELECT json_extract(data, '$.mediaId'), user_id FROM notifications
        WHERE type = 'media_tagged'
          AND json_extract(data, '$.mediaId') IN (SELECT id FROM media_items);
    `,
  },
  {
    version: 9,
    name: 'media-strip-location',
    sql: /* sql */ `
      -- GPS location is removed on upload (requirements §7): when each original was rewritten
      -- without it, so a retried job doesn't do it twice (sha256 stays the uploaded file's).
      ALTER TABLE media_items ADD COLUMN location_stripped_at INTEGER;
    `,
  },
  {
    version: 10,
    name: 'prizes',
    sql: /* sql */ `
      -- Prizes: the Desert Olympics (requirements §9; design/briefs/PRIZES-BUILD.md). Everything
      -- belongs to a trip. Deleting a trip (only before it starts) deletes its prizes in code
      -- (prizes/repo.ts deleteTripPrizes), before the trip row.

      -- The close time organizers and admins moved (null: 10 PM camp time the night before the
      -- trip ends), and when the category list was finalized (suggestions closed).
      ALTER TABLE trips ADD COLUMN voting_closes_at INTEGER;
      ALTER TABLE trips ADD COLUMN prizes_finalized_at INTEGER;

      -- A trip's categories, in ceremony order. Copied from the trip before when a trip is
      -- created ("categories carry over"); copied_from keeps the earlier category (for "Again.
      -- Two years running" and the crown passing on).
      CREATE TABLE prize_categories (
        id TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL REFERENCES trips(id),
        position INTEGER NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        emoji TEXT NOT NULL,
        loser INTEGER NOT NULL DEFAULT 0,
        kinds TEXT NOT NULL DEFAULT 'any' CHECK (kinds IN ('any', 'people', 'media', 'message')),
        crown INTEGER NOT NULL DEFAULT 0,
        copied_from TEXT,
        created_by TEXT REFERENCES users(id),
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX prize_categories_trip ON prize_categories(trip_id, position);

      -- Suggestions for the list, with +1s. status: open, added (became category_id) or removed.
      CREATE TABLE prize_suggestions (
        id TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL REFERENCES trips(id),
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        emoji TEXT NOT NULL,
        created_by TEXT NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'added', 'removed')),
        category_id TEXT
      ) STRICT;
      CREATE INDEX prize_suggestions_trip ON prize_suggestions(trip_id, status);
      CREATE TABLE prize_suggestion_plus (
        suggestion_id TEXT NOT NULL REFERENCES prize_suggestions(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (suggestion_id, user_id)
      ) STRICT, WITHOUT ROWID;

      -- Nominees. kind person/team: prize_nominee_people; writein: name; media: media_id (its
      -- uploader is in prize_nominee_people); message: message_id with the text as it was when
      -- nominated (quote) and its writer in prize_nominee_people. A media item or message used
      -- here or as evidence is "in use" (can't be deleted, edited or unsent; requirements §4).
      CREATE TABLE prize_nominees (
        id TEXT PRIMARY KEY,
        category_id TEXT NOT NULL REFERENCES prize_categories(id),
        trip_id TEXT NOT NULL REFERENCES trips(id),
        kind TEXT NOT NULL CHECK (kind IN ('person', 'team', 'writein', 'media', 'message')),
        name TEXT NOT NULL DEFAULT '',
        for_text TEXT NOT NULL DEFAULT '',
        media_id TEXT REFERENCES media_items(id),
        message_id TEXT REFERENCES messages(id),
        quote TEXT NOT NULL DEFAULT '',
        -- The same person, team (sorted ids), write-in (lower case), item or message can't be
        -- nominated twice in one category.
        dedupe_key TEXT NOT NULL,
        created_by TEXT NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL,
        UNIQUE (category_id, dedupe_key)
      ) STRICT;
      CREATE INDEX prize_nominees_category ON prize_nominees(category_id, created_at);
      CREATE INDEX prize_nominees_media ON prize_nominees(media_id) WHERE media_id IS NOT NULL;
      CREATE INDEX prize_nominees_message ON prize_nominees(message_id) WHERE message_id IS NOT NULL;
      CREATE TABLE prize_nominee_people (
        nominee_id TEXT NOT NULL REFERENCES prize_nominees(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id),
        PRIMARY KEY (nominee_id, user_id)
      ) STRICT, WITHOUT ROWID;
      CREATE INDEX prize_nominee_people_user ON prize_nominee_people(user_id);

      -- Evidence on a nominee: a reason, a photo or video from the trip's Media, or a chat
      -- message (its text as it was when added, in body).
      CREATE TABLE prize_evidence (
        id TEXT PRIMARY KEY,
        nominee_id TEXT NOT NULL REFERENCES prize_nominees(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('reason', 'media', 'message')),
        body TEXT NOT NULL DEFAULT '',
        media_id TEXT REFERENCES media_items(id),
        message_id TEXT REFERENCES messages(id),
        created_by TEXT NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX prize_evidence_nominee ON prize_evidence(nominee_id, created_at);
      CREATE INDEX prize_evidence_media ON prize_evidence(media_id) WHERE media_id IS NOT NULL;
      CREATE INDEX prize_evidence_message ON prize_evidence(message_id) WHERE message_id IS NOT NULL;

      -- Ballots: one row per person per category; nominee_id null = skipped. Secret until the
      -- category is revealed at the ceremony (never sent before; the API checks).
      CREATE TABLE prize_votes (
        category_id TEXT NOT NULL REFERENCES prize_categories(id),
        user_id TEXT NOT NULL REFERENCES users(id),
        nominee_id TEXT REFERENCES prize_nominees(id),
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (category_id, user_id)
      ) STRICT, WITHOUT ROWID;
      CREATE INDEX prize_votes_user ON prize_votes(user_id);

      -- The ceremony: one per trip. position is the award (0-based, among categories with
      -- nominees, in list order) and stage drum, winner or ballots. done: every category is
      -- revealed (the ceremony finished, or an organizer revealed all).
      CREATE TABLE prize_ceremonies (
        trip_id TEXT PRIMARY KEY REFERENCES trips(id),
        status TEXT NOT NULL CHECK (status IN ('live', 'done')),
        host_id TEXT REFERENCES users(id),
        position INTEGER NOT NULL DEFAULT 0,
        stage TEXT NOT NULL DEFAULT 'drum' CHECK (stage IN ('drum', 'winner', 'ballots')),
        -- Categories revealed so far, in order (the step reached; back never hides one again).
        revealed TEXT NOT NULL DEFAULT '[]',
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        revealed_all INTEGER NOT NULL DEFAULT 0
      ) STRICT;

      -- TV codes and the TV's own sign-in (read-only, one trip's ceremony), stored as HMACs.
      CREATE TABLE prize_tv_codes (
        code_hash TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL REFERENCES trips(id),
        created_by TEXT NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE prize_tv_sessions (
        token_hash TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL REFERENCES trips(id),
        created_by TEXT NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      ) STRICT, WITHOUT ROWID;

      -- Prize reminders and alerts sent once (key: kind:trip:…).
      CREATE TABLE prize_sent (
        key TEXT PRIMARY KEY,
        sent_at INTEGER NOT NULL
      ) STRICT, WITHOUT ROWID;
    `,
  },
  {
    version: 11,
    name: 'prize-turnout',
    sql: /* sql */ `
      -- Who has voted or skipped on a trip ("6 of 14 have voted"). Kept apart from the ballots
      -- so removing a nominee (which clears its voters' ballots) never lowers the count: that
      -- would tell the remover someone had voted for it while ballots are secret (§9).
      CREATE TABLE prize_turnout (
        trip_id TEXT NOT NULL REFERENCES trips(id),
        user_id TEXT NOT NULL REFERENCES users(id),
        PRIMARY KEY (trip_id, user_id)
      ) STRICT, WITHOUT ROWID;
      INSERT OR IGNORE INTO prize_turnout (trip_id, user_id)
        SELECT c.trip_id, v.user_id FROM prize_votes v
        JOIN prize_categories c ON c.id = v.category_id;
    `,
  },
  {
    version: 12,
    name: 'money-recorded',
    sql: /* sql */ `
      -- A payment an admin recorded for someone (cash at camp, say): it counted at once, with no
      -- "I paid" from the payer and no Received from the collector.
      ALTER TABLE payments ADD COLUMN recorded_by TEXT REFERENCES users(id);
    `,
  },
  {
    version: 13,
    name: 'prize-categories-anything',
    sql: /* sql */ `
      -- Every category takes anything now (people, teams, write-ins, photos, chat messages).
      -- The column stays (with its default) so older rows and copies keep loading; nothing
      -- reads it.
      UPDATE prize_categories SET kinds = 'any';
    `,
  },
  {
    version: 14,
    name: 'remove-trip-organizers',
    sql: /* sql */ `
      -- Admins manage the app and trips; the separate per-trip organizer role is gone.
      DROP TABLE IF EXISTS trip_organizers;
      DELETE FROM notifications WHERE type = 'trip_organizer';
    `,
  },
  {
    version: 15,
    name: 'chat-titles',
    sql: /* sql */ `
      -- Optional shared title for a pinned message or thread root, and private per-user titles
      -- for bookmarks, to make browsing and searching easier.
      ALTER TABLE messages ADD COLUMN title TEXT;
      ALTER TABLE message_bookmarks ADD COLUMN title TEXT;
    `,
  },
  {
    version: 16,
    name: 'remove-guests',
    sql: /* sql */ `
      -- Everyone in the group is a member now; there are no guests.
      UPDATE users SET kind = 'member' WHERE kind = 'guest';
      UPDATE invites
        SET revoked_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
        WHERE kind = 'guest' AND used_at IS NULL AND revoked_at IS NULL;
      UPDATE invites SET trip_id = NULL WHERE trip_id IS NOT NULL;
      UPDATE trips SET guest_chat_end = NULL WHERE guest_chat_end IS NOT NULL;
      DROP TABLE IF EXISTS trip_guests;
    `,
  },
];
