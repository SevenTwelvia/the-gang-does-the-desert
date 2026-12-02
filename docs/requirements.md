# The Gang Does the Desert — Requirements & Decisions

_Status: requirements interview in progress. Nothing is built yet._
_Last updated: 2026-12-02_

This is the living record of what the app must do, as decided by the owner in the requirements interview.
"Default" means the builder's proposed answer for something not yet asked. Each default stands until the owner vetoes it.

---

## 1. The brief

A private app for 10–20 close friends to **plan, prepare for, and document a yearly desert camping trip**.
It starts as a web app built to become iOS/Android apps later, and it is self-hosted on the owner's TrueNAS server.

| Page | Purpose |
|---|---|
| **Home** | Current and past trips (dates, description, image), weather forecast and history for the trip dates, distance and driving directions on demand |
| **Money** | Money "pools" and expenses. People pledge, pay, and confirm payments; notes and photos (receipts, items) are attached |
| **Media** | Photos and videos with descriptions, organized per trip |
| **Chat** | Group chat with great GIF support, modern chat features, voice notes and pinned messages |
| **Prizes** | "Desert Olympics" voting: winners and "loser" awards in categories like Best Camp Addition, Drunk King, Funniest and Best Explosion |

The app must look modern, be easy to use, and put data security first.

---

## 2. Foundations

| # | Decision | Notes |
|---|---|---|
| F1 | **Encrypted server, not end-to-end.** HTTPS everywhere plus encryption at rest: an encrypted ZFS dataset *and* app-level encryption of every stored file and message. | The server can make thumbnails, transcode video, search, and show notification previews. This protects against stolen drives, leaked backups and anyone browsing the NAS. It does not protect against someone with root on the running server. |
| F2 | **Public HTTPS on the owner's domains** through the existing **Nginx Proxy Manager** on TrueNAS. Only port 443 is exposed. | Still to check: CGNAT. WebSocket support must be enabled on the NPM proxy host. |
| F3 | **Host-agnostic.** The app must work on whatever hostname(s) NPM routes to it (e.g. `desert.domain1.com` and `desert.domain2.gg`), with no domain hardcoded. | Logins, passkeys, home-screen installs and push subscriptions are each tied to one address, so someone using two addresses signs in on each. The future native apps will ask for a server address on first launch. |
| F4 | **Mobile-first installable web app (PWA) now**, wrapped with Capacitor for the App Store and Play Store later. | |
| F5 | **Spotty, weak phone signal at camp** (no Starlink). | Uploads resume, actions queue and retry, and the essentials are cached. |
| F6 | **Timeline:** the next trip is about 8 weeks out (late Jan 2027). **All five pages launch to the group together** before the trip, then get iterated on. | |
| F7 | **The maintainer** (the owner) is comfortable with TrueNAS and Docker but does not write code. | Updates are one click or one command, the tech stays mainstream, and the ops docs are written for a non-developer. |
| F8 | **Phones are a good mix of iPhone and Android.** | Test both equally. iPhone web apps have the most limits. |
| F9 | **Start completely fresh.** Nothing from before the app is imported: no old media, chat, trips or past winners. | |

---

## 3. People, access & security

- **Sign-in:** passkey (Face ID / fingerprint), with a password as backup. Sessions last months on a person's own devices.
- **Joining:** admin-created, single-use invite links or QR codes that expire.
- **Permissions:** members create things (pools, uploads, pins, suggestions). The creator, a trip organizer or an admin edits or deletes them.
- **Roles:**
  - **2–3 admins** manage members and the server.
  - Each trip can also have **1–3 trip organizers**, who edit its details, run its Desert Olympics (categories, voting, ceremony) and can manage any of its pools.
- **Attendance:** each trip has an RSVP of *going* or *not going* (no arrival or departure days).
- **Visibility:** members see **all** trips, including years they skipped. Pledging and voting are limited to that trip's attendees.
- **Guests (one-time partners and friends):**
  - Guests see only the trips they RSVP'd *going* to, and they keep that access forever.
  - In the main chat, a guest sees only their **trip window**: from their RSVP until **1 week after the trip ends**. Admins can adjust the window per trip.
  - A banner tells members when guests can see the chat.
