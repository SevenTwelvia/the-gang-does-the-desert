# Handoff: The Gang Does the Desert

Status as of Dec 6, 2026: **building.** Milestones 1 (accounts, invites and passkeys), 2 (trips, Home and weather), 3 (Money), 4 (Chat) and 5 (Media) are merged, along with the container image, the TrueNAS setup guide and GitHub Actions (Media: SevenTwelvia/the-gang-does-the-desert#5 and SevenTwelvia/the-gang-does-the-desert#6, merge commit `33e59d2`). The owner kept every Money and Chat default (Dec 5) and chose to strip GPS location on upload (Dec 5). **Milestone 6 (Prizes and the ceremony) is built** on `claude/dreamy-pascal-0yk4z0`, not merged yet; it needs the owner's look at the new Prizes defaults in requirements §12 ("Set while building Prizes"). No NAS test install has been tried yet (owner, Dec 5).

Start the next session with: *"Read docs/HANDOFF.md, docs/requirements.md and docs/ARCHITECTURE.md on the default branch, claude/focused-hypatia-rtghmv (there is no main), then build milestone 7: Desert Wrapped."* (If Prizes isn't merged yet, open a PR from `claude/dreamy-pascal-0yk4z0` and merge it first: check its CI, and update this file with the merge commit.)

## Where things are

| What | Where |
|---|---|
| Requirements and every decision (the source of truth) | `docs/requirements.md`. Owner answers are marked **Decided** or "(owner, Dec 3/4)". Section 12 lists defaults, including those set while building; section 14a lists mockup questions with their answers or defaults. |
| How the code fits together, running it locally, testing, releasing | `docs/ARCHITECTURE.md` |
| Installing on TrueNAS, for the owner | `docs/SETUP.md` |
| Code | `shared/`, `server/`, `web/`, `deploy/` (npm workspaces) |
| Clickable mockups (53 screens, 10 pages) | https://claude.ai/artifact/93vxUVsGgV2mLQe3wHk8dd (version 50, shared with anyone who has the link) |
| Mockup source files (copy of version 50) | `design/mockups/` (`*.dc.html` boards + `canvas.json`) |
| Build briefs used for the mockups | `design/briefs/BRIEF.md` (format rules, design language, sample scenario, people, data, density rules), `design/briefs/BRIEF-DESKTOP.md` |
| Mockup tools | `design/tools/` (see below) |
| Branches | `claude/focused-hypatia-rtghmv` is the repository's default branch (there's no `main`). Milestone 1's build branch, `claude/admiring-johnson-uzylc1`, is merged into it (SevenTwelvia/the-gang-does-the-desert#1). Milestone 2's branch, `claude/hopeful-carson-3bekr3`, is merged too (SevenTwelvia/the-gang-does-the-desert#2, merge commit `313a6b1`). Milestone 3's branch, `claude/confident-faraday-4ufpi8`, is merged too (SevenTwelvia/the-gang-does-the-desert#3, merge commit `82e4cc9`). Milestone 4's branch, `ccr-9ca18d5f-vlrjvk`, is merged too (SevenTwelvia/the-gang-does-the-desert#4, merge commit `be7df90`). Milestone 5's branch, `ccr-67a3db5f-o9a2or`, is merged too (SevenTwelvia/the-gang-does-the-desert#5, with follow-up fixes in SevenTwelvia/the-gang-does-the-desert#6, merge commit `33e59d2`). Milestone 6 is built on `claude/dreamy-pascal-0yk4z0` (no PR yet). |

## What's done

- Requirements doc, fact-checked and updated with all owner answers through Dec 4.
- Mockups: phone screens for all five tabs, onboarding, profile & admin, Desert Wrapped, desktop Home / Media / Chat, the TV ceremony, the design language, dark mode, and the app icon (A, sun over dunes, chosen).
- Density pass ("data dense, but not a slog") on every long screen, a cross-screen audit (67 findings, adversarially verified, fixes applied), and every open mockup question answered or defaulted by the owner.
- **Milestone 1: accounts, invites and passkeys** (Dec 4):
  - First-run setup code; the owner becomes the sole admin.
  - Admin invite links and QR codes (single use, 7 days); sign-up with name, username and passkey, plus an optional backup password.
  - Sign-in with passkey (including autofill) or username and password; year-long sessions; "Confirm it's you" before sensitive changes.
  - Recovery codes from admins (or the owner's console tool), then a new passkey or password.
  - Onboarding (profile, install guide, notifications, tour), Settings, passkeys, password, username, leaving, nicknames anyone can change (with history), people's profiles.
  - Admin: members, admins, removal and return, invites, recovery codes, security events, automatic blocking with unblock, and the owner's printable master-key recovery sheet.
  - Security: rate limits, automatic blocking, new-device alerts, strict security headers.
  - Notifications: stored alerts, a live channel, and Web Push with mutes and lock-screen previews.
  - Encryption at rest: SQLCipher database; the master key in its own folder; a locked mode that waits for the key instead of starting over.
  - The container image (runs as TrueNAS's `apps` user, read-only), the TrueNAS compose file, the owner's console tool, GitHub Actions for checks and images, and the setup guide.
  - Tested: server tests against the real app (148 tests with the unit tests), and end-to-end tests in Chromium with a virtual passkey authenticator for each person (15 tests: setup, invites, live updates, nicknames, recovery, autofill and passkey-button sign-in, passwords, admin-only screens, leaving, the largest text size and dark mode). All run on GitHub on every push. A manual walkthrough also passed against the production container.

- **Milestone 2: trips, Home and weather** (Dec 4):
  - Trips with a name, dates, description, off-ramp and cover; admins and the current trip's organizers create the next one and appoint 1–3 organizers; Trip setup from "Edit trip" (or Settings) with a change log; only upcoming trips can be deleted.
  - RSVP going or not going; organizers and admins can fix anyone's answer. RSVP nudges and a "starts soon" reminder.
  - Guest invites for one trip; guests see only their trips and keep the ones they went to; admins can add a guest to another trip.
  - Home's modes: none, before (countdown, RSVP, forecast, getting there), during (conditions at camp first, tonight and tomorrow) and after (the recap and "Create the next trip"); past trips as cards; a two-column desktop layout.
  - Weather from the server: forecast, typical weather (10 years) and what actually happened; highs and lows, wind and gusts, rain, dust and air quality, UV and heat, sun, twilight and moon; expandable days and a date picker.
  - NWS warnings: a Home banner each person can hide (back if upgraded) and a push to people going from 2 weeks before through the trip.
  - Directions: hand-off to Google Maps, Apple Maps and Waze, an OpenRouteService route preview (`ORS_API_KEY`), the straight-line distance, and an OpenFreeMap map loaded through the server.
  - The cover's colour becomes the app's accent. Trip info, the last weather and the last route stay readable with no signal.
  - A built-in job queue for weather refreshes, warning checks and reminders.
  - Tested: 188 unit and server tests, and 28 end-to-end tests (13 new trip steps, plus the trip screens in the layout checks). Tests never call the real weather, map or routing services.
  - New defaults are listed in requirements §12 ("Set while building trips") for the owner to veto.

- **Milestone 3: Money** (Dec 5):
  - Pools belong to a trip: pledge pools with a goal, even splits among everyone going, opt-in splits, and "Already bought" expenses with a receipt. Pools can also have items, a store link, photos, notes, comments, a pay-by date and a "Buys on" date. Any member starts one; guests pledge, opt in, pay and comment on their own trip.
  - Every share and balance comes from one function, `poolMath()`:
    - even splits follow the RSVP list;
    - pledges above the final cost shrink in proportion, and overpayers are owed refunds;
    - the collector's own share counts as paid;
    - after a hand-off, the old collector owes what they took in;
    - people who left before the trip stay out.
  - "I paid":
    - pay buttons for Venmo, Cash App and PayPal (amount filled in), and Copy for Zelle and Apple Cash;
    - pay in parts, or pay for someone else; one payment covers a collector's pools, earliest pay-by date first;
    - it counts only after "Received". "Not received" stays private to the people involved, and Received can be undone;
    - refunds, "Keep it", and forgiving all or part of a debt.
  - Screens:
    - My to-do, All pools, the pool page and New/Edit pool;
    - the change history (filters, Undo Received, deleted pools restorable for 30 days) and the pay sheet;
    - Home's money card before and after a trip ("Money to-do" and "You're all square"), plus unread money alerts on Home;
    - the Money badge, and a Money tab on past trips.
  - Reminders run on the job queue, only in the daytime at camp:
    - pay-by dates and a last call before a buy date;
    - a weekly reminder of what's still owed;
    - Received nudges and "Not received" follow-ups;
    - organizers hear when a collector can't take payments anymore.
  - Admins export a trip's money as CSV. Trips with confirmed payments can't be deleted, and guests with money on a trip can't be taken off it.
  - A full review found 40 problems (2 critical, 6 high), all fixed. Three more review rounds checked the fixes and found 22 more, mostly about people who leave a trip while money is open; those are fixed too.
  - Tested: 372 unit and server tests, and 51 end-to-end tests (23 new Money tests in `money.spec.ts`, `money-more.spec.ts` and `money-edges.spec.ts`, plus the Money screens and their sheets in the layout checks). All run on GitHub on every push.
  - New defaults are listed in requirements §12 ("Set while building Money") for the owner to veto.

- **Milestone 4: Chat** (Dec 5):
  - One group chat. Members see all of it; a guest sees what was written while they were going to their trip (from their RSVP to a week after the trip, or the day admins set in Trip setup), and posts only then.
  - Messages: text with links and *bold* / _italic_ / ~strike~ / `code`, @mentions and @everyone, replies with quotes, threads, photos (up to 10, resized to 2,000 px on the phone), videos (converted on the server to MP4, location data removed), voice notes with Whisper transcripts made on the server, GIPHY and house GIFs, custom emoji and stickers, polls, live location (15 minutes, 1 hour or until stopped) and link previews fetched by the server.
  - Late messages written with no signal go where they were written, with an "earlier message arrived" chip. Sends wait in an outbox on the phone and retry by themselves with no signal; photos, videos and voice notes upload in resumable pieces that survive closing the app.
  - Reactions (quick six and any emoji, who reacted), edit (marked "edited"), unsend (30 days in the trash, Undo), admin removal, pins (newest three in a banner), bookmarks, "New messages" and "Jump to latest", unread badge, "Seen by", typing, per-person chat mute (or mentions only) and the Chat switch for pushes.
  - Automatic posts: nickname changes, new pools (New pool's "Post in chat" switch), bought, collector hand-offs, Received, new trips, trip changes, "starts soon" and the countdown.
  - App-wide Search (chat, pools, people). Home's chat tile during a trip and chat card on desktop. Trip setup's guest chat windows, and a guest's window line in Members.
  - Desktop: the chat with a side panel (Thread · Pins · Members), hover actions, drag and drop, and keys (Enter sends, Shift+Enter starts a new line, Esc cancels an edit or closes the @mention list).
  - The image now carries ffmpeg and whisper.cpp with the small English model (`WHISPER_MODEL=off` turns transcripts off). GIPHY needs `GIPHY_API_KEY` (SETUP §11); without one the picker shows House GIFs only.
  - Built in waves by workflows: the server and the screens, then files, media, previews and automatic posts, then the e2e tests (which found and fixed 14 bugs), then an adversarial review (security, server, web and requirements: 33 findings confirmed by a skeptic each, 2 high, all fixed or answered). The two high ones: a link preview page built to make the parser crawl could freeze the server, and an uploaded "video" that was really a streaming manifest could make ffmpeg fetch addresses on the home network. Previews now read only the page's head with a linear parser, two at a time, ten new links a minute per person; ffmpeg only opens real video and sound containers from local files, and uploads are checked by their first bytes.
  - Tested: 614 unit and server tests, and 83 end-to-end tests (31 new Chat tests in `chat.spec.ts` and `chat-extras.spec.ts`, plus the chat screens and sheets, and dark desktop chat, in the layout checks).
  - New defaults are listed in requirements §12 ("Set while building Chat") for the owner to veto.

- **Milestone 5: Media** (Dec 5, merged):
  - Each trip's photos and videos on a timeline by camp day, sorted by capture time (camera date, the video's own recording time, else the file's), with filters (who uploaded, who's in it, hashtags, favorites, photos or videos) and search. Guests see only their trips' Media.
  - Uploads at full quality (up to 10 GB a file), resumable, photos first, from the Upload screen, Home's upload card, or by dragging files onto Media or Home on a computer. A queue on the phone (IndexedDB) survives reloads and no signal, skips duplicates (SHA-256, "Already uploaded by …"), refuses RAW files, runs in one tab per person, and asks to pick a file again when the phone couldn't keep it. "Change trip" moves dropped files for 10 seconds.
  - Processing on the NAS: photos (JPEG, PNG, WebP, HEIC/HEIF, AVIF, GIF) get a 2,048-pixel WebP and a thumbnail with no camera data; videos get HLS streams at 360p/720p/1080p (up to the original's size) with a poster. Originals are stored with their location removed on upload (and blanked again on download).
  - ffmpeg, ffprobe, Whisper and the photo tools run as their own users (one per job lane, 569–572) through small setuid helpers that can only lower privileges, with time limits, process limits and everything a tool leaves behind killed and removed (requirements §13).
  - The viewer: captions and hashtags (the uploader), tags with alerts, favorites and Best of (2+ favorites), reactions, comments with Undo, keys and swipes, Download original, Share to chat, Set as trip cover, Hide, Delete (30 days in Recently deleted, which only admins see; they can restore or erase now), and private take-down requests (Hide · Delete · Keep it). Videos play through hls.js, or natively on Apple browsers.
  - Select mode downloads up to 500 as a zip in day folders ("Trip/Day N - …/HHMM Nickname - name"), or the whole trip. The Media tab badge counts others' new items. A daily digest (7 PM camp time) and alerts for comments, tags and take-downs, also shown at the top of Media for people without push.
  - Chat photos and videos sent with "Also add to Media" show in Media and follow their message (unsend, restore). Home (during and after a trip), Past trip, Profile ("N uploads"), Search's Media tab and Trip setup ("Pick from Media", the most-favorited fallback cover) have their Media parts.
  - Built in waves by workflows: the server, then the screens and the upload queue, then the e2e tests and an adversarial review (40 findings, 37 confirmed and fixed), then four more review rounds of those fixes until they came back nearly dry (15, 9, 7, then 2 confirmed: the sandbox's group isolation, location blanking that crafted files could freeze or slip past, repeated tag alerts, the queue across tabs, queued requests going out as someone who signed in later), each finding checked by a skeptic.
  - Tested: 855 unit and server tests (plus 18 sandbox tests that run with the real helpers, in CI as root and as a non-root user), and 111 end-to-end tests (26 new Media tests in `media.spec.ts` and `media-more.spec.ts`, plus the Media screens and sheets in the layout checks, desktop and dark).
  - New defaults are listed in requirements §12 ("Set while building Media" and "Finer points of Media") for the owner to veto.

- **Milestone 6: Prizes and the ceremony** (Dec 6, on `claude/dreamy-pascal-0yk4z0`):
  - The owner's answers (Dec 6): the TV joins with a short code; crowns are a per-category switch; results stay secret until the ceremony or "Reveal all results"; a chat message used in Prizes is locked while used.
  - The Desert Olympics: categories carried over from the last trip (or copied), suggestions with +1s until an organizer finalizes, then voting from the trip's first day until 10 PM the night before the end (moved 30 minutes at a time from Trip setup or Prizes). Nominees are people, teams, write-ins, photos or videos from Media, or chat messages, each with evidence (reasons, photos, messages). One vote or skip per category; turnout ("6 of 14 have voted") is public, ballots are not.
  - The ceremony: an organizer hosts from a phone, a laptop in presenter mode (full screen, arrow keys and Space), or a TV signed in with a 6-character code at `/tv`; everyone else follows along on their phone. Each award goes drumroll → winner → ballots; the host can step back or hand over; "Reveal all results" skips it.
  - Afterwards: the Hall of Fame (every year's winners and ballots, an all-time leaderboard with loser awards), crowns in the chat and on profiles until the next ceremony, trophies on profiles, winners' second lines ("Takes the crown from …", "Again. Two years running"), Photo of the Trip chips in Best of, and award counts on past-trip cards.
  - Prizes elsewhere: Home's countdown, Vote tile, ceremony banner and winners card (also for the last trip while the next one is upcoming), Past trip's winners, Trip setup's voting section, "Nominate for Photo of the Trip" and "Use as prize evidence" in Media (one photo or many from select mode), "Nominate for Quote of the Trip" and evidence from a chat message's actions, the Prizes tab dot, Search's Prizes results, prize alerts in Settings and at the top of Prizes, and five spoiler-free automatic posts.
  - Built in waves by workflows: the contract and brief (`design/briefs/PRIZES-BUILD.md`), then the server, the ballot screens, the ceremony and Prizes elsewhere, the e2e tests, then an adversarial review in four lenses (secrecy and security, server correctness, the web app, requirements and tests), each finding checked by a skeptic and fixed with a test, for 9 rounds (74 confirmed; the owner stopped it at 9, when the last rounds were finding mostly low-severity wording and test gaps). The serious ones: a profile's "votes cast" changed live and so showed who had just voted for a nominee; user text could unlock any file for a TV; moving a started trip's dates later reopened setup over live prize data; presenter mode showed hidden photos and quotes some guests in the room can't see; erased messages kept their words in Prizes.
  - Tested: 997 unit and server tests, and 146 end-to-end tests (`prizes.spec.ts`, `prizes-more.spec.ts`, `prizes-edges.spec.ts`, `prizes-home.spec.ts`, `prizes-close.spec.ts`, plus the Prizes screens and sheets in the layout checks).
  - New defaults are listed in requirements §12 ("Set while building Prizes") for the owner to veto.

## Next steps

1. **Owner:** try a private test install on the NAS (`docs/SETUP.md`: step 9 is the first trip, step 10 is Money, where collectors add their payment handles, and step 11 is Chat, with the GIPHY key). At the first trip, turn on Drunk King's Crown switch in Prizes' categories. Until the first release, use the `edge` image, which GitHub publishes when work is merged into the default branch. Or tag a release (`v0.1.0`) to publish `latest`. Add a free `ORS_API_KEY` for route previews. Note anything in the guide whose TrueNAS menu names don't match.
2. **Build**, in the order from requirements §13:
   1. ~~accounts, invites and passkeys~~ (done)
   2. ~~trips, Home and weather~~ (done)
   3. ~~Money~~ (done)
   4. ~~Chat~~ (done)
   5. ~~Media~~ (done)
   6. ~~Prizes and the ceremony~~ (built; merge pending)
   7. Desert Wrapped
3. **Then**: notification hardening, real-device testing (iPhone and Android), a security review, a key-recovery and snapshot-restore drill, group invites, and a release freeze before the trip.

## Known risks from milestone 6

- **The TV page hasn't been tried on a real TV** (the owner's Google TV): it's tested in Chromium at 1920×1080, signed out, polling every 1.5 seconds, with the server down on first load. A TV browser that blocks `__Host-` cookies or third-party-looking storage would need a look.
- **Presenter mode's full screen** is tested in Chromium only; Safari on a Mac and a laptop driving a projector haven't been tried.
- **A long category on the TV** (far more than 10 nominees or 14 ballots) scrolls inside the band rather than fitting.
- **The clock drives the phases**: voting opens at midnight camp time and closes at 10 PM, and open apps refetch at those moments (`lib/refetchAt.ts`) and the hourly job sends `prizes-changed`. A phone asleep at that moment catches up when it wakes.
- **This container had no libvips tools**, so the milestone was tested locally with an ffmpeg stand-in (see Gotchas); media.spec's HEIC upload test only passes on CI, which has real libvips. CI ran the whole suite.
- **Not on real phones yet**: voting, nominating from Media and the chat, and following the ceremony live haven't been tried on an iPhone or Android.

## Known risks from milestone 5

- **The image with the four media users and helpers hasn't been built yet.** The Dockerfile compiles the helpers and the image workflow checks each one (`--check`) and the setuid list, but the cloud session can't run Docker's `apt-get`; GitHub builds it when the branch is merged. Check that run, then a real upload on the test install.
- **The NAS install must drop `no-new-privileges`, and must not use `group_add`** (SETUP explains why). If either is there, photos and videos wait on "Processing…" and the log says what to change.
- **Location is removed on upload** (the owner's call, Dec 5): each original is stored again without it before processing, and the upload as it came is deleted. Items uploaded before this change (none outside test installs) keep their location in storage, but downloads still blank it.
- **Some formats keep their location** (§12, "Location removal, the limits"): AVI, MPEG-TS, Ogg, telemetry in fragmented MP4s, and files past the scan limits or each file's scan budget (128 MB read, 4 million steps, 500,000 places blanked, a subtitle cue taking two; what was found until then is still blanked). Subtitle and telemetry cues are blanked without being read, so a drone's cue on every frame costs no reads. Phones and drones don't write these with a location as far as we know.
- **The media conversions' work folders aren't closed per media user**: they're open to all four (01733) and protected by their random names, because a tool would inherit any group the app is in.
- **HDR videos aren't tone-mapped**: an iPhone HDR video converts, but its colours may look flat or washed out. Non-square-pixel videos (rare, from old cameras) may look stretched.
- ~~**The upload queue doesn't read `Retry-After`**~~ Fixed in the milestone 5 review: the queue pauses as a whole for the server's `Retry-After`, and the server counts only accepted uploads and sends the real time left.
- **The upload queue runs in one tab only** (a Web Lock plus a BroadcastChannel); it is unit-tested with faked tabs, but two real tabs (and a tab closing mid-upload) haven't been tried in a browser.
- **Cancelling an upload leaves its unfinished upload on the server** until clean-up throws it away after 48 hours without a piece.
- **Real phones haven't tried uploads**: HEIC from an iPhone, a long 4K video, the app being closed mid-upload, and Share-to-app aren't proven on devices. The e2e tests use Chromium with generated files.
- ~~**Waiting for Prizes:**~~ "Nominate for Photo of the Trip" and "Use as prize evidence" are in the viewer since milestone 6.

## Known risks from milestone 4

- **The Docker image with ffmpeg and whisper.cpp** couldn't be built in the cloud session, but GitHub built it when milestone 4 was merged (Dec 5, run 47534119663, about 5 minutes): whisper.cpp v1.9.6 compiled and `whisper-cli --help` ran, the `small.en` model downloaded and passed its SHA-1 check, ffmpeg installed, and `edge` (also `sha-be7df90`) was published. Transcribing a real voice note on the NAS is still untried.
- ~~**Converting media runs as the app's own user.**~~ Done in milestone 5: ffmpeg, Whisper and the photo tools run as their own users (see "Known risks from milestone 5").
- **Link previews have only met the fakes.** The real fetcher's address guard is unit-tested, but it has never fetched a real page from the internet. Try a few links on the test install.
- **Whisper on the NAS:** small.en takes a few seconds per minute of audio on a modern CPU, longer on an old one. Language and thread count aren't settings yet.
- **GIPHY from phones** hasn't been tried with a real key. Check search, trending and the "Powered by GIPHY" mark on the test install.
- **A message is marked read 0.4 s after it shows**, so closing the app right away leaves it unread.
- **Screen readers hear the hidden file pickers** as extra buttons in the composer.
- **A message is marked read only up to the first unread one that hasn't been on screen**, but when the chat was opened at an older message (`?m=`) unread messages above it can still be passed over: the read point is one number. A server-side cap (`upToId`) would close it.
- **Waiting for later milestones:** Nominating a chat message for Quote of the Trip comes with Prizes (add it to the message actions).

## Known risks from milestone 3

- **Pay buttons haven't been tried on real phones.** The Venmo, Cash App and PayPal links follow each service's documented format, and every handle also has Copy. Check on an iPhone and an Android phone that each app opens with the amount filled in, and what happens without the app installed.
- **Money rules decided while building** (requirements §12, "Set while building Money"): the owner kept all of them (Dec 5).

## Known risks from milestone 2

- **The real weather, warning, routing and map services haven't been called from the app.** The build container blocks them, and tests use fakes shaped like their documented answers. The first test install should open Weather and Directions to confirm (the server logs any service it couldn't reach).
- **The map needs WebGL.** Very old phones without it show "The map isn't loading"; the rest of Directions still works.
- **Trip covers come from uploads only** until Media exists; "Pick from Media" and the most-favorited-photo fallback arrive with Media.
- **Guest chat windows** (in the Trip setup mockup) arrive with Chat.

## Known risks from milestone 1

- **Real phones haven't been tried yet.** Everything ran in desktop Chromium with a virtual authenticator. iPhone needs the passkey prompt to follow a tap closely (handled, but unproven on a device), and push only works from the Home Screen app.
- **Real push delivery is untested.** The server's push code is tested against a fake push service; the build container couldn't reach Apple's or Google's.
- **TrueNAS menu names in `docs/SETUP.md` are unverified.** TrueNAS's docs site wasn't reachable from the build container; the guide follows 24.10+ as best known and tells the owner to look for the closest label.
- **The repository is public.** Anyone can read the code and docs. Nothing secret is in it (keys and data stay on the NAS), but if that wasn't intended, make it private in GitHub's settings (private repositories get a monthly Actions allowance).
- **The image is built on GitHub.** The merge of milestone 3 rebuilt `ghcr.io/seventwelvia/the-gang-does-the-desert:edge` (also `sha-82e4cc9`; the run succeeded). No release is tagged yet, so there's no `latest`. (In a cloud session the Dockerfile's `apt-get install tini` step is blocked by the network; a local variant can download `tini` instead.)

## Working on the mockups

- The canvas is a "Design" artifact. To change it, edit files in a folder that holds `project/<Board>.dc.html` and `project/canvas.json`, then publish with the Artifact tool using:
  - `url` = the canvas link
  - `root` = that folder
  - `file_path` = `project/canvas.json`
  - `files` = only the boards you changed
- Always read the server's `project/canvas.json` right before publishing and keep its board positions.
- A board's root size must equal its `"$preview"` and its `w`/`h` in `canvas.json`.
- Photos are generated stand-ins stored in the artifact (`/_blob/…` URLs), not in this repo.
- Tools in `design/tools/`:
  - `dclint.py <files>`: format lint. Must report 0 errors.
  - `holecheck.js <file>`: every `{{ hole }}` resolves and every handler runs, in every state.
  - `render_text.js <mockups> <out>`: default-state text dumps, used for audits.
  - `tw.py SIZE WEIGHT MAXWIDTH "text"`: Inter text widths. Needs the Inter fonts at `/usr/share/fonts/opentype/inter/`.
  - `render.js` + `crop.py`: screenshots in the real viewer via the cloud session's frame-emulator. Its paths are specific to the old session; update them.
  - `dark_chat_v1.py`: the colour-swap recipe that made Dark-Chat from Chat.

## Gotchas learned

- Board format:
  - Inside a flex container, text next to a `{{ hole }}` loses its space ("Pay$25"); wrap the run in a `<span>`.
  - `sc-if` / `sc-for` need hint attributes.
  - A link must point to a board listed in `canvas.json`.
- Copy rules:
  - Text the app writes never uses he/she (no pronouns are stored).
  - Nickname first everywhere.
  - No email or phone, except an optional Zelle/Apple Cash handle shown partly hidden.
- Moments: screens show three moments on purpose (before: Jan 17; during: Jan 28; after: the Jan 29 ceremony). Compare data only within a moment.
- Known sample-data shortcuts, accepted for now:
  - "Create the 2029 trip" opens the 2028 Trip setup.
  - The Desert Wrapped 2027 row opens the 2028 story.
  - Dusty's own 2:11 PM chat reply sits below the "New messages" line.
  - Two finished uploads aren't in the Day 2 timeline.
  - Only Best Camp Addition shows ballots in the Hall of Fame.
  - Add a nominee always opens on Best Camp Addition.
- Session ops:
  - The container has 4 CPUs, so run at most 2 agents at once.
  - A container restart kills background workflows; resume them with `resumeFromRunId`.
  - The scratchpad is temporary, so commit anything worth keeping.
- Building (learned in milestone 1):
  - **Install scripts are off** (`.npmrc`): npm 11 would compile SQLCipher from source. Native packages must ship prebuilt binaries; if a new one needs its install script, run it on purpose (`npm rebuild <package> --ignore-scripts=false`) and in the Dockerfile.
  - **The CSP allows no inline styles or scripts.** Set styles from code with CSSOM (`el.style.x = …`), and do the same in tests (Playwright's `addStyleTag` is blocked).
  - **Chromium's virtual authenticator** answers autofill (conditional) passkey requests by itself, so a test that opens the sign-in screen can be signed in without a tap.
  - **The web app must not import zod:** use `@dg/shared/client`. Lint and a test enforce it.
  - **Docker in a cloud session:** start `dockerd` by hand; build with `--network host`, the proxy as build args and the proxy's CA (`/root/.ccr`) added as a build context. The proxy refuses plain HTTP and Debian's mirrors, so `apt-get` fails there; a local variant can download `tini` from GitHub instead. The real Dockerfile builds fine on GitHub.
  - `GROUPS` is a reserved Bash variable; pick another name in scripts.
- Building (learned in milestone 2):
  - **Outside services only through `Outside`** (`server/src/outside/http.ts`), so `OUTSIDE_SERVICES_URL` can send them to the fakes. A new service needs a name there and a fake in `server/test/fakeServices.ts`.
  - **Calendar dates are strings** (`YYYY-MM-DD`) in camp's time zone; use `shared/src/dates.ts` (`todayIn`, `zonedTime`, `addDays`), never `new Date('2027-01-28')`, which is midnight UTC.
  - **Segmented controls are radio buttons with hidden inputs:** in tests, click the label (`pick()` in `e2e/support/trips.ts`).
  - **MapLibre:** import named exports (`Map`, `LngLatBounds`, `setWorkerUrl`); the worker file comes in with `?url`. Keep it out of the precache.
  - **Playwright's offline mode works with the service worker:** load the pages once online and wait for `navigator.serviceWorker.ready` before going offline.
- Building (learned in milestone 3):
  - **Balances come only from `poolMath()`** (`shared/src/money.ts`). The server's `loadMoney` feeds it, and every screen, alert, reminder and the CSV read its answer. Never add up payments anywhere else.
  - **Money is in whole cents**, and dates for pay-by, buys-on and quiet hours are camp-time strings (`daytimeAt` for 9 AM to 9 PM).
  - **A toast's text is in the page twice** (the toast and a screen-reader announcement). Find it with `getByRole('status')`.
  - **`pick()` matches the option's whole label**, and escapes it, so labels with brackets like "Pledges (2)" work.
  - **Sheets scroll inside themselves**, so the layout checks measure each open sheet as well as the page (`sheetOverflow()` in `e2e/layout.spec.ts`).
  - **A `<dialog>`'s close event arrives late.** `Sheet` ignores one that arrives after the sheet has opened again; keep that guard if you change it.
  - **Workflows share one checkout.** Give each agent its own files, and have only the orchestrator commit.
- Building (learned in milestone 4):
  - **Two agents building or running e2e at once break each other** (one build deletes the other's `dist`). Take a lock: `flock -x <lock> npm run build`, then `E2E_SKIP_BUILD=1 flock -s <lock> npx playwright test …`. Playwright also empties `test-results` at the start, so give parallel runs their own `--output`.
  - **Automatic posts change counts in tests.** Creating a trip or a pool, renaming someone or confirming a payment posts in chat, so unread counts and "the newest message" in tests include them. `chatKit.ts`'s gang starts from an empty chat.
  - **Post to chat after the change commits**, with `postSystemSafely`, so a chat problem never undoes or fails the change. Use `postSystemOnce` with a key for anything a job could repeat.
  - **Every new kind of change needs a live event**, or open apps miss it: messages bump `rev` (inside the same transaction); emoji, stickers and house GIFs send `chat-assets`.
  - **Chat order is written time, then arrival** (`compareMessages`); unread counts and receipts use arrival (`seq`). Never sort by id.
  - **Guests see by written time**: anything that lists messages must go through `visibleSql` / `canSeeMessage` in `chat/access.ts`, and answer 404 (not 403) for what they can't see.
  - **ffmpeg must be installed** for the server tests (the CI job installs it); Whisper is faked by `server/test/fixtures/fake-whisper.mjs`, which must stay executable.
- Building (learned in milestone 5):
  - **Media tools run as four users, one per lane** (`media` 569 to `media4` 572), through four setuid helpers (`/opt/sandbox/media-sandbox`, `-1`, `-2`, `-3`), so two conversions running at once can't reach each other. `helperFor()` in `server/src/media/tools.ts` picks the helper from the job's lane (`currentLane()`, an AsyncLocalStorage set by the job runner). Startup checks every helper and refuses two that run as the same user. A new heavy lane needs its own user and helper (Dockerfile, both workflows, `SANDBOX_SLOTS`).
  - **The helpers are setuid to the media user, not root**, so `cap_drop: ALL` and `read_only: true` stay, but Docker's `no-new-privileges` must be off, or conversions wait (the log says so).
  - **The sandbox tests need the real helpers:** CI compiles and installs them in `/opt/sandbox-test` (plus two that share a user, for the refusal test). Without them `sandbox.test.ts` skips those tests; locally build them as in `.github/workflows/checks.yml`.
  - **`hls-*` chunks are kept out of the precache** (`web/vite.config.ts`), like MapLibre's worker: hls.js loads only when a video plays.
  - **Chromium answers `canPlayType('application/vnd.apple.mpegurl')` with "maybe"**, so don't use it to pick native HLS: `playsHlsNatively()` (`screens/media/video.ts`) uses native HLS only on Apple's browsers or without MediaSource. Our single-file byte-range playlists are only proven through hls.js and Safari.
  - **Class names collide across screens:** the chat already styles `.media-tile` and `.drop-zone` globally, so Media's are `.mtile*` and `.media-drop*`. Check `styles/chat.css` before naming a class.
  - **The upload queue holds dropped files** for 10 seconds (`MediaQueue.hold`) so "Change trip" can still move them (`moveTo`); tests that drop files and expect uploads at once must wait the hold out or change trip first.
  - **Going offline on purpose logs failed requests**; tests that use `context.setOffline` filter those (`offlineProblems()` in `e2e/media-more.spec.ts`) and nothing else.
  - **Real processing in tests needs libvips (`libvips-tools`, with HEIC support) and ffmpeg** in both the server and e2e jobs; test photos and videos are made in the test (`ffmpeg -f lavfi`, `pngBytes`) or come from `server/test/fixtures/`.
  - **`kill(-1, …)` returns 0 even when every process refused (EPERM)**, so "kill until ESRCH" never ends. The sandbox helper's reaper kills as the media user, then checks `/proc` for that user's live processes.
  - **A tool inherits the app's supplementary groups** (the setuid helper can't drop them without `CAP_SETGID`), so work folders can't be closed per lane by group: they're 01733 with inputs 0644 for every media user, protected by their random names. The helpers refuse (exit 126) while the app is in another media user's group, so never add `group_add` to the YAML; CI's second sandbox run (`setpriv --groups`) proves the refusal.
  - **Location goes on upload, and again on download** (`server/src/media/strip.ts`, `location.ts`): `openOriginal` calls `stripLocation` first, which rewrites the original as a new stored file (the store's chunks can't be rewritten in place: that would reuse a nonce), swaps it in, deletes the upload, and sets `location_stripped_at` so a retried job doesn't do it twice; `sha256` stays the uploaded file's. Downloads blank in place again (same length, so Range and zip sizes hold). Never send an original through `/api/files` (it refuses originals). It runs on the main thread, so every scan must stay linear and bounded (no `indexOf` from each match to the end, no regex that can backtrack over the text), and within the file's one budget (`Scan`): count every loop with `spend()`, read only through the `Scan`, and keep patches with `add`/`addAll`, never `push(...list)` (past about 125,000 arguments it throws). The patches are flattened so none overlap; `location.test.ts` times crafted XMP and crafted sample tables, pictures and recordings (big ones made on demand with `sparseFile`). Its files are built byte by byte in `locationKit.ts`, since CI has no exiftool or ImageMagick.
  - **Tag alerts are remembered in `media_tag_alerts`**, not looked up in `notifications` (maintenance prunes read alerts after 180 days).
  - **`exiftool -o out -overwrite_original in` moves `in`:** never point it at a fixture.
  - **Queued requests say who they're for** (`x-dg-user`, `RequestOptions.as` in `api/client.ts`, `httpTransport(…, as)`): Media uploads, the duplicate check, saving an item, chat uploads and chat sends. A mismatch is a 401, so anything new that sends later on someone's behalf should carry it too.
  - **The upload queue runs in one tab per person** (Web Lock `dg-media-queue:<userId>` and BroadcastChannel `dg-media-queue`); other tabs show it and hand it their files. Each e2e person has their own browser context, so tests aren't affected, but a second page in the same context doesn't run the queue. A tab taking over holds what other tabs send until it runs the queue. Followers keep files they added until a `state` shows them finished, or a running tab that showed or acknowledged them (`took`) leaves them out (removed). A running tab that hasn't shown them yet (each `state` carries `leader`, new on every takeover) gets them again, up to 5 times per running tab; one showing a `needs-file` entry whose file a follower has gets a `repick` with the file. Taps in a tab that is taking over wait in `held` until it runs the queue.
  - **Saving an upload the server threw away answers 404 on the `uploadId` field**; the web queue uploads the file again only then, not on a missing trip's 404.
- Building (learned in milestone 6):
  - **Results are secret until revealed, everywhere.** Anything that shows votes, voters, per-nominee counts or winners must go through `revealedCategoryIds` (`server/src/prizes/access.ts`), including counts that change as people vote (a profile's "votes cast" counts only revealed categories; turnout lives in `prize_turnout` so removing a nominee can't lower it). The secrecy tests in `prizesResults.test.ts` and `prizesTv.test.ts` read the raw JSON for names.
  - **The room sees the ceremony.** Presenter mode and the TV pass `group` to the views, which drops photos and quotes any guest going can't see, and earlier trips' winners unless every guest can see that trip. A phone's own view uses only the viewer's access.
  - **A message or photo used in Prizes is locked**: when you add or remove a nominee or evidence, call `prizeUseChanged` so the chat message (Edit, Unsend) and the Media item (Delete) update live; when a used item is hidden, removed or restored, `prizeItemsChanged` refreshes Prizes.
  - **Quotes are copied as plain text** (`quoteOf`: formatting dropped, spoilers ▒▒▒); never show a stored quote through the chat's formatter.
  - **The TV cookie reaches only `/api/tv/*`**, and `/api/tv/files/:id` serves only the files `tvFileIds` finds in the current view's media fields (never a regex over the JSON).
  - **No libvips locally?** Small shell scripts over ffmpeg can stand in for `vipsheader`/`vipsthumbnail`/`vips` for e2e uploads (not HEIC; milestone 6 wrote them in its scratchpad, not the repo). Put it on PATH only for e2e: with it, the server's vips tests run and fail, while without it they skip. CI has the real tools.
  - **Prize specs make many people and trips in `beforeAll`**: under load that takes over a minute, so they set `test.setTimeout(180_000)` there.
  - **Prizes and Vote share one route component** (`prizes` and `prizes/c/:id` both render `Prizes`), so the desktop two-column page isn't remounted when a category is picked; Root skips its scroll reset between them.
