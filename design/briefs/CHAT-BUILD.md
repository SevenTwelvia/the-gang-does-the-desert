# Build brief: milestone 4, Chat

What to build, the decisions behind it, the data formats and the API, so several people (or agents) can build pieces side by side and have them fit. The source of truth for *what* is `docs/requirements.md` (§8 Chat, plus the Chat rows of §3, §4, §12, §13 and §14a); this brief settles *how*. Read `docs/HANDOFF.md` ("Gotchas learned") and `docs/ARCHITECTURE.md` first.

The contract is already in the code: **`shared/src/chat.ts`** (types the server sends, limits, text rules), the chat schemas at the end of **`shared/src/schemas.ts`**, and migration 5 in **`server/src/db/migrations.ts`**. Build against them. If one is wrong, fix it and say so in your report (the orchestrator decides); don't quietly work around it.

Mockups (in `design/mockups/`, text dumps of the default state can be made with `design/tools/render_text.js`, copied to a `.cjs` file first): `Chat`, `Chat-Actions`, `Chat-Thread`, `Chat-Pins`, `Chat-Mute`, `Chat-GIF`, `Chat-Voice`, `Dark-Chat`, `Desktop-Chat`, `Search`, and the chat parts of `Home-During`, `Desktop-Home`, `Trip-Setup`, `Admin-Members`, `New-Pool`, `Nickname`, `Profile`, `Settings`. Read the `.dc.html` for layout and styling; follow the mockups' wording.

## Rules every piece follows

- **Repo gotchas** (HANDOFF): the web app imports `@dg/shared/client`, never zod; no inline styles or scripts (set styles from code through refs and CSSOM); npm install scripts are off; calendar dates are camp-time `YYYY-MM-DD` strings (`shared/src/dates.ts`); outside services only through `Outside`; segmented controls are clicked by their label in tests; balances come only from `poolMath()`.
- **Copy:** nickname first everywhere; the app's own words never use he/she ("Dusty changed Smokey's nickname…", "Mojave Mo's app is open"); plain, friendly, short.
- **Accessibility:** every control has a name; the message list is a `role="log"` region with each message an `article` labelled "<nickname>, <time>"; long-press has a visible alternative (a "More" button on desktop hover/focus, and the actions sheet on phones via long-press *or* a tap on the message's time line); type in `rem`; works at the largest text size (layout checks).
- **Density:** follow the mockups: compact bubbles, grouped by person and minute, day dividers ("Today · Fri, Jan 28").
- **Times** show in the viewer's local time (like the mockups' "11:40 AM"); dates with weekday. Day dividers by the viewer's local calendar day.

## Decisions (defaults, written into requirements §12 for the owner to veto)

**Who sees what**
- Members see the whole chat, all history. Guests see only their **windows**: for each trip they're a guest on and going to, from when they RSVP'd going (`rsvps.going_at`) to the end of the window's last day in camp time. The last day is `trips.guest_chat_end`, or a week after the trip ends (`GUEST_CHAT_DAYS_AFTER`). Admins move it in Trip setup.
- A message is in a guest's view if its `written_at` is inside one of their windows. Automatic posts about a trip (`messages.trip_id`) also need the guest to be able to see that trip (`canSeeTrip`).
- Guests post only while a window is open now. After it closes they keep reading what was in it (they keep their trips for good, §3) but can't post, react, vote or pin.
- Mentions and notifications only reach a guest for messages inside their window.
- People who left or were removed see nothing (their sessions are already gone).
- Members see a banner while any guest can see the chat now: "Jess (guest) can see the chat Jan 9 – Feb 6" (several: "Jess and Sam (guests) can see the chat…", dates per guest in the members panel). A guest sees "You can see the chat Jan 9 – Feb 6".
- "16 members + 1 guest": active members, plus guests whose window is open now.