- **Leaving or removal:** the person's content stays and their access ends.
- **Unlock after a reboot or power cut:** automatic. Keys live on the boot drive, separate from the data.
- **Backups:** TrueNAS snapshots only, with no off-site copy. ⚠️ Losing the NAS means losing the data. An off-site copy can be added later without code changes.
- **Notifications:**
  - On by default for every chat message, money (new pools and reminders), prizes (voting and results), and a digest of new media. @mentions always notify.
  - Everyone can mute any notification type, granularly.

## 3a. Cross-cutting rules

- **Items used in several places:** an item that is also in use somewhere else (a trip cover, Desert Olympics evidence, a Money receipt) **can't be deleted** until it's removed from those places.
- **Works offline at camp** (on top of trip info, the last-loaded weather, directions to the off-ramp, and queued chat messages):
  - recent chat history (and the pins)
  - previews of this trip's photos
  - Money: viewing pools and balances, and tapping "I paid" (queued until there's signal)
  - Prizes: casting or changing votes (queued until there's signal, before the deadline)
- **Outside services:** only what's needed, routed through the NAS.
  - Weather, map tiles and route lookups are proxied, so providers see the server rather than friends' phones.
  - **GIF search is the one exception:** it goes straight from phones to GIPHY, because GIPHY's rules require it.
  - Push notification contents are encrypted, so Apple and Google can't read them.
  - No analytics, no ads, and no outside fonts or CDNs.

## 4. Home

- **Camp location:** the same exact camp spot every year, always in the **US**.
- **Directions** go only to the **closest paved-road off-ramp**. No campsite pin is stored; guests find their own way from the off-ramp.
- **Getting there:** a hand-off to Google Maps, Apple Maps or Waze, plus an in-app route preview (route line, miles and drive time).
- **In-app map:** online only, with nothing stored. Map and route requests are proxied through the NAS, so providers see the server rather than friends' phones.
- **Distance:** "You → camp (off-ramp)" only.
- **Weather** (Open-Meteo plus the US National Weather Service):
  - Highs and lows, wind and gusts, rain chance **and rainfall amounts**, dust and air quality, UV and heat, sunrise/sunset/twilight, and moon phase for stargazing.
  - A real forecast within about 16 days; typical weather for the same dates in past years before that. Past trips show the weather that actually happened.
- **NWS warnings:** a banner on Home and a push alert to attendees.
- **Home modes:** *before* (countdown and planning), *during* (today's conditions first), *after* (recap until the next trip is created).
- **Trip record:** dates, location (the off-ramp point), description, cover image, **name/theme**, and **post-trip recap**.

## 5. Money

- **Chipping in:** a pool can use **pledge any amount**, **even split among attendees**, or **opt-in split** (only people who tap "I'm in"). There are no custom per-person amounts.
- **Collector:** the creator picks who collects the money (themselves by default) and can hand it off later.
- **Payment confirmation:** the payer taps **"I paid"**, then the collector taps **"Got it"**.
- **Pay buttons:**
  - Venmo, Cash App and PayPal open with the amount prefilled where the app supports it. These links must be tested on real phones.
  - Zelle and Apple Cash show the person's handle with a copy button.
  - The app never moves money.
- **Summary:** per-person totals, e.g. "You owe Mike $40 (firewood $25 + ice $15)". There is no cross-person netting.
- **Visibility:** everyone sees everything (pledges, payments, receipts, notes).
- **When the final cost differs from the goal:** shares are recalculated. Overpayers see a refund owed to them. Pledge pools refund any extra in proportion to what people pledged.
- Each pool has notes and photos (receipts and items).

## 6. Media

- **Built into the app** (not Immich), so app-level encryption covers originals and derived copies.
- **Uploads:** full quality, resumable, and sent whenever the app is open with signal, photos before videos.
- **Storage:** originals plus web-friendly copies (thumbnails, previews, transcoded video).
- **Organization:** a **timeline by day** for each trip, sorted by capture time.
- **Take-downs:** the uploader or an admin can hide or delete an item. Anyone else can send a private take-down request. Deleted items wait in a 30-day trash.
- **Limits:** a generous per-file cap (about 10 GB) and no per-person quota.
- **GPS location is removed on upload,** so there is no photo map.
- **Chat photos and videos** have an "Also add to Media" toggle, on by default during trip dates. GIFs and stickers never go to Media.
- **Extras:** reactions and comments; favorites with an automatic "Best of" album.
- **Finding things:** filter by uploader, tag people, and hashtags or labels. There is no automatic face grouping.
- **Downloads:** any member can download originals, or zips of a selection or a whole trip.

## 7. Chat

- **One main group chat** for members. Guests get the trip-window access described in section 3. There are no DMs or channels.
- **Baseline features:**
  - quoted replies, emoji reactions, edit and unsend, @mentions and @everyone
  - read receipts, typing indicators, link previews (fetched by the server), polls, search
  - photo and video attachments, GIFs, voice notes, pinned messages
- **Extras:** **threads**, **custom emoji and stickers**, **live location sharing** (in the web app it only updates while the sharer has the app open).
- **Voice notes:** listen before sending, plus **private transcripts generated on the NAS** (Whisper). Feasibility depends on the NAS hardware.
- **GIFs:** **GIPHY search** plus a **house GIF library** stored on the NAS. The rating allows **everything up to R**.
  - ⚠️ GIPHY's free key allows about 100 searches an hour for the whole group.
  - ⚠️ GIPHY's terms likely require phones to fetch directly and forbid caching on the NAS.
- **Pins:** anyone can pin. The 3 newest show in a top banner, with the full list one tap away. Pins are saved for offline use.
- **Automatic chat posts:** money updates, prize alerts (spoiler-free: no winners named before the ceremony), and countdown/reminders.

## 8. Prizes — Desert Olympics

- **Results:** **one winner per category**, plus **dedicated "loser" categories** (e.g. Worst Tent Setup).
- **Ballots** are secret while voting is open. Every ballot is **revealed with the results at the ceremony**.
- **Rules:** no voting for yourself, skipping categories is allowed, guests can vote and win, and **votes can be changed until voting closes**.
- **Voting window:** opens on the trip's start date and closes at **10 PM camp time the night before the trip ends**. Admins can change the close time per trip.
- **Ceremony:** **host-led**, one category at a time (drumroll, then the winner, then the ballots), shown on any screen. Phones with signal follow along live.
- **Open vote plus evidence:** anyone can attach photos, videos or chat messages to a person in a category.
- **History:** a **Hall of Fame**, trophies on profiles, and an all-time leaderboard.
- **Categories carry over** from year to year. Members suggest or add categories, admins finalize the list, and it locks once voting opens.

## 9. Look & feel

- **Clean and minimal** (Apple-like), letting the photos do the talking.
- Light or dark **follows the phone**, with a manual override.
- **Tone:** playful where it fits (Prizes, empty screens, reminders), clear and straight in Money and settings.
- **Clickable mockups of key screens** come first, for the owner to approve before building.

---

## 10. Still open

Interview rounds still to come:
- **Cross-cutting:** deletion and trash, search, the current-trip rule, and alerts for people without notifications.
- **Chat:** late messages, camp data mode, retention, edit/unsend windows, lock-screen previews, mute controls, voice-note length, calls.
- **Money:** how expenses work, unpaid debts after a trip, pool fields, pledge changes, receipts, change history.
- **Prizes:** nominee types, voting method, late ballots, ties.
- **Ops:** key custody, CGNAT fallback, updates, protections, monitoring, budget, upload speed, profile fields.
- **Design:** app name, short name, icon, landing tab, badges, devices, onboarding, profiles, naming.
- **Opt-in extras.**

Things the owner needs to supply in writing:
- Exact trip dates and the off-ramp location.
- TrueNAS version and hardware (CPU or GPU, RAM, free space, UPS).
- The full category list.
- Admin names.

## 11. Risks & gotchas noted so far

- **iPhone web-app limits:** push only works after "Add to Home Screen"; nothing runs in the background, so uploads and queued messages only move while the app is open; there's no share-sheet entry and no vibration.
- **Invite and recovery links open in Safari on iPhone,** not in the installed app. Onboarding must handle that.
- **Passkeys are bound to a domain,** and the app name and icon are fixed at install. Finalize the domain(s), name and icon before friends install.
- **Snapshots-only backups:** a dead or stolen NAS loses everything. The encryption keys must also be exported and stored safely, or even the snapshots are unreadable.
- **GIPHY limits and terms** (see Chat).
- **No signal, no map:** the map and route preview need signal, so directions should be checked before losing coverage.
- **Future App Store requirements:** Apple requires in-app account deletion and tools for reporting and blocking user content.
- **Fireworks on BLM land** are banned year-round in Southern California and Arizona, and under fire orders in Nevada and Utah. FYI only; it depends on where the camp is.
