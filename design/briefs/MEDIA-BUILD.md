# Build brief: milestone 5, Media

What to build, the decisions behind it, the data formats and the API, so several people (or agents) can build pieces side by side and have them fit. The source of truth for *what* is `docs/requirements.md` (§7 Media, plus the Media rows of §4, §12, §13 and §14a); this brief settles *how*. Read `docs/HANDOFF.md` ("Gotchas learned") and `docs/ARCHITECTURE.md` first, and `design/briefs/CHAT-BUILD.md` for the chat pieces Media reuses.

The contract is already in the code: **`shared/src/media.ts`** (types the server sends, limits, hashtag and timeline rules), the Media schemas at the end of **`shared/src/schemas.ts`**, migration 7 in **`server/src/db/migrations.ts`**, the visibility rules in **`server/src/media/access.ts`**, the live event in **`server/src/live/hub.ts`** (`media-changed`) and **`server/src/media/events.ts`** (`mediaChanged`). Build against them. If one is wrong, fix it and say so in your report (the orchestrator decides); don't quietly work around it.

Mockups (`design/mockups/`; text dumps of the default state come from `design/tools/render_text.js`, copied to a `.cjs` file first): `Media`, `Media-Upload`, `Media-Viewer`, `Media-BestOf`, `Desktop-Media`, and the Media parts of `Home-During`, `Home-After`, `Desktop-Home`, `Dark-Home`, `Past-Trip`, `Chat`, `Chat-Actions`, `Desktop-Chat`, `Profile`, `Search`, `Trip-Setup`. Read the `.dc.html` for layout and styling; follow the mockups' wording. Prize buttons ("Nominate for Photo of the Trip", "Use as prize evidence") wait for milestone 6: leave them out (no dead buttons).

## Rules every piece follows

- **Repo gotchas** (HANDOFF): the web app imports `@dg/shared/client`, never zod; no inline styles or scripts (set styles from code through refs and CSSOM); npm install scripts are off; calendar dates are camp-time `YYYY-MM-DD` strings; outside services only through `Outside` (Media calls none); segmented controls are clicked by their label in tests; every new kind of change sends a live event (`mediaChanged(s, tripId)` after the change commits); builds and e2e runs take the flock (`flock -x /tmp/dg-build.lock npm run build`, then `E2E_SKIP_BUILD=1 flock -s /tmp/dg-build.lock npx playwright test … --output test-results/<yours>`).
- **Copy:** nickname first everywhere; the app's own words never use he/she; plain, friendly, short; playful only in empty states ("Try fewer filters. Or blame the wind.").
- **Accessibility:** every control has a name; tiles are links or buttons labelled like the mockups ("Golden hour from the ridge, by Sandy, 5:41 PM, one of your favorites"; videos start "Video, 0:42: …"); type in `rem`; works at the largest text size (layout checks).
- **Times** show in the viewer's local time; the timeline's days are camp days (`MediaTile.day`, `mediaDays()`).

## Decisions (defaults, written into requirements §12 for the owner to veto)