**Messages**
- One message is text, or text plus photos/videos (up to 10), or one voice note, GIF, sticker, poll or live location (those without text). Replies quote any message (`replyTo`). Thread replies have `threadId` (always the thread's first message; replying inside a thread to a reply still uses the root) and show only in the thread unless "Also send to chat" (`alsoInChat`, `in_chat = 1`).
- **Late messages:** the phone stamps `writtenAt` when the person taps Send. The server keeps it (clamped to the last 7 days and not in the future, `clampWrittenAt`) and orders the chat by `written_at`, then `seq`. If it arrived `LATE_MS` (2 min) or more after it was written, it shows "Written offline at 12:58 PM · arrived 2:09 PM". Unread counts use arrival (`seq`), so a late message still counts as new. When a new message lands above what someone is looking at, they get a "1 earlier message arrived" chip that jumps to it.
- **Sending with no signal:** messages go into an outbox on the phone (IndexedDB, so photos and voice notes survive an app restart) with a `clientId`, show at once as "Sending…" (or "Waiting for signal" when offline), and retry by themselves: when the connection returns, when the app comes back to the front, and every 15 s while there's anything waiting. The server treats a repeated `clientId` from the same person as the same message (returns the existing one). Uploads in the outbox resume from where they stopped (`GET /api/uploads/:id`). A send the server refuses (400/403/413) stops retrying and shows "Couldn't send · Retry · Delete". The outbox is per signed-in person and cleared on sign-out.
- **Edit and unsend** anytime by the writer (text messages and captions only can be edited; anything can be unsent). Edits show "edited"; only the latest text is kept. Unsent messages show "Message deleted" (`deleted = 'unsent'`); admins' removals show "Removed by admin" (`'removed'`). Both go to the 30-day trash: the writer (unsent) or any admin (either) can restore within 30 days (Undo right after, and "Restore" from the message's actions while it shows the trace). After 30 days the hourly maintenance job erases the text, data, files, reactions, votes, pins, bookmarks and search entry (`erased_at`), leaving the trace.
- Unsending or removing a message also unpins it.
- **Formatting:** `*bold*`, `_italic_`, `~strike~`, `||spoiler||` (tap to reveal), links (auto-linked, open in a new tab with `rel="noopener noreferrer"`), `@mentions`, `:custom_emoji:`. `parseMessage()` in shared does all of it; never render HTML from message text.
- **Mentions:** the composer suggests people as you type `@` (nickname first, then real name in grey; "everyone" first). The phone sends the ids in `mentions`; the server keeps only ids of people who can see the message whose `@Nickname` appears in the text (`findMentions`), plus `@everyone` from the text.
- **Reactions:** the six quick ones and any emoji or custom `:shortcode:`; several per person allowed; tap a reaction to toggle yours; long-press (or right-click) a reaction to see who.
- **Polls:** one pick each, changeable until the creator closes it; counts only (nobody sees who picked what). 2–10 options.
- **Pins:** anyone (who can post) pins or unpins any message. The banner shows the 3 newest, one at a time ("Pinned · 1 of 3"; tapping the banner shows the next and scrolls to it; "All 4" opens the list). Pinning posts nothing.
- **Bookmarks:** private to each person; listed under Pins & bookmarks.
- **Read receipts:** each person's `last_read_seq`. Under your own newest message: "Seen by 9" (tap for the list). Always on. The app marks read up to the newest message it has shown while the chat is open and visible.
- **Typing:** the app sends `{type:'typing'}` on the live channel at most every 3 s while typing; others show "Sandy is typing…" (two: "Sandy and Chef are typing…", more: "Several people are typing…") for `TYPING_MS`. Thread typing shows in the thread only.
- **Unread badge** on the Chat tab: messages in the main chat the person can see, newer than their `last_read_seq`, not their own, not deleted. Automatic posts count. Thread-only replies don't count (they notify the people in the thread).
- **Opening the chat** jumps to the first unread message with a "New messages" line; "Jump to latest" shows when the newest message is out of view. With nothing unread it opens at the bottom. `/chat?m=<id>` opens at that message (from a push, a pin, a bookmark or search) and highlights it briefly.
- History loads 50 at a time as you scroll, always with pictures (no data saver).

**Notifications** (category `chat`; chat messages are pushed only, not stored as alerts, since the chat itself is their list)
- Every new chat message is pushed to everyone who can see it except the writer, unless: they turned Chat off in Settings, or muted the chat, or chose "Mentions only", or the chat is open on their screen right now (`viewing`). An `@mention` of them or `@everyone` breaks through all of those except being on screen.
- Thread replies (not also in the chat) notify only the thread's first writer and the people who replied in it, under the same mute rules.
- Push text: title "<nickname>", body the plain text (`plainText(parseMessage(…))`, spoilers hidden) or "Photo", "Video", "Voice note · 0:18", "GIF", "Sticker", "Poll: <question>", "Sharing live location"; `kind: 'message'`, `name: nickname`, url `/chat?m=<id>` (a thread-only reply: `/chat/thread/<threadId>?m=<id>`), tag `chat`. Mentions: title "<nickname> mentioned you".
- Edits, reactions, pins and votes notify nobody. Automatic posts don't push either (the money or trip alert behind them already did; "an automatic chat post replaces a duplicate push" §12).
- **Mute:** for 1 hour, 8 hours, until tomorrow (8 AM the next morning, the phone's local time, worked out on the phone), or until turned back on; and "Mentions only". Mutes live on the server (`chat_members`).

**Automatic posts** (`kind = 'system'`, no author, `data.system` holds the `SystemPost` with people as ids, resolved to `PersonLite` when loaded). `body` holds the plain-text sentence for search. Posted through one function, `postSystem(s, post, tripId | null)` in `server/src/chat/posts.ts`.
- Nickname changes: "Dusty changed Smokey's nickname to Smokey the Bear" (or "Smokey changed their nickname to …").
- Money: a new pool when "Post in chat" is on (it's on by default on New pool): "Big Mike started Firewood · $25 each · pay by Thu, Jan 20" / "… added Camp kitchen run (already bought, $186.40)"; a pool marked bought (with the final cost); collecting handed off; a confirmed payment ("Big Mike confirmed Dusty's $38.31 payment"; the payer sees "your"). Not posted: pledges, opt-ins, "Didn't get it" (private), forgiving, edits, deletes.
- Trips: a new trip ("2029 · Golden Hour is on: Jan 22 – 25. RSVP on Home"), name, dates or off-ramp changes, the "starts soon" reminder (2 days before), and a countdown at 6 AM camp time 30, 14, 7, 3 and 1 day(s) before, saying when the real forecast first covers every day of the trip ("10 days to go. The forecast now covers all 4 days"; a separate one-off countdown post on the morning it first does, if that isn't a countdown day).
- Prize alerts come with Prizes.
- Each post links to its screen (pool, trip, Home).

**Photos and videos**
- Photos are resized on the phone to 2,000 px on the long side (which also drops their location), up to 8 MB, JPEG/PNG/WebP, checked by their first bytes. They're ready at once.
- Videos upload as they are (up to 2 GB; bigger ones belong in Media), resumably. The server converts each one to an H.264/AAC MP4 (up to 1080p, `+faststart`, every metadata tag dropped, so no location) with a poster frame, on the job queue, one at a time, under `nice`. Until then the message shows "Processing…" with the phone's own preview; if conversion fails, "This video couldn't be converted". The upload itself is deleted once converted.
- "Also add to Media" (photos and videos): on by default during the current trip's dates (`addToMediaDefault`). Until Media exists it's only stored (`add_to_media`); Media will pick these up. The "Also in Media" label waits for Media.
- Files are served by `/api/files/:id` only to people who can see the message, with `Range` support for video and audio.

**Voice notes**
- Hold the mic to record, slide up to lock (then tap stop); on desktop, click to start (locked) and click stop. Up to 5:00, then it stops by itself. After stopping: listen before sending (play/scrub), Record again, Delete, Send. Recording uses `MediaRecorder` (WebM/Opus on Chrome and Android, MP4/AAC on iPhone); the phone computes `VOICE_PEAKS` bars for the waveform.
- The server converts it to AAC in MP4 (plays everywhere) and drops the upload. Then **Whisper** makes a transcript on the server (whisper.cpp's `whisper-cli`, English `small.en` model in the image; settings `WHISPER_BIN` and `WHISPER_MODEL`). No Whisper configured: transcripts are "unavailable" and the chat says nothing about them. Transcripts are shown to everyone, collapsed ("Show transcript"); the sender can delete theirs. They're searchable.
- Media tools run as child processes (`ffmpeg`, `whisper-cli`) on a private temporary copy in `DATA_DIR/tmp` (deleted after), with time limits, no network and a minimal environment.

**GIFs, stickers and custom emoji**
- GIPHY search goes **straight from the phone** to GIPHY (key in the `GIPHY_API_KEY` setting, sent to signed-in apps in `ChatState.giphy`), rating up to R, with "Powered by GIPHY". The CSP allows GIPHY's API (`connect-src`) and its pictures (`img-src`/`media-src` `https://*.giphy.com`). When GIPHY says the hourly limit is used up (429), the picker switches to House GIFs with "Search limit reached — showing House GIFs". With no key, only House shows.
- A GIPHY GIF in a message is stored as GIPHY's id, title, address and size (phones load it from GIPHY; it can't be saved here). If it's gone, a placeholder shows "GIF no longer available".
- **House GIFs** (MP4 up to 100 MB, GIF or WebP up to 25 MB; they load and play only while on screen), **stickers** (PNG/WebP/GIF, the phone resizes to 512 px, up to 1 MB) and **custom emoji** (`:shortcode:`, the phone resizes to 128 px, up to 256 KB) live on the NAS. Any member adds them; admins (or whoever added one) remove them. Removed ones vanish from the pickers but old messages keep showing them. Guests use them but don't add.
- The emoji picker: the quick six, a built-in set of common emoji grouped (Smileys, People, Nature, Food, Activities, Travel, Objects, Symbols; a few hundred, bundled, no fonts), the group's custom emoji, and stickers (tab).

**Link previews** (fetched by the server)
- The first link in a message gets a preview, fetched by the server through `Outside` (service `preview`), never by phones. Only `http(s)` on ports 80/443, to public addresses only (no private, loopback, link-local, CGNAT, multicast or reserved ranges, checked on the resolved address the request actually connects to, and after every redirect, up to 3), HTML only, the first 512 KB, 5 s. It reads `og:`/`twitter:` title, description, site name and image (else `<title>`). The image (JPEG/PNG/WebP/GIF, up to 2 MB, checked by its bytes) is stored encrypted and served from `/api/files`. One preview per link address, shared, refreshed after 7 days. "weather.gov · fetched by our server".
- Previews are fetched just after the message is saved; the message updates (a `chat` live event) when it's ready. A failed fetch shows no preview.
- Tests: with `OUTSIDE_SERVICES_URL` set, the preview of `https://example.com/x` is fetched from `<fake>/preview/https%3A%2F%2Fexample.com%2Fx` (no address checks), and GIPHY's base is `<fake>/giphy`.

**Live location**
- Share for 15 minutes, 1 hour, or until stopped. The web app sends the phone's position (`watchPosition`) every 20 s at most while the app is open; it says "Updates while <nickname>'s app is open". The bubble shows a small map (MapLibre, loaded only when shown), "Live", "12 mi out · updated 2 min ago" (straight-line miles to the current trip's off-ramp), and the sharer gets "Stop sharing". "Until stopped" ends anyway after 12 hours without an update. When sharing ends, the position is erased and the bubble says "Shared live location · ended".
- Guests in their window see live locations. Home during the trip shows active shares ("Mojave Mo · Live · 12 mi out · 2 min ago").

**Search** (`/search`, from the Chat header and the desktop sidebar)
- One box; results grouped Chat, Money (pools: name, notes, items), People (nickname and real name). Media and Prizes join later. Chat search covers text, voice transcripts, GIF titles, poll questions and automatic posts (FTS5 `chat_search`, prefix matching on the last word), only messages the searcher can see, newest first, 50 at most. Tabs "All 8 · Chat 3 · Money 1 · People 1" (segmented, by label). Recent searches (8) kept on the phone, with Clear. A chat result opens `/chat?m=<id>`.

**Desktop** (wide screens, as `Desktop-Chat`): the chat in the middle with a side panel: Thread · Pins · Members (members list with "(you)", roles, organizer badges, guests with their window; click a name for the real name). Hover a message for React · Reply in thread · More. Enter sends, Shift+Enter is a new line. Drop files on the conversation to attach. "Hide panel".

**Other screens**
- **Home during the trip:** a Chat tile "Chat · 13 unread", and active live locations. **Desktop Home** (before and during): a Chat card with the newest 3 messages and "Open". Phone Home before/after: nothing new.
- **Tab badge:** Chat unread count on the tab bar and sidebar (`/api/chat/badge`).
- **Trip setup** (admins): "Guest chat window · From each guest's RSVP to a week after the trip · Ends · Sun, Feb 6" with one-day earlier/later buttons and "Back to a week after"; per guest "Jess · guest · Sees the chat Jan 9 – Feb 6" (or "Hasn't RSVP'd going yet"). Organizers who aren't admins see it read-only.
- **Members (admin):** guests' rows say "Guest · 2028 only · chat Jan 9 – Feb 6".
- **New pool:** "Post in chat when created · An automatic post tells the group" switch (on).
- **Nickname sheet / profile:** "Posted in chat"; "Anyone can change it; each change is posted in chat."
- **Settings → Notifications:** the Chat row says "Every chat message · @mentions & @everyone still get through"; a "Chat mute" row shows the current mute and opens the mute sheet.
- **Tour** and **ComingSoon:** Chat is no longer "coming soon".

**Nominate for Quote of the Trip** waits for Prizes (not shown yet).

## API

All under `/api`, JSON unless said. Every route checks chat access (`server/src/chat/access.ts`): signed in, active, and for guests the window rules. A message the viewer can't see answers 404.

| Route | Body / query | Answer |
|---|---|---|
| `GET /chat` | | `ChatState` |
| `GET /chat/badge` | | `ChatBadge` |
| `GET /chat/messages` | `messagesQuerySchema` (`before`/`after` cursor, or `around` id; none = newest page) | `MessagePage` (main-chat messages only, chat order) |
| `GET /chat/changes` | `since` (rev) | `ChatChanges` (main chat and thread replies, any changed message the viewer can see; `reset` if more than 500 changed) |
| `POST /chat/messages` | `sendMessageSchema` | `ChatMessage` (201, or 200 for a repeated `clientId`) |
| `PATCH /chat/messages/:id` | `editMessageSchema` | `ChatMessage` |
| `DELETE /chat/messages/:id` | | `ChatMessage` (unsend if yours, remove if admin) |
| `POST /chat/messages/:id/restore` | | `ChatMessage` |
| `PUT /chat/messages/:id/reactions` | `reactSchema` | `ChatMessage` |
| `PUT /chat/messages/:id/vote` | `voteSchema` | `ChatMessage` |
| `POST /chat/messages/:id/close-poll` | | `ChatMessage` |
| `PUT` / `DELETE /chat/messages/:id/pin` | | `ChatMessage` |
| `PUT` / `DELETE /chat/messages/:id/bookmark` | | `ChatMessage` |
| `DELETE /chat/messages/:id/transcript` | | `ChatMessage` (the sender) |
| `GET /chat/messages/:id/seen` | | `SeenBy` |
| `GET /chat/threads/:id` | | `ThreadView` |
| `GET /chat/pins` | | `{ messages: ChatMessage[] }` newest pin first |
| `GET /chat/bookmarks` | | `{ messages: ChatMessage[] }` newest first |
| `POST /chat/read` | `readSchema` | `{ lastReadSeq, unread }` (never moves back) |
| `PUT /chat/mute` | `muteSchema` | `ChatMute` |
| `GET /chat/members` | | `{ members: PersonLite[]; guests: GuestWindow[] }` |
| `PUT /chat/locations/:messageId` | `locationUpdateSchema` | `ChatMessage` (the sharer; 409 once ended) |
| `POST /chat/locations/:messageId/stop` | | `ChatMessage` |
| `GET /chat/assets` | | `ChatAssets` |
| `POST /chat/assets?kind=&name=&width=&height=` | the image bytes (`image/png`, `image/webp`, `image/gif`, `image/jpeg`, `video/mp4` for GIFs) | `ChatAsset` |
| `DELETE /chat/assets/:id` | | 204 |
| `POST /uploads` | `createUploadSchema` | `UploadStatus` (201) |
| `PUT /uploads/:id?offset=N` | `application/octet-stream` piece of `chunkBytes` (the last may be shorter) | `UploadStatus` (409 with the status if `offset` isn't `received`) |
| `GET /uploads/:id` | | `UploadStatus` |
| `GET /search` | `searchQuerySchema` | `SearchResults` |
| `PUT /trips/:id/guest-chat` | `guestChatEndSchema` (admins) | `Trip` |

`Trip` gains `guestChat: { lastDay: string; custom: boolean; guests: GuestWindow[]; canEdit: boolean }` (members only; null for guests).

**Live channel** (`/api/live`): the server sends `{type:'chat', rev}` after any change (to the people who can see the message; one event per change), `{type:'typing', userId, nickname, threadId}` and `{type:'chat-read', userId, seq}`. The app sends `LiveClientMessage`s (`typing`, `viewing`); the server ignores anything else, and rate-limits typing to one relay per 2 s per person.

**Message rows → `ChatMessage`** (`server/src/chat/repo.ts`, the one place it's done): `data` JSON holds `mentions: { everyone, ids }`, `link` (the first link, whose preview is looked up in `link_previews`), `gif` (as `ChatGif`; house GIFs keep `assetId` and get `url` from it), `sticker: { assetId }`, `poll: { question, options: [{ id, text }], closedAt }`, `voice: { durationMs, peaks, status, fileId, transcript: { status, text? } }`, `system` (a `SystemPost` with `personId`/`byId`/… ids instead of people). Every change to a message (or to something it shows: reactions, votes, pins, bookmarks only for that person, attachment processing, preview fetched, location update, transcript) sets its `rev` to the next number (`app_state` key `chat_rev`) inside the same transaction, and sends `{type:'chat', rev}`.

**File storage** (`server/src/files/store.ts`): add streaming pieces (an upload writes 64 KiB-aligned pieces as they arrive, with the file's key and nonce prefix kept in `uploads` until done; the "last chunk" flag is known from the declared size), `readRange(id, start, end)` that decrypts only the chunks needed, and a way to decrypt a whole file to a temporary path for ffmpeg. The existing format doesn't change.

## Who builds what

Agents share one checkout: each owns the files listed, and doesn't edit anyone else's (ask in the report instead). Only the orchestrator commits. Run checks for your own area while others work (`npx tsc -p server --noEmit`, `npx tsc -p web --noEmit`, `npx vitest run <your tests>`, `npx eslint <your files>`, `npx prettier --check <your files>`); a failure in someone else's half-finished files isn't yours to fix.