**Who sees and does what** (`server/src/media/access.ts`)
- Everyone who can see a trip (members: every trip; guests: their trips, `canSeeTrip`) sees its ready photos and videos, and can upload to it, comment, react, favorite, tag people and download. Media goes to the **current trip** by default (Home's trip); the Media screen's trip picker and the desktop drop's "Change trip" choose another.
- The **uploader or an admin** edits the caption and hashtags, hides, deletes and restores. Hidden: only the uploader and admins see it (with a "Hidden" chip). Deleted: the 30-day trash ("Recently deleted" in Media, for the uploader's own items and for admins), then erased with its own files.
- Items still **processing** (or failed) show only to the uploader ("Processing…" tile; failed: "Couldn't read this file" with Delete). Everyone else sees them once ready.
- **Take-down requests:** anyone but the uploader can ask once (with an optional reason). The uploader and admins are told (who asked and why) and see open requests on the item with **Hide · Delete · Keep it**; the requester sees "Take-down requested" and is told the outcome. Hiding or deleting resolves every open request on the item.
- **Tags:** anyone who can see the item tags people who can see its trip; a tagged person can remove their own tag; the uploader and admins remove any. Tagging someone else tells them ("Sandy tagged you in a photo").
- **Hashtags:** free-form (`normalizeHashtag`: letters, digits, `_`, up to 30, stored lower case without `#`), up to 10 per item, with suggestions from the trip's tags. Set at upload ("Add details to all") or by the uploader/admin later.
- **Comments:** anyone who can see the item; deleted by the writer, the uploader or an admin, with Undo; erased after 30 days. A comment tells the uploader (not their own).
- **Reactions** (the quick six and any emoji, like chat) and **favorites** (a star; anyone, own items too). No notification for either.
- **Best of:** the top 24 by favorites with at least 2 each (ties: the earlier to reach that count, then taken time); hidden items never count.
- **Items in use** (the trip's cover) can't be deleted: "Used as the trip cover · change the cover before deleting". Prize evidence joins with milestone 6.
- **Deleting a trip** (only possible before it starts) erases its photos and videos too; Trip setup's confirmation says how many.

**Uploading** (requirements §7: full quality, resumable, photos before videos)
- Files go up with the existing resumable uploads (`POST /api/uploads` with `purpose: 'media'`, `tripId`, `name`), up to `MEDIA_MAX_BYTES` (10 GB), then `POST /api/media` turns the finished upload into an item (`processing`). The server checks the file by its first bytes when it processes it (JPEG, PNG, WebP, HEIC/HEIF, AVIF, GIF photos; any real video container ffmpeg opens); RAW camera files are refused by name and type on the phone and by bytes on the server. Live Photos arrive as stills.
- Uploads per person: 2,000 an hour for Media (chat keeps its 200), 40 unfinished at once.
- **The phone's upload queue** (`web/src/lib/mediaQueue.ts`): one file at a time, **photos first, then videos**, each resumable; it keeps going while the app is open, pauses with no signal and picks up when it's back. Items and files up to `MEDIA_QUEUE_KEEP_MAX_BYTES` (512 MB) are kept in IndexedDB so they survive the app closing; bigger files keep their upload id and, after a restart, ask "Pick <name> again to finish" (matched by name and size; the upload resumes where it stopped). The queue is per signed-in person and cleared on sign-out. iPhone hint: "iPhone: keep the app open while uploading."
- **Duplicates:** the phone hashes files up to `MEDIA_HASH_MAX_BYTES` (256 MB) with SHA-256 and asks `POST /api/media/check`; a match is skipped before uploading ("Skipped 1 duplicate · Already uploaded by Sandy"). The server hashes every original while processing; a match in the same trip (not deleted) marks the new item `duplicate` (its upload is dropped), and the queue shows the same note.
- **Batch details:** "Add details to all": a caption, people and hashtags copied to each item in the batch ("Copied to each of the 5. Edit any one later.").
- **Desktop:** drag and drop anywhere on Media (and Desktop Home's upload card): "Drop to upload to 2028 · Golden Hour", then "5 added to the upload queue for 2028 · Golden Hour · Change trip" (Change trip moves the just-dropped files, before they start).

**Processing** (on the job queue; requirements §12: originals plus web-friendly copies)
- Two jobs, each in its own lane (`server/src/jobs/runner.ts` lanes, as Chat's): **`media-photos`** (photos, and thumbnails for chat items; quick) and **`media-videos`** (uploaded videos; long). Kicked when an item is created (and when a chat video added to Media finishes converting), and every 3 minutes as a safety net. One item at a time per job, three tries, then `failed`.
- **Photos** go through **libvips** (`vipsheader`, `vipsthumbnail`; HEIC through libheif): the capture time from EXIF (`DateTimeOriginal` with `OffsetTimeOriginal`, else read in camp time), the size as shown (orientation applied), a 2048 px display copy and a 640 px thumbnail (WebP, every metadata tag stripped, so no location), and the average colour (`accent`, for covers). The original is kept as uploaded and only ever downloaded.
- **Videos** go through **ffprobe/ffmpeg** with the same input restrictions as chat (`INPUT_FORMATS`: real containers from local files only): the capture time (`creation_time` or Apple's `com.apple.quicktime.creationdate`), HLS streams at 360p, 720p and 1080p (only sizes up to the original's short side; 360p always), H.264/AAC, fMP4, **one file per size** holding its init segment and segments by byte range, 6-second segments, every metadata tag dropped; a poster (2048 px) and thumbnail (640 px) from half a second in. The `media_renditions` row keeps each size's playlist with `{{FILE}}` where its file's address goes; the master playlist is built on request with each size's real peak bandwidth.
- **Capture time** when the file has none: the phone's `File.lastModified` (`taken_source 'file'`), else the upload time (`'upload'`). Chat items use the message's written time (`'chat'`).
- **Chat items** ("Also add to Media" on, requirements §7): when a chat message with photos or videos and `add_to_media` is saved, each such attachment becomes a Media item (`source 'chat'`) in the current trip (if the sender can upload there), showing the chat's own files (`media_files.owned = 0`): the photo (≤ 2000 px, ready at once apart from its thumbnail) or the converted MP4 and poster (once the chat video is ready; failed there, failed here). The photo job makes their thumbnails. They follow their message: unsent or removed, they're out of Media (back if restored); erased, the item is erased too. Deleting the Media item takes it out of Media only. The message's author can also add a sent message's photos and videos later (Chat's actions: "Add to Media · Photos & videos").
- Work files go to a private folder in `DATA_DIR/tmp` (as chat), deleted afterwards.
- **A separate unprivileged user** (requirements §13; a known risk from Chat): ffmpeg, ffprobe, whisper-cli and the vips tools run as user `media` (569), which can't read the keys, the database or the stored files. The image has one setuid helper, `/opt/sandbox/media-sandbox` (C, owned by 569, mode 6755; the image's other setuid bits are removed): it switches to 569 for good in a child process, sets the parent-death signal, drops the environment to `PATH`, sets `umask 022` and `no_new_privs`, then runs the tool; the parent stays reachable for the app's time limits (kill) and passes the exit status back. Work folders are `0733` (the tool can write but not list), inputs `0644`; `DATA_DIR` becomes `0711` and the app's own files `0600`/`0700` (umask `077`). Setting: `MEDIA_SANDBOX` (the helper's path in the image; empty runs tools directly, as in development and tests; `off` turns it off on purpose). If the helper is set but the switch doesn't happen (the YAML still has `no-new-privileges`), conversions **wait** and the log says how to fix it. The compose file drops `no-new-privileges` (the only setuid program left is the helper, which can only lower privileges).

**Viewing and downloading**
- Grid tiles use the thumbnail; the viewer shows the display copy, and videos play their HLS master (`/api/media/items/:id/hls/master.m3u8`): natively on iPhone and Safari, through **hls.js** elsewhere (loaded only when a video plays, not precached, `enableWorker: false` so the CSP keeps `worker-src 'self'`). Chat items play their MP4.
- **Download original:** `/api/media/items/:id/original` (the uploaded file, its own name, with Range). Chat items download the chat's file.
- **Zips:** `GET /api/media/zip?trip=<id>&ids=a,b,c` (none: the whole trip) streams a ZIP64 of the originals, stored (photos and videos don't compress), with a `Content-Length` worked out up front. Inside: `<Trip name>/Day 1 - Thu, Jan 27/0941 Big Mike - IMG_1234.HEIC` (day folders like the timeline; names made safe and unique). Only items the downloader can see. "Download the whole trip · 2.4 GB zip of the originals".
- **Share to chat:** posts a chat message showing the item (`ChatMessage.media`, a `ChatMediaRef`); people who can't see the item get "Photo unavailable". Needs the chat's posting rights (guest windows).

**Notifications** (category `media`; stored as alerts and pushed, respecting mutes)
- **Daily digest** (requirements §4, §12: at most one a day): at 7 PM camp time (`MEDIA_DIGEST_HOUR`), each person who has new ready items from others on trips they can see, since the later of their last digest and when they last opened Media, gets "12 new photos and videos in 2028 · Golden Hour" ("Sandy, Chef, Dusty and 3 others added …"), opening `/media?trip=<id>`. One per person per day (all trips in one; the trip with the most named).
- `media_comment` (to the uploader), `media_tagged` (to the person tagged), `media_takedown` (to the uploader and admins), `media_takedown_done` (to the requester: hidden, deleted or kept). Each opens `/media/item/<id>`.
- The **Media badge** (tab bar and sidebar): ready items from others on trips the viewer can see, since they last opened Media (`media_members.seen_at`; no row: since they joined). Opening Media clears it (`POST /api/media/seen`).

**Other screens**
- **Home during a trip:** "Upload" with "3 waiting to upload" (the queue). **Home after:** "14 went · 486 photos & videos" and a Best of strip (the top 4, "See all"). **Past trip:** Best of strip. **Desktop Home:** the drag-and-drop upload card ("Drag photos and videos here to upload — great for camera and drone files… RAW photos aren't supported. Choose files"). Home's response gains `media: HomeMedia | null` for the current trip.
- **Trip cover:** Trip setup's cover gets "Pick from Media" (the trip's photos; organizers and admins) → `PUT /api/trips/:id/cover-media`. With no cover set, a trip shows its most-favorited photo (at least one favorite, not hidden), else the sunset art. `trips.cover_media_id` marks the item as in use.
- **Profile:** "48 uploads" (ready items they uploaded that the viewer can see).
- **Search:** a Media group (captions, hashtags, people tagged; `media_search`): "Media 2" tab; a result opens the viewer.
- **Chat:** "Also in Media" under a message's photos/videos once the item exists (`ChatAttachment.mediaId`); "Add to Media" in the actions sheet (the author, when some attachments aren't in Media yet); the shared-item card (`ChatMessage.media`).

## API

All under `/api`, JSON unless said. Every route uses `mediaViewer` (signed in, still in the group) and the rules in `access.ts`; anything the viewer can't see answers 404.

| Route | Body / query | Answer |
|---|---|---|
| `GET /media` | `mediaQuerySchema` (`trip`; none = the current trip) | `MediaTimeline` |
| `GET /media/best` | `trip` | `{ items: MediaTile[] }` (Best of, up to 24, most favorites first) |
| `GET /media/trash` | `trip` | `{ items: MediaTile[] }` (the viewer's own deleted items; admins: all), newest deleted first |
| `GET /media/badge` | | `MediaBadge` |
| `POST /media/seen` | | `MediaBadge` (0) |
| `POST /media/check` | `mediaCheckSchema` | `MediaCheckResult` |
| `POST /media` | `createMediaSchema` | `MediaItem` (201; 200 for an upload already turned into an item) |
| `GET /media/items/:id` | | `MediaItem` (also for the uploader's processing, failed and duplicate items; `?trash=1` for one in the trash) |
| `PATCH /media/items/:id` | `editMediaSchema` | `MediaItem` (uploader or admin) |
| `PUT /media/items/:id/tags` | `mediaTagSchema` | `MediaItem` |
| `PUT /media/items/:id/favorite` | `mediaFavoriteSchema` | `MediaItem` |
| `PUT /media/items/:id/reactions` | `reactSchema` | `MediaItem` |
| `POST /media/items/:id/comments` | `mediaCommentSchema` | `MediaItem` |
| `DELETE /media/comments/:id` | | `MediaItem` |
| `POST /media/comments/:id/restore` | | `MediaItem` |
| `PUT /media/items/:id/hidden` | `mediaHiddenSchema` | `MediaItem` (uploader or admin) |
| `DELETE /media/items/:id` | | `MediaItem` (to the trash; 409 while in use) |
| `POST /media/items/:id/restore` | | `MediaItem` |
| `POST /media/items/:id/takedown` | `takedownSchema` | `MediaItem` (not the uploader; once while open) |
| `POST /media/takedowns/:id/resolve` | `resolveTakedownSchema` | `MediaItem` ("Keep it": uploader or admin) |
| `POST /media/items/:id/share` | `shareMediaSchema` | `ChatMessage` (201) |
| `POST /chat/messages/:id/add-to-media` | | `ChatMessage` (the author) |
| `GET /media/items/:id/original` | | the original (attachment, Range) |
| `GET /media/items/:id/hls/master.m3u8` | | master playlist (`application/vnd.apple.mpegurl`) |
| `GET /media/items/:id/hls/:label.m3u8` | | one size's playlist, its file at `/api/files/<id>` (Range) |
| `GET /media/zip` | `mediaZipQuerySchema` | `application/zip` stream |
| `PUT /trips/:id/cover-media` | `coverFromMediaSchema` | `Trip` (organizers and admins) |
| `POST /uploads` | `createUploadSchema` with `purpose: 'media'`, `tripId`, `name` | `UploadStatus` |
| `GET /search` | `kind` gains `media` | `SearchResults` gains `media` |

`GET /api/files/:id` serves a file when Media (`mediaFileAllowed`) **or** the chat allows it (a chat photo in Media is both), with Range; otherwise covers and pool files as before.

**Live channel:** `{type:'media-changed', tripId}` after any change to a trip's Media (to people who can see that trip). The app refetches that trip's Media, open items, the badge and Home.

## Who builds what

Wave 1, the server (two agents side by side; only the orchestrator commits):

- **Core** (`server/src/media/` except the processing files below; plus the edits it lists): `repo.ts` (rows → `MediaTile`/`MediaItem`, batch-loaded), `routes.ts` (the API above except downloads), `chatLink.ts` (chat items, add-to-media, share to chat, `ChatAttachment.mediaId`, `ChatMessage.media`), `notify.ts`, `maintenance.ts` (trash, comments, duplicates, digest job), search (`media_search` kept in step; `chat/search.ts`), `/api/files/:id` (`trips/routes.ts`), cover from Media and the cover fallback (`trips/`), deleting a trip erases its media, Home's `media`, Profile's uploads count, `uploads/` for `purpose: 'media'`. Tests: `server/test/media*.test.ts` with a `mediaKit.ts`.
- **Processing** (`server/src/media/jobs.ts`, `photos.ts`, `videos.ts`, `download.ts`, `zip.ts`, `hls.ts`; `server/src/chat/media.ts`'s `runTool` for the sandbox; `server/src/config.ts`; `sandbox/media-sandbox.c`; `Dockerfile`; `deploy/compose.yaml`; `.github/workflows/`; the settings part of `docs/SETUP.md`). Tests: `server/test/mediaProcess.test.ts`, `mediaZip.test.ts`, `sandbox.test.ts` with fixtures.

Wave 2, the web app (two agents): **Screens** (`web/src/screens/media/`, `web/src/api/media.ts`, routes and nav badge) and **Queue and the rest** (`web/src/lib/mediaQueue.ts`, the Upload screen, drop zones, and the Media parts of Home, Past trip, Desktop Home, Trip setup, Profile, Search and Chat).

Wave 3: e2e tests (`e2e/media.spec.ts`, `e2e/media-more.spec.ts`, helpers in `e2e/support/media.ts`, and every new screen and sheet in `e2e/layout.spec.ts`), then an adversarial review.
