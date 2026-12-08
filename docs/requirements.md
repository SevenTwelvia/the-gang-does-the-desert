# The Gang Does the Desert — Requirements & Decisions

_Status: interview complete; clickable mockups delivered and reviewed (section 10); every mockup question answered (section 14a); architecture approved by the owner (section 13, Dec 4). Nothing is needed from the owner before the build (section 14). Build under way: accounts, invites and passkeys, trips and weather, Money, Chat, Media, and Prizes and the ceremony are done; see docs/HANDOFF.md._
_Last updated: 2026-12-06 (Prizes and the ceremony built; its defaults in §12 are for the owner to veto)_

This is the living record of what the app must do, as decided by the owner in the requirements interview.

- **Decided** items are the owner's answers.
- **Defaults** (section 12) are the builder's proposals for minor points that weren't asked. Each stands unless the owner vetoes it.
- **Proposed** items (section 13) still need the owner's OK.

---

## 1. The brief

A private app for 10–20 close friends to **plan, prepare for, and document a yearly desert camping trip**.
It starts as an installable web app built to become iOS/Android apps later, and it is self-hosted on the owner's TrueNAS server.

| Page | Purpose |
|---|---|
| **Home** | The current and past trips, weather for the trip dates, distance and directions to the paved-road off-ramp nearest camp |
| **Money** | Money pools. People pledge, pay and confirm; receipts and notes are attached |
| **Media** | Photos and videos with descriptions, organized per trip |
| **Chat** | One group chat with GIFs, modern chat features, voice notes and pins |
| **Prizes** | "Desert Olympics" voting, a host-led awards ceremony, and a Hall of Fame |

The app must look modern, be easy to use, and put data security first.

---

## 2. Foundations

| # | Decision | Notes |
|---|---|---|
| F1 | **Encrypted server, not end-to-end.** HTTPS everywhere plus encryption at rest: an encrypted ZFS dataset *and* app-level encryption of every stored file and message. | The server can make thumbnails, transcode video, search and show notification previews. This protects against stolen drives, leaked snapshots and anyone browsing the NAS. It does not protect against someone with root on the running server. |
| F2 | **Public HTTPS on the owner's domains** through the owner's existing **Nginx Proxy Manager** (NPM). Only port 443 is exposed. | Port forwarding already works for other apps, so CGNAT isn't an issue. WebSocket support must be enabled on the NPM proxy host. |
| F3 | **Host-agnostic.** The app must work on any hostname(s) NPM routes to it (e.g. `desert.domain1.com` *and* `desert.domain2.gg`). No domain is hardcoded unless absolutely necessary. | No hostname is configured anywhere: point as many domains or subdomains at it as you like (owner, Dec 4). An optional allow-list environment variable can limit which hosts it answers. Passkeys, home-screen installs and push subscriptions are each tied to the address they were made on. The future native apps will ask for the server address on first launch. |
| F4 | **Mobile-first installable web app (PWA) now**, wrapped with Capacitor for the App Store and Play Store later. | |
| F5 | **Good signal at camp; the drive there can be spotty** (owner, Dec 3). | Trip info and directions are saved for offline use on the drive; chat retries sends and uploads resume automatically. Offline voting, saved photo previews and offline "I paid" are dropped (owner, Dec 3). |
| F6 | **Timeline:** the next trip is about **8 weeks** out (late Jan 2027). **All five pages and the chosen extra launch to the group at once** before the trip, then get iterated on. | |
| F7 | **The maintainer** (the owner) is comfortable with TrueNAS and Docker but does not write code. | Updates are one click, the tech stays mainstream, and the ops docs are written for a non-developer. |
| F8 | **Phones are a good mix of iPhone and Android.** Laptops, tablets, a TV for the ceremony, and computers for big uploads are also used. | Test iPhone and Android equally. Real desktop and tablet layouts are needed. |
| F9 | **Start completely fresh.** Nothing from before the app is imported: no old media, chat, trips or winners. | |
| F10 | **Home internet upload speed: 1 Gbps.** | Full-HD streaming for everyone away from home. |
| F11 | **Budget:** whatever it takes. | Cost is not a constraint for services; Apple's developer program is fine later. |

---

## 3. People, roles & access

- **Sign-in:** passkey (Face ID / fingerprint), with a **username and password as backup**. No email address is stored.
- **Joining:** **admin-created, single-use invite links or QR codes** that expire.
- **Roles:**
  - **2–3 admins** manage members and the server.
  - Each trip has **1–3 trip organizers**, who edit its details, run its Desert Olympics and can manage any of its pools.
  - **Members** create things (pools, uploads, pins, category suggestions). Their items are edited or deleted by the creator, a trip organizer or an admin, except uploads: only the uploader or an admin edits, hides or deletes those (section 7).
- **Attendance:** each trip has an RSVP of **going / not going** (no arrival or departure days).
- **Visibility:** members see **all trips**, including years they skipped. Pledging and voting are limited to **that trip's attendees**.
- **Guests (one-time partners and friends):**
  - Guests see **only the trips they RSVP'd "going" to**, and they keep that access **forever**.
  - In the main chat, a guest sees only their **trip window**: from their RSVP until **1 week after the trip ends**. Admins can adjust the window per trip.
  - A banner tells members when guests can see the chat.
- **Leaving or removal:** the person's **content stays and their access ends**.
- **Names:**
  - Everyone enters their own name at setup. There is also a **nickname that anyone in the group can change**; a chat note announces each change and the history is kept.
  - The **nickname is shown first** everywhere; tap a person to see their real name.
- **Profiles** show a photo, name and nickname, payment handles (Money), a **trophy case**, **years-attended badges**, **uploads and stats**, and **reigning-champion flair** (e.g. a crown and "Drunk King 2027" until the next ceremony).
  - No private details are stored (phone, medical, vehicle and food were all left out). The one exception: a Zelle or Apple Cash handle, which is a phone number or email, if someone chooses to add one as a pay handle (owner, Dec 3).
- **Security:**
  - Rate-limited sign-in.
  - **Alerts when an account signs in on a new device.**
  - **Automatic blocking** of addresses that scan the app or keep failing to sign in.
  - No geo-blocking. Admin tools work from anywhere.
- **Unlock after a reboot or power cut:** **automatic.** The keys live on the boot drive, separate from the data.
- **Key backup:** the **owner plus one trusted friend** each hold a copy of the master key (e.g. a printed recovery sheet).
- **Backups:** **TrueNAS snapshots only** (no off-site copy). ⚠️ Losing the NAS means losing the data. An off-site copy can be added later without code changes.
- **Monitoring:** none (the owner's choice).
- **Updates:** the **owner clicks Update** in TrueNAS. Nothing changes without them.

## 4. Cross-cutting rules

- **Offline (for the drive).** Camp has good signal, so only these work with no signal (owner, Dec 3):
  - trip info, the last-loaded weather, and directions to the off-ramp (the hand-off to your maps app)
  - chat messages written without signal, which send automatically later
  - uploads, which pause and pick up where they left off
  - **Dropped:** offline voting, saved photo previews, offline "I paid", and offline chat history and pins. These need signal.
- **Queued messages and uploads** send whenever the app is open with signal. iPhone web apps can't send in the background.
- **Deleting:** deleted items disappear for everyone, sit in a **30-day trash** (restorable), then are **permanently erased**. NAS snapshots may keep copies until they expire.
- **Items used in several places:** an item used somewhere else (trip cover, prize evidence, Money receipt) **can't be deleted** until it's removed from those places.
- **Search:** **one app-wide search** covering chat, media captions and tags, pools, and prize evidence.
- **The "current trip":** the last trip stays current (Home recap; uploads go to it) **until the next trip is created**. Then the app switches to the countdown.
- **Outside services:** only what's needed, routed through the NAS.
  - Weather, map tiles and route lookups are proxied, so providers see the server rather than friends' phones.
  - **GIF search is the one exception:** it goes straight from phones to GIPHY, because GIPHY's rules require it.
  - Push contents are encrypted, so Apple and Google can't read them.
  - No analytics, ads, outside fonts or CDNs.
- **Notifications:**
  - **On by default** for every chat message, money (new pools and reminders), prizes (voting and results), a digest of new media, and trip alerts (details changed, get-ready reminders, RSVP nudges, new trip announced). @mentions always notify.
  - Everyone can **mute anything**.
  - **Lock-screen previews:** each person chooses (name and text, name only, or generic). The default is name and text.
  - **Friends without push** (e.g. no Home Screen install on iPhone) see alerts **in the app only**. No email or SMS.

## 5. Home

- **Location:** the **same exact camp spot** every year, always in the **US**.
- **Directions go only to the closest paved-road off-ramp.** No campsite pin is stored; guests find their own way from there.
- **Getting there:** a hand-off to **Google Maps / Apple Maps / Waze** for turn-by-turn, miles and drive time. The app doesn't ask for your location.
- **Weather** (Open-Meteo plus the US National Weather Service):
  - Highs and lows, wind and gusts, **rain chance and rainfall amounts**, **dust and air quality**, **UV and heat**, **sunrise/sunset/twilight**, and **moon phase for stargazing**.
  - A real forecast within about 16 days; beyond that, 10-year averages for the same dates, marked as averages in the same day list. Until the trip ends, the travel days (the day before and the day after) are shown too. Past trips show the weather that actually happened on the trip's days.
- **NWS warnings:** a **banner on Home and a push alert** to attendees.
- **Home modes:**
  - **Before:** countdown and planning.
  - **During:** today's conditions first.
  - **After:** recap until the next trip exists.
- **Trip record:** dates, off-ramp location, description, cover image, **name/theme**, and a **post-trip recap that is automatic** (Desert Wrapped, winners, Best of; no written recap).
- **Next trip:** **admins and the current trip's organizers** create the next trip and appoint its organizers.

## 6. Money

- **Pools** collect money for something. Every pool starts open and is marked bought later (there are no "already bought" pools: removed by the owner, Dec 8).
- **Chipping in:** each pool uses **pledge any amount**, **even split among attendees**, or **opt-in split** (only people who tap "I'm in"). On an opt-in split, anyone can **set their own amount** (they use more or less than the others); the rest of the cost is split evenly among everyone else who's in. An amount has to fit in what isn't spoken for yet. If nobody is left to take the rest, or the final cost comes in under the amounts set, the amounts set scale to fit the final cost (owner, Dec 8).
- **Admins** (only admins, not organizers) can set anyone's pledge or opt-in amount, opt them in or out, even once the pool is bought (the person is told); **mark someone paid** (cash at camp, say: it counts at once, with no "I paid" and no Received, and both people are told; the collector or an admin can undo it, which takes it away); and tap **Received** or undo it for whoever was paid, except on a payment they sent themselves. Only the person paid taps "Not received" (owner, Dec 8).
- **Pool fields:** name, goal, notes and photos, **pay-by deadline**, **itemized list**, **comment thread**, and **store/product link**.
- **Collector:** the creator picks who collects (themselves by default) and can hand it off later.
- **Pledges:** people can **change** or **withdraw** a pledge until the purchase, **pay in installments**, and **pay for someone else**.
- **Payment confirmation:** the payer taps **"I paid"**, then the collector taps **"Received"** (each installment is confirmed; the buttons were "Got it" / "Didn't get it" until Dec 8, renamed because "Got it" read like a dismiss button). **A payment only counts as paid once the collector taps "Received"**; until then it shows as waiting. The collector can instead tap **"Not received"**, which privately asks the payer to check (owner, Dec 3).
- **Pay buttons:**
  - **Venmo, Cash App and PayPal** open with the amount prefilled where supported. These links must be tested on real phones, with a copy fallback.
  - **Zelle and Apple Cash** show the person's handle partly hidden, with a copy button. Adding one is optional, and it is never used for sign-in or alerts (owner, Dec 3).
  - The app never moves money.
- **Summary:** **per-person totals**, e.g. "You owe Mike $40 (firewood $25 + ice $15)". There is no cross-person netting.
- **Visibility:** **everyone sees everything**, and a **change history is visible to everyone**.
- **When the final cost differs from the goal:** shares are **recalculated**. Overpayers see a refund owed to them. (Pledge pools have no goal: see below.)
- **Debts after a trip** stay on that trip, with reminders, until they're paid or the collector forgives them.
- **Receipt extras** (required receipts, auto-reading totals, payment screenshots, item photos in Media): **skipped**, so receipts stay optional.

## 7. Media

- **Built into the app** (not Immich), so app-level encryption covers originals and derived copies.
- **Uploads:** full quality, **resumable**, and sent whenever the app is open with signal, photos before videos.
- **Storage:** **originals plus web-friendly copies.**
- **Organization:** a **timeline by day** for each trip, sorted by capture time.
- **Take-downs:** the **uploader or an admin** can hide or delete an item. Anyone else can send a **private take-down request**. Deleted items go to the 30-day trash.
- **Limits:** a generous **per-file cap (~10 GB)** and no per-person quota.
- **GPS location is removed on upload,** so there is no photo map.
- **Chat photos and videos** have an **"Also add to Media" toggle**, on by default during trip dates. GIFs and stickers never go to Media.
- **Extras:** **reactions and comments**; **favorites with an automatic "Best of" album.** There is no slideshow or auto highlight reel.
- **Finding things:** **filter by uploader**, **tag people**, and **hashtags or labels.** There is no automatic face grouping.
- **Downloads:** any member can download **originals, or zips** of a selection or a whole trip.
- **Guests** can upload, comment on, favorite and download the media of the trips they went on.
- **Prizes from a photo or video:** **Nominate for Photo of the Trip** (never on your own) and **Use as prize evidence** (attach it to an existing nominee), on phone and desktop (owner, Dec 4).

## 8. Chat

- **One main group chat** for members. Guests get the trip-window access described in section 3. There are no DMs, channels or calls.
- **Features:**
  - quoted replies, **threads**, emoji reactions, edit and unsend, @mentions and **@everyone**
  - read receipts, typing indicators, link previews (fetched by the server), polls, search
  - photo and video attachments, GIFs, voice notes
  - **pins** (anyone can pin; the 3 newest rotate in a one-line banner, one at a time, with the full list one tap away; owner, Dec 3)
  - **custom emoji and stickers**
  - **live location sharing** (in the web app it only updates while the sharer has the app open)
- **Edit and unsend:** **anytime, leaving a trace** ("edited" / "message deleted"). Unsent messages go to the trash.
- **Opening the chat** jumps to your **first unread message**, marked **"New messages"**, with a **"Jump to latest"** button (owner, Dec 4).
- **Late messages** (written offline, sent later) appear **back where they were written**.
- **Loading at camp:** **always load everything** (no camp data-saver mode).
- **History:** kept **forever**. There are no disappearing messages.
- **GIFs:** **GIPHY search** (with GIPHY's required attribution) plus a **house GIF library** stored on the NAS. The rating allows **everything up to R**.
- **Voice notes:** up to **5 minutes**, with **listen before sending** and **private transcripts made on the NAS** (Whisper).
- **Mute tools:** mute for a while (1 h, 8 h, until tomorrow, or for good), **mentions-only mode**, and **@mentions and @everyone break through mutes** (owner, Dec 3). There are no in-app quiet hours.
- **Automatic chat posts:** kept to a minimum (owner, Dec 8, 2026: too much noise): only **a new trip**, **nickname changes** and **the ceremony starting.** Everything else (money, trip edits, reminders, the countdown, voting and results) reaches people by alert only.

## 9. Prizes — Desert Olympics

- **Results:** **one winner per category**, plus **dedicated "loser" categories** (e.g. "Worst Tent Setup").
- **Who can be nominated:** members, **teams of members**, **write-ins** (pets, objects, "the wind"), **trip photos and videos**, and **chat messages** ("Quote of the Trip").
- **Voting:** **pick one per category**, and the most votes wins.
- **Rules:** **no voting for yourself**, **skipping categories is allowed**, **guests can vote and win**, and **votes can be changed until voting closes.**
- **Nominating:** **anyone going can add nominees until voting closes**, but **nobody can nominate themselves**, including **their own photos, videos and chat messages** (owner, Dec 3) and teams they're on.
- **Ceremony screen:** the group has a **projector with Google TV** that can show the app.
- **Voting window:** opens on the **trip's start date** and closes at **10 PM camp time the night before the trip ends**. Organizers and admins can change the close time per trip (owner, Dec 3).
- **Voting needs signal** (no offline ballots; owner, Dec 3).
- **Ballots** are **secret while voting is open** and are **all revealed with the results at the ceremony.**
- **Ceremony:** **host-led**, one category at a time (drumroll, then the winner, then the ballots). It runs on any screen, including a TV, and everyone's phones follow along live.
- **Evidence:** anyone can attach photos, videos or chat messages to a nominee in a category, **except to a nominee they're part of** (owner, Dec 3).
- **Ties** produce **co-winners**.
- **History:** a **Hall of Fame**, trophies on profiles, and an all-time leaderboard.
- **Categories carry over** from year to year. Members **suggest** categories and +1 each other's suggestions; **organizers and admins add** them to the list (owner, Dec 3) and finalize it, which closes suggestions, and it **locks when voting opens.**

## 10. Look, feel & UX

- **Style:** **clean and minimal** (Apple-like), letting the photos do the talking.
- **Trip photos:** a **big hero photo** on Home, with the **app's accent color taken from that year's photo** (checked for readability).
- **Light or dark** follows the phone, with a manual override.
- **Tone:** **playful where it fits** (Prizes, empty screens, reminders), clear and straight in Money and settings.
- **Name:** "**The Gang Does the Desert**" in the app and "**Desert Gang**" under the home-screen icon.
- **Icon and logo:** designed by the builder and approved with the mockups.
- **Navigation:** a bottom tab bar on phones (Home, Money, Media, Chat, Prizes) and a sidebar on desktop. The app **always opens on Home.**
- **Badges:** **Chat** (unread count), **Money** (you owe money or need to confirm a payment), **Prizes** (a vote is waiting), **Media** (new uploads).
- **Simplicity:** a **standard modern app** that respects the phone's text-size setting.
- **Density (Dec 3):** **data-dense, but never a slog.** Each screen's key information should fit on about one phone screen, using compact rows, tables, tabs and tap-to-expand detail instead of long stacks of big cards. Direction picked from the pilot: **"A with a little bit of B"**: compare-at-a-glance tables and rows with tap-to-expand detail, and focused tabs or big-number summaries where one thing has several facets.
- **Install:** **nudge, don't force.** A friendly install banner with steps stays until the app is installed; on iPhone it's required for notifications.
- **Onboarding:** **photo and nickname**, then an **install guide**, **turning on notifications** (with a test), and a **quick tab tour.**
- **Process:** **clickable mockups of the key screens come first**, for the owner to approve before building.
  - **Delivered:** 53 screens on a private design canvas: https://claude.ai/artifact/93vxUVsGgV2mLQe3wHk8dd (one page per tab, plus onboarding, profile & admin, Desert Wrapped, desktop & TV, and look & icon). All names, amounts, dates and photos are sample data; the scenario is the app's second year (2028).
  - **Icon:** **A, sun over dunes** (owner's pick, Dec 3).

## 11. Extras

- **"Desert Wrapped":** after each trip, a swipeable recap story with top photos, winners, money totals and chat stats. **Built before the trip.**
- Considered and **not chosen:**
  - offline emergency card, quick status buttons, copying last year's pools, a "My devices" list
  - hiding nominations from the nominee, nudging non-voters, a predict-the-winners game, acceptance speeches
  - "On this day" flashbacks, a red night-vision mode, an app lock

---

## 12. Defaults assumed (the owner can veto any)

- **Sessions:** people stay signed in for about a year on their own device (renewed by use).
- **First-run setup:** a fresh install shows a one-time **setup code** in the TrueNAS app logs (or takes one from an environment variable). The first person to open the app enters it and becomes the owner and sole admin, so nobody else can claim an empty install that's already on the internet.
- **Account recovery:** an admin issues a one-time recovery code. It is typed inside the installed app, because links open in Safari on iPhone.
- **Chat:**
  - New members can scroll all past chat.
  - Admins can remove any message (it shows "removed by admin").
  - Basic text formatting (bold, italic, strikethrough, spoiler).
  - Private bookmarks.
  - Voice notes are hold-to-record, with slide-to-lock for long ones.
- **Late messages:** when a late message slots in "where written", a small *"1 earlier message arrived"* chip appears, so it isn't missed.
- **Notifications:**
  - The media digest is batched into at most one notification a day.
  - Each event notifies once. An automatic chat post replaces a duplicate push.
  - Mutes are enforced on the server.
- **Media:**
  - **Playback:** adaptive streaming (360p/720p/1080p HLS), with the original available to download.
  - **Conversion:** iPhone HEIC/HEVC are converted for every browser.
  - **Captions:** edited by the uploader or an admin; a batch caption is copied to each item.
  - **Duplicates:** exact duplicates are skipped with a note ("already uploaded by …").
  - **File types:** phone photos and videos, screenshots, and big camera/drone/GoPro video are accepted. RAW files are not. Live Photos are stored as stills until the native app.
  - **Trip cover:** organizers pick it from Media or upload one. The fallback is the most-favorited photo.
- **Home:**
  - "Typical weather" (the averages) uses the last 10 years.
  - The weather shows the trip's days and the day before and after (travel days), dimmed and never flagged. There's no date picker (owner, Dec 8: travel days instead).
  - Past trips are shown as cards, newest first.
  - Units are °F, mph and miles.
  - Warnings are pushed from 2 weeks before the trip through its end.
  - All trip times are in camp-local time.
- **Money:**
  - USD only.
  - Splits are exact to the cent, with leftover cents assigned consistently.
  - Money opens on "My to-do".
  - Admins can export to CSV.
- **Prizes:**
  - Voting for a team that includes you counts as a self-vote (not allowed).
  - Categories show a name, a one-line description, an emoji, and a "loser award" tag.
  - Evidence can also be a written reason or an item already in Media.
  - Cheating is handled on the honor system.
- **Records:**
  - Trips aren't tied to a calendar year, so two trips in one year would work.
  - Past trips stay editable (description and cover), with changes logged. The recap itself is automatic.
- **Wording:** text the app writes itself (history, activity, notices) never uses he/she, since the app stores no pronouns: "Sandy changed a pledge", "Chef says they paid $13.31".
- **Snapshots:** a TrueNAS snapshot schedule with about 30 days' retention (aligned with the 30-day trash).

**Set while building accounts (Dec 4):**

- **Invite links** last 7 days.
- **The owner** is always an admin, can't be removed and can't leave (handing the app over is a job for the developer, for now). Admins can make other members admins, remove people, and let removed people back in. Only the owner can open the recovery sheet.
- **"Confirm it's you":** changing your username, password or passkeys, leaving the group, making someone an admin, issuing a recovery code and opening the recovery sheet need a sign-in within the last 10 minutes. If it's been longer, the app asks for a passkey or password on the spot.
- **Sign-in limits:**
  - 5 wrong passwords or recovery codes for one username in 15 minutes, then a wait of up to 15 minutes (passkeys still work).
  - An address with 10 failed sign-ins in 15 minutes is blocked for an hour. Scanners are blocked for a day, and so is anyone blocked twice in a week.
  - Addresses on the home network are never blocked.
- **Recovery codes** stop working after 5 wrong tries; an admin issues a new one.
- **After a recovery,** the person's old passkeys stay, so a phone that turns up again still works. The alert about the recovery says how to remove a lost phone's passkey.
- **Signing out** turns off notifications on that device, so the next person on a shared browser doesn't get them.
- **New versions** of the app wait for a tap on "Reload" instead of reloading by themselves, so nobody loses what they were typing.
- **Where the master key lives:** on its own small encrypted dataset next to the data (`desert-gang-keys`), not on the boot drive itself, which TrueNAS keeps for the system. TrueNAS keeps both datasets' unlock keys on its boot drive and unlocks them by itself after a reboot, so unlocking stays automatic and a copy of the data alone can't be read (section 3).
- **Missing or wrong key:** the app stays locked ("Desert Gang is unavailable") until the owner restores the key from the recovery sheet. It never makes a new key while data exists, because that data could never be opened again.

**Set while building trips, Home and weather (Dec 4, milestone 2; the owner kept all of them, Dec 5):**

- **Trips can't overlap.** A new trip, or new dates, that overlap another trip are refused.
- **Deleting a trip:** only before it starts (a mistake, or plans fell through). Once it starts it stays for good; deletions are in the security log.
- **Creating trips:** admins and the current trip's organizers create the next one. The person creating it is picked as an organizer to start with, and can change that.
- **RSVPs:** going or not going. Organizers and admins can fix anyone's answer, even after the trip ("went" / "didn't go"). Everyone else's answer is final once the trip ends.
- **Guests** see the trips they're invited to until those end, and keep only the ones they went to. A guest's RSVP isn't filled in for them. Guests don't see "Create the next trip", and hear only about their own trip. Admins can add a guest from one trip to another in Trip setup.
- **Trip alerts:** a new trip goes to members (an RSVP request). A new name, new dates or a new off-ramp go to everyone going ("details changed"); description and cover edits don't alert anyone. RSVP reminders go to people who haven't answered 21 and 7 days before (only once a trip is at least 2 days old), and a "starts soon: check the forecast and grab directions" reminder goes to everyone going 2 days before. Each is sent once.
- **Weather** is taken at the off-ramp, the only place stored. The camp time zone comes from the weather service for that spot (Pacific until it's known).
- **Weather words:** heat risk uses the NWS heat-index bands on the day's highest "feels like"; air quality uses the EPA categories, with dust shown alongside; a day with gusts of 30 mph or more is "windy"; rain is in inches; the star window starts at full dark, the end of astronomical twilight (until Dec 8 the weather showed "dark by", the end of civil twilight, and "dark skies"). Sun and moon times are worked out in the app for any date.
- **NWS warnings:** a hidden warning comes back only if it gets more serious (warning > watch > advisory, then severity). Changing the off-ramp clears warnings for the old spot.
- **Weather refresh:** the server checks the current trip's forecast and warnings every 15 minutes (soon after a trip is created or its dates or off-ramp change), and keeps forecasts for up to 60 days. If a weather service is down, the last numbers are shown and marked as not refreshed.
- **Map tiles** are cached in the browser for a day.
- **Covers:** resized on the phone to 2,000 pixels on the long side (which also removes the photo's location), up to 4 MB, stored encrypted. The app's accent colour comes from the cover, adjusted where needed so text on it is easy to read (WCAG AA). Until Media exists, a trip without a cover uses the sunset art.
- **Offline:** only trip info, the last-loaded weather and the last route are kept on the phone, and they're cleared on sign-out. The map itself needs signal.
- **Trip limits:** names up to 60 characters, descriptions up to 5,000, trips up to 21 days, 1–3 organizers.
- **Updates:** TrueNAS installs follow the newest release. The private test install can follow `edge` instead, to get each change as it's merged.
- **The container** runs as TrueNAS's `apps` user (568), read-only and with no extra privileges.

**Set while building Money (Dec 5, milestone 3; the owner kept all of them, Dec 5):**

- **Money belongs to a trip.** The Money tab shows the current trip (the one on Home); other trips' pools are on their trip page's Money tab. Debts from earlier trips stay on those trips and show at the bottom of "My to-do" until they're settled.
- **Starting pools:** any member, on the current trip or one that hasn't ended. Guests don't start pools, but they pledge, opt in, pay, comment and can be picked as a collector.
- **Who manages a pool** (edit, mark as bought, change the final cost, hand off collecting, receipt and photos, delete): its creator, its collector, the trip's organizers and admins. Only the collector forgives a debt.
- **A pool's kind is fixed** once it's created.
- **Pledging and opting in** are for people going (guests included), until the pool is marked bought. Then pledges and opt-ins lock (admins can still change them). A pledge or opt-in counts only while the person is going: it drops out if they stop going and comes back if they go again.
- **Even splits** follow the RSVP list as it changes: someone who stops going drops out of the split, and is owed back anything they'd paid. Someone who leaves the group (or is removed) before a trip's first day stays out of its splits; anyone who leaves on or after the first day keeps their share. When a final cost changes, the people whose share changed are told.
- **The collector's own share counts as paid** (they hold the money). After a hand-off, the old collector owes the new one their own share plus any money they already took in for the pool (shown as "your share + $X you collected"), and payments already sent to the old collector stay theirs to confirm.
- **Pledge pools have no goal:** everyone pledges what they can, and the pool's total is the sum of the pledges. Marking it bought locks the pledges at that total (there's no final cost to enter), and each person pays what they pledged. Anyone who paid more than their pledge (say they lowered it after paying) is owed a refund.
- **Refunds:** the collector taps "I sent the refund" and the person taps "Received", like any payment. The person can also tap "Keep it" to let the collector keep the whole refund (it asks first, since it can't be undone, and it's logged).
- **"I paid"** can be any amount up to what's owed ("Pay in parts"). It's spread over that collector's pools by the earliest pay-by date. The payer can cancel it while it's waiting; once confirmed, only the collector can undo Received, which puts the whole payment back to waiting on every pool it covers.
- **When the person to be paid can't open the trip anymore** (they left the group or were removed, or they're a guest and the trip ended without them), nobody can confirm for them:
  - Paying them is refused until someone else collects. Nobody is reminded to pay them, and their pay-by dates leave Coming up and Home. While money is still owed on the pool, it shows a banner, and the pool's creator and the trip's organizers (or the admins, if none of them can open the trip) are told so they hand off collecting. They're told again if the collector loses access again after coming back. What's owed to them shows as "waiting for a new collector" and doesn't count in the Money badge.
  - A payment already waiting for them is the payer's to cancel (then they pay whoever collects now). It shows on their to-do and Home card, counts in their badge, and gets a weekly reminder until it's cancelled. If it was paid for someone else, that person's to-do says so too (not in their badge).
  - A refund to them counts as soon as it's sent. One already waiting for them counts the next time the hourly money job runs in the daytime, and whoever sent it is told. A refund they marked "Not received" stays with the sender, and "I did send it" then counts it. If they can open the trip again later (an admin brings them back, or their RSVP is fixed), they can undo a refund that counted without being confirmed, like any Received.
- **When the person who paid can't open the trip anymore,** nobody can answer a "Not received" on their payment, so it's cancelled and logged (by the hourly job, or straight away if it's tapped after they left), and the person paid is told. What it paid toward is owed again, so the collector can forgive it, and a refund from an earlier collector is owed again by whoever collects now.
- **"Not received"** is private to the two people (and the person it was paid for); everyone else still sees the payment as waiting. The payer then answers "I did send it" (it waits to be confirmed again) or cancels it. Until they answer, it shows on their Home card, counts in their Money badge and gets a weekly reminder, and the collector can still forgive the debt.
- **Debts aren't netted:** if two people owe each other on different pools, each pays the other. A collector's pay handles show only to people paying them.
- **Forgiving** can be all or part of what someone still owes. It's logged and the person is told. Forgiving only ever lowers a debt and "Keep it" only ever lowers a refund: if a share changes later, neither turns into money owed the other way.
- **Deleting a pool:** only while no payment on it has been confirmed (otherwise forgive or refund instead). Waiting payments on it are cancelled (just that pool's part of a payment that covered several pools), and the payer, the person paid and anyone it was paid for are told, except whoever deleted it. Restoring the pool doesn't bring them back, so people pay again. It goes to the 30-day trash, and its managers can restore it from the change history.
- **Deleting a trip** (only before it starts) takes its pools and payments with it, so it isn't possible once a payment on the trip has been confirmed.
- **Removing a guest from a trip:** not once they've gone on it (the trip has started and they're going), and not while they collect a pool or have money on it (hand off collecting and settle up first). A pool in the trash counts until it's erased: restore it from the change history to hand it off. A guest who hasn't paid anything simply drops out of the splits. To end a guest's access altogether, remove them in Members.
- **Reminders** (all can be muted under Money): pay-by dates 2 days before and on the day, to people who still owe; a "last call" 2 days before a pool's buy date to people going who haven't joined it; once a pool is past its pay-by date or the trip is over, a weekly reminder until it's paid or forgiven; and a nudge to collectors about payments that have waited 3 days to be confirmed (counted from when the payment last went back to waiting). A pool started less than a day ago never gets the 2-day reminder or the last call, and leaves that week's debt reminder out, since its announcement had the dates (pay by and buys on). Debt reminders start the day after the pay-by date (for a pool without one, once the trip is over), list each person owed, and stop once what's owed has been sent. Moving a pay-by or buy date gets reminders for the new date. Reminders go out only between 9 AM and 9 PM camp time.
- **New pools** notify everyone going, and the collector if they aren't going. "X says they paid you", "Received" and "Not received" notify the two people; paying for someone else tells that person. With lock-screen previews set to names only, money notifications don't show amounts. Unread money alerts also show on Home (the newest three, unless Money is muted), for people without push: one card for each payment, pool or trip, so weekly reminders don't pile up. Alerts asking someone to act on a payment are marked read once it's dealt with (Received, an answer to "Not received", an undo, the payer cancelling, or the pool being deleted).
- **Optional "Buys on" date** for pledge and opt-in pools: when the collector plans to buy (shown with the pool and used for the last call). Pledges still lock only when it's marked bought.
- **Pay buttons:** Venmo, Cash App and PayPal open with the amount filled in (PayPal only for a PayPal.me name, not an email); Zelle and Apple Cash are copy-only. Every handle has a Copy button.
- **Change history:** everyone on the trip sees every pledge, payment and edit, except the private "Not received" entries. 50 at a time, filtered by pledges, payments or edits.
- **CSV export** (admins): one file per trip with every pool, share, payment, refund and change (columns Date, Pool, Type, Who, Amount, Details; times in camp time). Other people's private "Not received" entries stay private. Cells that start with `=`, `+`, `-` or `@` get a leading apostrophe so spreadsheets don't run them as formulas.
- **The Money badge** counts the people you owe (except collectors who can't take payments anymore), the payments waiting for you to confirm, your payments someone said didn't arrive, and your payments waiting for someone who can't open the trip anymore, on every trip.
- **Limits:** pool names up to 60 characters, notes and comments up to 1,000, up to 30 items and 6 photos plus a receipt (resized on the phone to 2,000 pixels), and up to $100,000 per pool, item, pledge or payment. Store links must be web links.
- **Comments** on a pool can be deleted by their writer and the pool's managers. Right after deleting there's an Undo; deleted comments are erased after 30 days.
- **No automatic chat posts for money** (owner, Dec 8, 2026), so New pool has no "Post in chat" switch.

**Set while building Chat (Dec 5, milestone 4; the owner kept all of them, Dec 5):**

- **Guest windows:** a guest sees the messages written from when they RSVP'd going until the end of the window's last day (a week after the trip, camp time; admins move it in Trip setup). Switching to "not going" ends that window, reading included (they aren't on the trip), and going again starts a new one from then. After a window ends on its date they can still read what was in it (they keep their trip for good) but can't post, react, vote or pin. Automatic posts about a trip show to a guest only if they can see that trip. Mentions and notifications reach a guest only inside their window.
- **What one message holds:** text, or text with up to 10 photos and videos, or one voice note, GIF, sticker, poll or live location.
- **Late messages:** the phone stamps when the message was written; the server keeps that (up to a week back) and places it there. "Written offline at … · arrived …" shows when it arrived 2 minutes or more later. Unread counts go by arrival, so a late message still counts as new.
- **Sending with no signal:** messages (photos and voice notes too) wait on the phone and send by themselves when the signal is back, when the app comes back to the front, and every 15 seconds; a resend never doubles a message. A message the server refuses shows "Couldn't send" with Retry and Delete. Waiting messages are cleared on sign-out.
- **Edit and unsend:** only text and captions can be edited, and only the latest text is kept ("edited"). Anything can be unsent. Unsent ("Message deleted") and removed ("Removed by admin") messages can be restored for 30 days by the writer (unsent) or an admin (either), then they're erased, leaving the trace. Unsending also unpins.
- **Formatting:** `*bold*`, `_italic_`, `~strike~`, `||spoiler||` (tap to reveal), links, @mentions and `:custom_emoji:`.
- **Reactions:** any emoji, several per person; tap to toggle, long-press to see who.
- **Pins** post nothing; anyone who can post pins or unpins. Tapping the pin banner shows the next pin and jumps to it.
- **Unread and the Chat badge:** count messages in the main chat (automatic posts too), not your own, not deleted. Thread-only replies don't count; they notify the people in the thread.
- **Read receipts:** "Seen by 9" under your own newest message. The app marks the chat read while it's open on screen.
- **Typing:** "Sandy is typing…", "Sandy and Chef are typing…", "Several people are typing…".
- **Notifications:** chat messages are pushed (not stored as alerts, since the chat is their list). No push while the chat is open on your screen. Thread replies notify only the thread's first writer, people who replied in it and anyone @mentioned by name (@everyone in a thread stays in the thread). Edits, reactions, pins and votes notify nobody. A mention reads "Chef mentioned you". "Until tomorrow" ends at 8 AM the next morning, the phone's time.
- **Automatic posts:** only a new trip, nickname changes (not a nickname picked while signing up) and the ceremony starting (owner, Dec 8, 2026: the rest were too much noise; each still sends its own alert). They don't push (the alert behind them already did) and count as unread.
- **Photos** in chat are resized on the phone to 2,000 pixels (which drops their location), up to 8 MB. Full-quality photos go in Media.
- **Videos** in chat: up to 2 GB, uploaded resumably, converted on the NAS to a phone-friendly MP4 (up to 1080p, all metadata including location dropped) with a poster frame; the original upload isn't kept. Bigger or full-quality videos go in Media.
- **"Also add to Media"** is remembered with each photo and video; Media picks them up when it's built.
- **Voice notes:** converted on the NAS so every phone plays them; transcripts by Whisper's English `small.en` model, built into the app (the owner can pick another model). Desktop records with a click instead of a hold.
- **House GIFs** (MP4 up to 100 MB, GIF or WebP up to 25 MB; they load and play only while on screen), **stickers** (up to 512 pixels, 1 MB) and **custom emoji** (`:name:`, up to 128 pixels, 256 KB): members add them; admins or whoever added one remove it, and old messages keep showing it. Guests use them but don't add them.
- **GIPHY GIFs** are stored as GIPHY's address only; one GIPHY has taken down shows "GIF no longer available". When the free key's hourly searches run out, the picker shows House GIFs.
- **Link previews:** only the first link in a message, fetched by the NAS (never from addresses on the home network), the page's title, description and picture, refreshed after a week.
- **Live location:** the sharer's position is sent at most every 20 seconds while their app is open, and erased when sharing ends. "Until stopped" also ends after 12 hours without an update. The distance shown is the straight line to the off-ramp.
- **Search** (built with Chat) covers chat (text, voice transcripts, GIF titles, polls, automatic posts), pools and people; Media and Prizes join when they're built. Results are newest first, up to 50 per kind, and only what the searcher can see. Recent searches stay on the phone.
- **Desktop:** Enter sends and Shift+Enter starts a new line; on phones, Return starts a new line and the Send button sends.
- **Limits:** 4,000 characters per message, polls of 2–10 options (200-character question, 80 per option).

**Set while building Media (Dec 5, milestone 5):**

- **Who does what:** everyone who can see a trip (members: every trip; guests: their own trips) sees its photos and videos, uploads to it, comments, reacts, favorites, tags people and downloads. Uploads go to the current trip unless another is picked (the Media screen's trip picker, or "Change trip" after a desktop drop). The uploader or an admin edits the caption and hashtags, hides, deletes and restores.
- **Processing:** a photo or video shows to everyone once its copies are made; until then only the uploader sees it ("Processing…"). A file that can't be read shows "Couldn't read this file" to the uploader, who can delete it.
- **Hidden and deleted:** hidden items show only to the uploader and admins, marked "Hidden". Deleted items wait 30 days in "Recently deleted", then they're erased with their copies. **Recently deleted is for admins only:** for anyone else, deleting is final from where they stand (an admin can still restore it). Admins can also **erase** an item there **now** ("Erase now" on the item, or "Erase all" for the trip's Recently deleted), after a confirmation, instead of waiting out the 30 days.
- **Take-down requests:** anyone but the uploader can ask once, with an optional reason. The uploader and admins see who asked and why, with Hide, Delete or Keep it; the person who asked is told what happened. Hiding or deleting answers every open request.
- **Tags:** anyone who can see a photo tags people who can see its trip; tagged people can remove their own tag, and the uploader and admins any tag. Being tagged sends an alert. Hashtags (letters, digits and _, up to 30 characters, 10 per item) are set by the uploader at upload or later, with suggestions from the trip's tags.
- **Comments** tell the uploader. The writer, the uploader or an admin can delete a comment (with Undo); deleted comments are erased after 30 days. Reactions and favorites notify nobody, and you can favorite your own.
- **Best of:** ties go to whichever reached its count first, then the earlier photo. Hidden items never count.
- **Daily digest:** at 7 PM camp time, if others added photos or videos you haven't seen (since your last digest or since you last opened Media), one alert covers all trips: "12 new photos and videos in 2028 · Golden Hour".
- **The Media badge** counts photos and videos others added since you last opened Media, on trips you can see.
- **Duplicates:** the same file in the same trip (byte for byte, checked with SHA-256) is skipped. The phone checks files up to 256 MB before uploading; the server checks everything once it arrives. A hidden photo or video only counts for its uploader and admins, so it never blocks or names itself to anyone else.
- **The upload queue:** one file at a time, photos first, then videos. It keeps going while the app is open, pauses with no signal and picks up where it stopped. Files up to 512 MB are kept on the phone so they survive the app closing; for bigger ones the app asks you to pick the file again after a restart, and the upload continues from where it stopped. Media allows 2,000 uploads an hour per person.
- **Capture time:** from the photo's camera data (EXIF, with its time-zone offset when there is one, otherwise read as camp time) or the video's recording time; otherwise the file's own date from the phone; otherwise the upload time. Chat photos and videos use the time the message was written.
- **Web copies:** photos get a 2,048-pixel copy for viewing and a 640-pixel thumbnail (WebP, all camera data removed, location included). Videos get 360p, 720p and 1080p streams (only up to the original's size) in H.264/AAC with a poster frame. Originals are only ever downloaded. **Location is removed on upload (§7; owner, Dec 5):** before an original is processed, it's stored again with its location blanked and the upload as it came is deleted, so neither the NAS nor its snapshots and backups keep it. Duplicates are matched by the uploaded file's SHA-256, worked out before, so the same file picked again is still skipped. Downloads and zips blank the location again on the way out, in case an original is downloaded before it's processed. What's blanked (in place, so the file keeps its size and everything else): the EXIF GPS block and the location fields in XMP (GPS, place names and drone positions under any prefix) in JPEG (each picture of a multi-picture JPEG, with the place names in its IPTC block: city, sub-location, state, country and content location), PNG (text chunks too; compressed metadata chunks are turned into a chunk readers skip), WebP, HEIC/AVIF and GIF; in MP4/MOV the location tags, XMP, and the text of subtitle and telemetry tracks (drone and action cameras); in Matroska/WebM the location tags.
- **Accepted files:** JPEG, PNG, WebP, HEIC/HEIF, AVIF and GIF photos (animated GIFs show their first frame), and any common video format ffmpeg reads. RAW camera files are refused, and so are videos bigger than 8K (8,192 × 4,320 pixels).
- **Chat photos and videos with "Also add to Media"** go to the current trip and use the chat's own copies (2,000-pixel photos, 1080p MP4s). They leave Media while the message is unsent or removed, and come back if it's restored. Deleting one in Media leaves the chat message alone. The sender can add a sent message's photos and videos to Media later from its actions; that also brings back ones they deleted in Media (while they're still in the trash).
- **Share to chat** posts the photo or video as a card; people who can't see that trip see "Photo unavailable".
- **Downloads:** originals have their own file names. Zips hold the originals uncompressed, in day folders like the timeline ("Day 1 - Thu, Jan 27/0941 Big Mike - IMG_1234.HEIC"); a chosen set is up to 500 items, and a whole trip has no limit.
- **Trip covers from Media:** organizers and admins pick one of the trip's photos. A photo used as the cover can't be deleted until the cover changes. A trip without a cover shows its most-favorited photo (at least one favorite).
- **Deleting a trip** (only before it starts) also erases its photos and videos; the confirmation says how many.
- **Separate users for media tools:** ffmpeg, ffprobe, Whisper and the photo tools run as their own users (`media` and three more, one for each kind of conversion), which can't read the keys, the database or the stored files. Each conversion works in its own folder with a random name; the media users can write there but can't list folders, so another conversion would have to guess the name (the folders aren't closed per user). This needs the app's YAML without `no-new-privileges` and without `group_add` (SETUP): a tool would inherit the app's groups. If either is there, conversions wait and the app's log says how to fix it.

Finer points of Media, set while building it:

- **Limits per person:** 2,000 Media uploads an hour (the chat keeps its own 200), and 40 unfinished uploads at once (shared with the chat). Also 20 comments a minute, 20 take-down requests an hour, 20 reactions on one item, and 40 people tagged on one item. Tagging other people is limited to 60 a minute, and favorites, reactions and caption or hashtag edits to 120 a minute together. Photos over 250 megapixels are refused, chat photos included.
- **Capture time details:** the phone's file date counts only if it's between 2000 and now. A photo's camera date counts only up to a day ahead. For videos, the iPhone's own recording time (which keeps its time zone) comes first.
- **Photo copies:** WebP at quality 82 (2,048 pixels) and 75 (640-pixel thumbnail), converted to standard colours (sRGB).
- **Video streams:** H.264 at quality level 22 with a keyframe every 2 seconds, 6-second pieces, and 128 kb/s stereo sound. The ceilings are 1 Mb/s (360p), 3 Mb/s (720p) and 6 Mb/s (1080p). The poster and thumbnail come from half a second in. HDR videos are converted to ordinary colours without tone mapping, so they can look a little washed out.
- **Time limits:** converting one video may take up to 4 hours, and each photo tool run up to 3 minutes. When a tool stops or runs out of time, everything it started is stopped too. Each media user may run up to 512 processes.
- **Best of on the timeline and Home** shows the top 4, with "See all".
- **The daily digest** goes out at 7 PM or later in the current trip's time zone (Pacific when there's no trip), once per person per day. It counts photos and videos that became ready since the latest of: your last digest, the last time you opened Media, and when you joined. It names the trip with the most new ones ("Plus 3 more on another trip"). It lists who added them, most first, three names and then "and N others".
- **Take-down requests:**
  - Asking again while your request is open changes nothing.
  - After "Keep it", you can ask again.
  - You can't ask about your own photo.
- **Location removal, the limits** (on upload and in downloads): an XMP block over 1 MB, or with more than 2,000 places to blank, is blanked whole, and so is every XMP block after a file's first 16 MB of XMP. A PNG metadata chunk over 16 MB is turned into a chunk readers skip; a PNG chunk that runs past the end of the file is left as it is. In a JPEG's IPTC block (Photoshop's APP13), the walk stops at the first resource or dataset that doesn't add up or has an extended length, and the rest of that block is left as it is (so is IPTC split over several APP13 segments, past the first one's whole resources). Subtitle and telemetry text is blanked without being read: each cue becomes spaces of the same length (style boxes included). Chapter titles in MP4/MOV files are kept (they're a text track, like subtitles). AVI, MPEG-TS, Ogg and sound files, telemetry in fragmented MP4s (recorded in pieces) and any metadata after their first fragment, Matroska tags placed after video data of unknown length (or left out of an index that lists other tags), and files past the scan limits (2,000 JPEG segments, 16 pictures of a multi-picture JPEG, 100,000 PNG or WebP chunks, 64 MB of MP4/HEIC metadata, 1,000 tracks, 2 million samples a track) keep their location. Each file's scan also has one budget: 128 MB read, 4 million steps (boxes, chunks, samples…) and 500,000 places blanked (a subtitle cue takes two, so about 250,000 cues). When it runs out, the scan stops there: what it found until then, including location tags found before a long run of video, is still blanked (location atoms and XMP before subtitle and telemetry samples, which take the most), and the rest of the file is kept as it came. A file the store fails to read while it's scanned (it can't be opened or decrypted) isn't stored or downloaded unblanked: processing tries again later, and that download fails (the next one scans it again).
- **Removing a tag:** the person tagged, the uploader or an admin (not whoever added it). Each person gets one tag alert per photo or video, even if they're untagged and tagged again. The alert waits while the photo or video is still processing, hidden from them or in the trash, and goes out once they can see it.
- **Hiding the trip's cover photo** takes it off the cover: the trip goes back to its most-favorited photo or the sunset art, and Trip setup's history says why. Unsending or removing a chat message whose photo is the cover does the same, and restoring the message doesn't put the cover back (a most-favorited chat photo shown as the cover comes back with its message, since nobody picked it).
- **Hidden photos and videos** can't be shared to the chat.
- **Chat items for guests:** a chat photo added to Media belongs to the trip, so a guest on the trip sees it in Media even when the message itself is outside the part of the chat they can read. They don't get the "From the chat" link.
- **Clean-up:** deleted comments are erased after 30 days. Items dropped as duplicates are cleared a day later.
- **Videos in Recently deleted** can still be played by admins.
- **Admins' Recently deleted** shows other people's deleted photos and videos only if they had finished processing; unfinished or unreadable ones aren't shown and are simply erased after 30 days.
- **Zip names:** the trip part has up to 80 characters and the file name up to 150. Repeats get " (2)". Characters Windows can't use are replaced.
- **Downloads** keep their type only for known photo and video types; anything else downloads as a plain file.
- **The Media screen:**
  - Filters (who uploaded, who's in it, hashtags, favorites, photos or videos) stay in the address, so closing a photo returns to them.
  - The viewer steps through the list it was opened from (the filtered timeline, Best of or Recently deleted). Close goes back to where it was opened.
  - The Best of card is hidden while Best of is empty.
  - On desktop, the side panel shows the first photo until you pick one.
  - On phones, the trip's year shows only on desktop's trip button, to fit.
- **Downloading a selection:** only ready items can be picked. Up to 500 come as a zip, and up to 20 as separate originals.
- **Comments:** deleting one offers Undo for 10 seconds.
- **Videos** play with the phone's or browser's own player on Apple devices, and elsewhere with a small player loaded only when a video plays (not kept offline).
- **Recently deleted** shows the days left on each photo or video.
- **Media alerts in the app:** unread alerts about comments, tags and take-downs show at the top of Media (the newest three, unless Media is muted), for people without push. Several of the same kind about one photo make one card. Opening a card, or its X, marks it read.
- **The upload queue:**
  - Dropped files wait 10 seconds before they start, or as long as the trip list is open (up to 10 minutes), so "Change trip" can still move them. That wait carries over when another tab takes over the queue; after the app restarts nothing waits.
  - Duplicates are checked in groups of 50 files.
  - A duplicate the server finds later is looked up 15 seconds and a minute after saving.
  - A photo goes ahead of a video that's uploading, which then carries on.
  - Previews stay until "Clear finished".
  - "Add details to all" is remembered per person and trip until the app closes.
  - After "too many uploads", the whole queue waits as long as the server asks (or its usual backoff), instead of trying each file in turn. Signal coming back or reopening the app doesn't cut the wait short.
  - If the server threw a finished upload away before it was saved (after a day), the file goes up again by itself; if it wasn't kept on the device, the app asks to pick it again.
  - With the app open in several tabs, one tab runs the queue; the others show it and hand it what's added in them. When that tab closes, the next one carries on, including files only the tab that added them still has (videos too big to keep, or ones the browser didn't save). Signing out in one tab clears the queue in all of them.
  - A tab that doesn't run the queue hands the files added in it to the running tab up to 5 times, until that tab shows it has them, and again up to 5 times to each tab that takes over later. Then it stops sending, but keeps the files and shows them until they finish or are removed. If it later runs the queue, it uploads them itself. When the running tab asks to pick a file again, a tab that still has it gives it.
  - Removing a file or "Clear finished" in the running tab tells the other tabs at once (other changes go out at most every 200 ms). The device remembers a removal for 7 days, so a tab that takes over doesn't upload a removed file again.
  - When the server says "please sign in", or another tab starts for someone else, the queue stops until the app confirms the same person is still signed in. If not, the tab shows sign-in (or the new person), and the queue stays on the device for when the first person signs back in.
- **Dropping files:** files dropped outside a drop zone are ignored, not opened in the tab. The Upload screen takes dropped files, with its "Add details to all". Upload and drop wording names the trip with its year ("2028 · Golden Hour"), and the drop overlay adds "Full quality · location removed · you can change the trip after dropping". The chat's drop overlay says "Chat only · Also add to Media is off" when that setting is off.
- **While Media is open,** its badge stays cleared (new items are already on screen).
- **A video that fails to play** shows "This video stopped playing. Try again." and the Play button comes back.
- **Upload with no signal:** you can still queue files for the current trip, from what Home last knew. You can only tag yourself then, and there are no hashtag suggestions.
- **Trip setup:** with no cover picked, it says "Most-favorited photo · Shown until you pick a cover", with nothing to remove.
- **Chat:** "Also in Media" is a small pill on a message's photos that opens the first one in Media.

**Set while building Prizes (Dec 6, milestone 6):**

The owner's answers (Dec 6): the TV joins with a short code; crowns are a per-category switch; results stay secret until the ceremony or "Reveal all results"; a chat message used in Prizes is locked.

- **The Desert Olympics' stages:** before voting opens, the list can change (suggestions until it's finalized); it locks when voting opens, at midnight camp time on the trip's first day. Voting closes at 10 PM camp time the night before the trip ends (a one-day trip: 10 PM that day). Then results are secret until the ceremony.
- **Moving the close time:** organizers and admins, until the ceremony starts, from Trip setup (30 minutes at a time) or Prizes' organizer tools. It can't be before voting opens or later than a week after the trip. Moving it into the past closes voting now; moving it later after it closed opens voting again (Trip setup's "+" then counts from now: one tap opens it for half an hour). "Back to 10 PM the night before" only shows while that time is still ahead. Each move goes in the trip's change log.
- **Categories carry over:** a new trip starts with a copy of the latest trip's list (name, one-liner, emoji, loser award, crown, order). An empty list offers "Copy last trip's categories" only when an earlier trip has a list. Up to 30 categories; names up to 40 characters, one-liners up to 100, exactly one emoji each. Deleting a trip passes its categories' history on, so the next trip's crowns and "Again" notes still work. A trip whose first day comes with no categories says "No Desert Olympics this trip".
- **What a category takes:** anything; people, teams and write-ins; only photos and videos ("Photo of the Trip"); or only chat messages ("Quote of the Trip").
- **Suggestions:** members and people going suggest and +1 (not their own) until the list is finalized; up to 10 open suggestions each. Organizers and admins add one to the list (it leaves the suggestions) or remove it; writers remove their own. Finalizing can be undone until voting opens.
- **Nominees and evidence** are added while voting is open (the list is locked then, so nothing loses its category), by people going, guests included. Members who aren't going see the ballot but don't vote, nominate or add evidence.
- **Nominee details:** a person or a team (2 to 10 people going) with an optional "for" line ("the taco bar"); a write-in with "who or what" up to 60 characters; a photo or video from this trip's Media (ready, not hidden); a chat message written from the trip's first day until voting closes (text or a voice note's transcript; not an automatic post). The same nominee can't be added twice to a category ("add evidence instead"). Up to 40 nominees in a category. A quote is stored as plain text on one line: formatting marks are dropped and ||spoilers|| become ▒▒▒.
- **Removing a nominee:** whoever added it, organizers and admins, until voting closes. Votes for it are cleared and those voters are told once, so they can vote again.
- **Evidence:** a written reason (up to 280 characters), photos and videos from the trip's Media, or chat messages (from the same days as nominees). Up to 30 pieces per nominee, 20 at a time from Media's select mode. Items that are already that nominee's evidence show "Already evidence here" and can't be picked again. Removed by whoever added it, organizers and admins, until voting closes. The mockup's "Photo/video" button isn't built: upload to Media first, then pick it.
- **Quotes keep their words:** a nominated (or evidence) chat message keeps its text as it was, so the Hall of Fame stays intact. While it's used, its writer can't edit or unsend it or delete a voice note's transcript, nor unsend a message whose photo is used (an admin can still remove it). A photo or video used in Prizes can't be deleted, but can be hidden (others then see "Photo unavailable"). Once voting closes, nominees and evidence stay for good. The one exception: when an admin-removed message or photo is erased for good (after the trash period), Prizes keeps a blank "unavailable" entry, without its words, caption or files.
- **Votes:** one pick or a skip per category, changeable until close. "Ballots" counts votes and skips; the reveal lists who voted for each nominee and who skipped, but not people who never answered. A category with no votes has no winner. Someone who stops going or leaves keeps their ballot. After voting closes a skipped row reads "You skipped it".
- **Turnout** ("6 of 14 have voted") isn't secret: organizer tools and the closing-day chat post show it. It counts people going who have voted or skipped at least once; removing a nominee doesn't lower it (that would say someone had voted for it), and clearing your only ballot does. Progress and the Prizes badge count only categories that have nominees. A profile's "votes cast" counts only categories whose results are out.
- **The ceremony:** any organizer or admin starts it once voting has closed and hosts; another can take over. Awards are the categories with nominees, in list order, each in three steps: drumroll (the nominees and how many ballots), the winner (with votes), then the ballots. The host can step back; what's been revealed stays revealed. Finishing reveals anything left. "Reveal all results" skips the ceremony (it asks first). Elsewhere in the app (the category page, the Hall of Fame, Home) results show once the ceremony is done. A trip that closed with no nominees has no ceremony and nothing to reveal: Home, Prizes, Past trip, following along, presenter mode and the TV say "No nominees this time, so no ceremony", and organizer tools keep only Move close time (a later close opens voting again). A host who loses organizer rights loses the controls. The "Voting closed" post always comes before the ceremony's posts. Organizer tools start open.
- **Presenter mode** (a laptop or TV signed in): full screen and dark; the host steps with → or Space and ← and on-screen buttons (Space steps even after the Full screen button was clicked). At most 120 steps a minute per host.
- **The TV code:** "Present on TV" gives a 6-character code once voting has closed (30 codes an hour per person), valid 12 hours (or until an hour after the ceremony ends); the sheet shows the same code again until it expires. Typing it at /tv shows that trip's ceremony read-only on that screen, which asks for updates every 1.5 seconds. Five wrong codes from one address in 15 minutes wait 15 minutes, and repeated guessing blocks the address like guessing invite links. A code signs in at most 20 TVs an hour from one address and 60 in all. The host can end TV sign-ins. The TV keeps trying when the server can't be reached, even on first load. On the TV, a nominee with no votes shows just "0" (no "No votes" line), and long ballots wrap into columns. The TV and presenter mode are watched by the whole room, so they leave out quotes and photos that any guest going can't see, and earlier trips' winners ("Takes the crown from…") unless every guest going can see that trip; photos hidden in Media stay hidden even when an admin or the uploader hosts.
- **Crowns:** a category's Crown switch (off for new categories; the owner turns it on for Drunk King). Winners of crown categories at the latest ceremony wear a crown after their name in the chat and "Drunk King 2027 · Reigning until the 2028 ceremony" on their profile, until the next trip's results are revealed. Someone holding two crowns wears both titles. Someone who can't see the next trip reads "Reigning until the next ceremony".
- **The Hall of Fame:** each revealed year with its winners and every category's ballots, and an all-time leaderboard: wins per person (a team or tied win counts one each), loser awards counted and marked, the top 5 then "Show all". Write-ins aren't on it; a winning photo counts for its uploader and a quote for its writer.
- **Winners' second line** is worked out by the app: "Takes the crown from Smokey", "Keeps the crown", "Again. Two years running" (same category, same winner as last trip), "Co-winners · a tie", "Our guest. Guests can win too", else the "for" line, quote or caption. "Takes the crown from …" names only last winners with no share of the new win (a tie that includes last year's holder reads "Co-winners · a tie"); "Again" needs the trip right before. A crown category added again with the same name still passes the crown on. People who can't see the earlier trip don't get lines about it.
- **Prize alerts** (all under Prizes in Settings): voting is open (9 AM camp time on the first day, to people going), you've been nominated, a nominee you voted for was removed, the ceremony is starting, the winners are in (winners hear "You won …" instead). Nobody is reminded to vote (nudging non-voters wasn't chosen); the Prizes badge shows a dot while a category waits for your vote or skip, and while the ceremony is live. Unread prize alerts show at the top of Prizes. The "voting is open" alert reaches people who say they're going later at the next hourly check between 9 AM and 9 PM camp time. The host doesn't get "the ceremony is starting". The nomination alert opens that trip's Prizes.
- **Automatic chat posts:** only "the ceremony is starting" (owner, Dec 8, 2026). Voting open, the closing-day reminder, voting closed and the winners reach people by alert only.
- **Which trip Prizes is about:** the newest trip you can see, unless the one before it still has voting open, closed with nominees and no ceremony yet, or a live ceremony; then that one (the badge, the default Prizes page and Home's Prizes parts). Home before the next trip shows the last trip's Vote tile, "Winners revealed at the ceremony" and the live banner. Started trips can't have their dates moved into the future (§3: once it starts it stays).
- **Elsewhere:** a photo or video that wins any category (not a loser award) gets a trophy chip with the category's name in Best of strips (Home after the trip, Past trip); Home's past-trip cards add "· 10 awards"; Profile shows "Trophies" (years attended aren't tracked).
- **Search** covers write-in names, "for" lines and written reasons, on trips the searcher can see.
- **Look:** Prizes uses heavier headings for its playful parts but the system font (no outside fonts, so not the mockups' Nunito). The ceremony screens are dark whatever the theme. On a computer the ballot and one category sit side by side.

**Set while redesigning the weather (Dec 8):**

The owner's answers (Dec 8): a takeaway line first; what bites is wind and gusts, cold nights, rain, and dust and air quality; one day list with averaged days clearly marked (no separate Typical tab); the mockup's day rows; the travel days instead of a date picker; plain, short words; "camp" for where the weather is (the off-ramp is close to camp and the weather is alike).

- **What stands out** comes first: a few short lines, each saying what and when: "Windy Monday, gusts to 34 mph." "40% chance of rain Friday." "Below freezing Sunday morning: 31°." "Dusty Saturday, air quality 112, unhealthy for sensitive groups." Days with the same thing are grouped ("Windy Thursday and Friday", "Windy on 9 days"). With nothing flagged it says "Nothing stands out." and gives the highs and lows. Days beyond the forecast get one line on what those dates are usually like ("No forecast for Thursday yet. That date is rainy some years: highs around 64°, lows around 37°."; "Too far out for a forecast." when that's every day). After the trip it reads "What stood out", notes any rain that fell, and ends with the highs and lows ("Dry all trip: …" when none did). Travel days aren't in it.
- **Flags** (worth knowing, not alarms): gusts of 30 mph or more; a low of 32° or below; a 30% chance of rain or more (on a past day, 0.1 in or more fell); air quality over 100. Travel days, averaged days and days already past during the trip are never flagged.
- **One day list:** each row has the day, a sky icon, the low, a bar from low to high, the high, the top gust in mph, and the rain chance (on past days the rain that fell: "dry" or inches). Travel days say "Day before" and "Day after" and are dimmed. Averaged days come after a "No forecast yet · 10-year averages" line (when every day is an average, the heading says so instead), with a dashed bar and "Average": the high and low are the 10-year means for that date, the gust the mean of each year's top gust, and the rain the share of years with rain. During the trip the list starts on the first day, days already past are dimmed, and today starts open.
- **An open day:** one line on the sky ("Windy, worst mid-afternoon: gusts to 34 mph."), the hours through the day (temperature and wind), then short lines: blowing dust or poor air, strong sun or heat, sunrise and sunset, and the star window. An averaged day says how often it was windy (gusts of 30+ mph) or rainy on that date in the last 10 years, with the range of highs and lows.
- **The star window** runs from full dark until first light. A moon up to 30% lit is mentioned but doesn't change it; a brighter one moves it to when the moon sets, or ends it when the moon rises. Under an hour of dark sky, or a bright moon all night, reads "so few stars". "If it clears" is added when clouds or rain are forecast.
- **Other years** (before and after the trip, not during): the usual high and low for the trip's dates over the last 10 years, how often it was windy and how often it rained ("1 in 4" days), and a line on the last trip, or after the trip, how this one compared with usual.
- **Home before the trip:** a "Trip forecast" card with the takeaway lines and a small tile for each trip day (sky, high and low, and its flag, like "gusts 34"). It opens the weather.
- **During the trip:** "Right now at camp" comes first (temperature, sky, feels like and today's high), then tonight (the low and the star window); Home lists tonight and tomorrow under it. Right now shows only on the trip's own days.
- **The heading line** says when the forecast was updated and how far it reaches ("it reaches Wed, Dec 23"), "No forecast yet: 10-year averages", "What actually happened" (past trips) or that it couldn't refresh. With no warnings out, a line says "No weather warnings for camp." (more than 2 weeks before the trip: that they show from then).

---

## 13. Architecture & plan (approved by the owner, Dec 4)

**The pieces.** One TrueNAS **custom app (Docker Compose) with a single container** on one encrypted dataset (owner, Dec 4: one container unless there's a hard reason for more).

- **Web app, API and live channel:** serves the installable web app (React + TypeScript, built as static files so Capacitor can wrap the same code), the API, and the live WebSocket channel (chat, typing, ceremony, live location). Everything is on **one port**, which keeps it host-agnostic.
- **Built-in job queue:** the same container runs the heavy background jobs: photo conversion and thumbnails, video transcoding (ffmpeg → HLS), voice-note conversion, **Whisper transcripts**, weather refresh, scheduled notifications, and Desert Wrapped.
  - Each job runs as its own low-priority process (one or two at a time, with timeouts), so heavy jobs don't slow the chat.
  - Media parsing runs as an unprivileged user that can't read the keys or the database, so a crash or a booby-trapped file can't take the server or its secrets with it.
  - If it ever needs splitting, the same image can run the job queue as a second container without code changes.
- **Hardware (owner, Dec 4):** i9-14900K, 128 GB RAM, 100+ TB RAIDZ2. That leaves lots of headroom: Whisper can use a larger, more accurate model, and the chip's built-in Intel graphics (Quick Sync) can speed up video conversion if the app is given the GPU in TrueNAS. Without it, the CPU is fast enough.

**Encryption at rest:**

- **Database:** SQLite with **SQLCipher** whole-database encryption. One encrypted file with no separate database server to babysit, and app-wide search works *inside* the encrypted file.
- **Files:** each file is encrypted with its own key (AES-256-GCM in chunks, so videos can still stream and seek). The per-file keys are wrapped by the master key.
- **Master key:** stored outside the data dataset so the app can auto-unlock, and exported once as a printed recovery sheet for the owner and one trusted friend.

**Outside services** (all proxied through the NAS except GIPHY):

| Service | Used for |
|---|---|
| Open-Meteo | forecast, history, air quality |
| National Weather Service | warnings |
| OpenFreeMap | map tiles |
| GIPHY | GIF search (direct from phones) |
| Web Push | notifications |

**Delivery:**

- GitHub Actions builds versioned images into a private registry, and the owner clicks Update in TrueNAS.
- There's a release freeze during trip week.
- A step-by-step setup guide covers TrueNAS, NPM, keys and snapshots, written for a non-developer.

**Rough plan for the 8 weeks** (dates are approximate until the exact trip dates arrive):

| Week | Work |
|---|---|
| 1 | Clickable mockups of the key screens, plus the app icon, for approval. Architecture sign-off. **Done (Dec 4).** |
| 2–5 | Build: accounts, invites and passkeys → trips, Home and weather → Money → Chat → Media → Prizes and ceremony → Desert Wrapped. A **private test install on the NAS** starts early so the owner can try each piece; the group gets everything at once. |
| 6 | Offline and notification hardening, real-device testing on iPhone and Android, a security review, and a key-recovery and snapshot-restore drill. |
| 7 | Invite the group: installs, passkeys and notification checks; fixes. |
| 8 | Freeze, then the trip. |

## 14. Owner inputs

**Nothing is needed before the build** (owner, Dec 4).

- **Entered in the app, not up front:** trip dates, the off-ramp pin, the Desert Olympics categories, and who the admins and organizers are.
- **The owner is the sole admin to start** and the first to create a profile (see "First-run setup" in section 12).
- **No hostnames** are needed (F3).
- **The GIPHY key** is an **environment variable** set in the TrueNAS app settings at install, from free developer accounts; the setup guide walks through it. GIPHY's free key allows about 100 searches an hour for the whole group; apply for production access if that's not enough.
- Optional, any time: typical pools and amounts, and anything off-limits for the app's jokes and playful copy.

## 14a. Questions from the mockups (each has a proposed default — veto any)

Building the mockups surfaced decisions the interview didn't cover. Each has a proposed default that stands unless the owner changes it. **Bold** ones need the owner's input most.

**Accounts & onboarding**
| Question | Proposed default |
|---|---|
| **With no email or phone stored, what do people type to sign in with the backup password?** | **Decided:** a username. No emails are stored. |
| Should a newcomer's nickname start as their first name? | Yes; they can change it right away. |
| Is a profile photo required at setup? | No; initials show until one is added. |
| What does an expired or used invite say? | "This invite has expired or was already used. Ask an admin for a new one." |
| How long does an admin's one-time recovery code last? | 24 hours, one use, handed over privately (not in the group chat). |
| Can people leave the group themselves? | Yes, from Settings; their content stays and their access ends. |
| Who gets new-device sign-in alerts? | Only the account's owner. |
| Who can see a username, and can it be changed? | Only the person and admins see it; people can change their own in Settings. |
| Rules for the backup password? | At least 12 characters, and common passwords are blocked (a built-in list, no outside lookups). |
| Can people switch notification types off during setup? | No; everything starts on, and each type can be muted later in Settings. |
| Do guests get "new trip" announcements and other trips' alerts? | No; guests only get alerts about the trip they're going to. |

**Roles & trips**
| Question | Proposed default |
|---|---|
| **Who creates the next trip, and who appoints organizers?** | **Decided:** admins plus the current organizers. |
| **Is the "post-trip recap" in the trip record a written note?** | **Decided:** no; it's the automatic Wrapped, winners and Best of. |
| Who can edit a past trip? | That trip's organizers and admins; changes are logged. |
| How do organizers who aren't admins reach Trip setup? | "Edit trip" on Home (shown in the mockups); admins also from Settings. |
| When does a trip count toward someone's years-attended badges? | Once it ends with their RSVP at "going". |
| Who can restore things from the 30-day trash? | Each person restores their own; admins can restore anything. Media's Recently deleted is the exception: admins only, and they can erase things there right away. |

**Chat**
| Question | Proposed default |
|---|---|
| Do personal @mentions get through a mute? | **Decided:** yes, like @everyone (section 4: @mentions always notify). |
| Who can add custom emoji, stickers and House GIFs? | **Decided:** any member adds; admins can remove. |
| Polls: one pick or several, and are voters shown? | One pick, changeable until the creator closes it; counts only. |
| "Mute until tomorrow" ends when? | 8 AM the next morning. |
| How long does live location last? | Choose 15 min, 1 hour or until stopped; guests in their chat window can see it. |
| Read receipts: who saw it, and can people turn them off? | Tap "Seen by 9" to see who; always on. |
| Do thread replies notify everyone? | Only people in the thread and the original poster. |
| Voice-note transcripts: visible to all? | Yes, collapsed; the sender can delete theirs. |
| Smokey's crown shows next to his name in chat, not just on his profile. Keep? | **Decided:** keep it. |

**Money**
| Question | Proposed default |
|---|---|
| **Does a payment count as paid before the collector taps "Received"?** | **Decided:** no; it counts only after "Received". |
| Can a collector say "Not received"? | **Decided:** yes; it privately nudges the payer. |
| A part-payment to someone who collects two pools goes where first? | The pool with the earliest pay-by date; the payer can change it. |
| Can organizers or admins tap "Received" for a collector? | Admins can (owner, Dec 8); organizers can't, but collecting can be handed off. |
| Paying for someone else: are they told, and must they approve? | They're told; no approval needed. |
| Do pledge pools have a goal? | No. The pool's total is whatever people pledge. |
| Who pays the extra cent in uneven splits? | The people who RSVP'd first. |
| Is a pay-by date required? | No, optional. |
| Show pay buttons only for apps the collector has set up? | Yes. |
| Zelle and Apple Cash handles are a phone number or email, which the app otherwise never stores. Allow one as an optional pay handle? | **Decided:** yes, if the person adds it; shown partly hidden with a Copy button, never used for sign-in or alerts. |

**Media**
| Question | Proposed default |
|---|---|
| **Can guests upload, comment, favorite and download their trip's media?** | **Decided:** yes. |
| Who receives a take-down request, and what's "Hide" vs "Delete"? | **Decided:** the uploader and admins. Hide = only they still see it; Delete = 30-day trash. |
| How big is the Best of album? | Top 24 by favorites (at least 2 favorites). |
| Hashtags: free-form or a fixed list? | Free-form, with suggestions from tags already used. |
| Favorites use a star; the heart stays a reaction. OK? | Yes. |
| Does the Media badge clear when the tab opens? | Yes (shown in the mockups). |

**Prizes**
| Question | Proposed default |
|---|---|
| **Who can add nominees, and until when?** | **Decided:** anyone going to the trip, until voting closes. |
| Can people nominate themselves? | **Decided:** no, including their own photos, videos and chat messages. |
| Can you add evidence to a nominee you're part of? | **Decided:** no. |
| Can admins who aren't organizers move the close time and finalize the category list? | **Decided:** yes. |
| Can a category limit nominee types (Quote of the Trip = chat messages, Photo of the Trip = media)? | No (changed Dec 8). Every category takes anything: people, teams, write-ins, photos and videos, chat messages. Evidence can be reasons, photos or messages in any category. |
| Are skipped categories revealed by name at the ceremony? | **Decided:** yes, since ballots are all revealed ("Skipped: Mojave Mo"). |
| Can members add a category straight onto the list, or only suggest it? | **Decided:** suggest only; others +1 it, and organizers and admins add it to the list. |
| Does the category order set the ceremony order? | Yes; organizers can reorder. |
| What does "Finalize list" do before the lock? | It closes suggestions; the list still locks when voting opens. |
| After the ceremony, do counts and ballots stay viewable? | Yes, in the Hall of Fame. |
| Do loser awards count on the all-time leaderboard? | Yes, marked as loser awards. |
| Who can host the ceremony? | Any organizer or admin. |
| **How does the ceremony TV get online at camp?** | **Decided:** camp signal isn't weak, and the group's projector has Google TV to show the app. |

**Home, desktop & Wrapped**
| Question | Proposed default |
|---|---|
| Can each person dismiss an NWS warning banner? | Yes; it comes back if the alert is upgraded. |
| During the trip, does Home keep the Money to-do card? | No; the Money tab badge covers it (as in the mockups). |
| Desert Wrapped "Share to chat" posts what? | **Decided:** a card that opens each person's own recap. |
| Wrapped stats: automatic or written? | Automatic only (section 5: the recap is automatic, with nothing written in). |
| Search: include voice-note transcripts and GIF titles, and all trips? | Yes to all. |
| Desktop: Media and Chat layouts next? | **Decided:** yes; delivered Dec 4 (Desktop & TV page: a photo grid with a detail panel, and the chat with a Thread · Pins · Members side panel). |
| Desktop drag-and-drop uploads go to which trip? | The current trip, with a picker for past trips. |

## 15. Risks & gotchas

- **iPhone web-app limits:** push only works after "Add to Home Screen"; nothing runs in the background (uploads and queued actions move only while the app is open); there's no share-sheet entry and no vibration.
- **Invite and recovery links open in Safari on iPhone,** not in the installed app. Onboarding must hand people across cleanly.
- **Passkeys are bound to the address** they were created on, and on iPhone the **name and icon are fixed at install.** Each person should pick one address and stick to it (the username + password backup works on any address). Finalize the name and icon before friends install.
- **Snapshots only, and no monitoring:** a dead or stolen NAS loses everything, and outages go unnoticed until someone complains. The key recovery sheet is essential even for snapshots.
- **GIPHY:** limited free searches; phones contact GIPHY directly, and its GIFs can't be saved on the NAS. A removed GIF shows a placeholder, and the house library is the permanent option.
- **Always loading everything** (no data-saver mode, the owner's choice) is fine with camp's good signal, but chat can load slowly on spotty stretches of the drive.
- **No signal, no directions:** start directions, or download the native maps app's offline area, before losing coverage.
- **Future App Store requirements:** Apple requires in-app account deletion, tools for reporting and blocking user content, and 90-day TestFlight rebuilds. Android's developer verification goes worldwide in 2027.
- **Fireworks on BLM land** are banned year-round in Southern California and Arizona, and under fire orders in Nevada and Utah. FYI only; it depends on where camp is.

## 16. Key sources (verified Dec 2026)

- [Tenor GIF API shut down June 30, 2026 (Shacknews)](https://www.shacknews.com/article/149852/google-tenor-api-service-discontinued-twitter-discord-whatsapp-bluesky)
- [GIPHY beta key limits](https://support.giphy.com/hc/en-us/articles/360035527611-What-is-the-beta-key-What-can-I-do-with-the-beta-key)
- [Open-Meteo terms](https://open-meteo.com/en/terms)
- [Open-Meteo historical weather API](https://open-meteo.com/en/docs/historical-weather-api)
- [Open-Meteo air quality API](https://open-meteo.com/en/docs/air-quality-api)
- [NWS API](https://www.weather.gov/documentation/services-web-api)
- [OpenFreeMap](https://github.com/hyperknot/openfreemap)
- [Google Maps URLs](https://developers.google.com/maps/documentation/urls/get-started)
- [Waze deep links](https://developers.google.com/waze/api)
- [iOS web push requires a Home Screen install (WebKit)](https://webkit.org/?p=13878)
- [Background Sync support (caniuse)](https://github.com/Fyrd/caniuse/blob/main/features-json/background-sync.json)
- [HEVC support (caniuse)](https://github.com/Fyrd/caniuse/blob/main/features-json/hevc.json)
- [HLS support (caniuse)](https://github.com/Fyrd/caniuse/blob/main/features-json/http-live-streaming.json)
- [Immich upgrade notes](https://github.com/immich-app/immich/blob/main/docs/docs/install/upgrading.md)
- [TrueNAS custom apps](https://www.truenas.com/docs/scale/apps/installcustomappscreens)
- [TrueNAS dataset encryption](https://github.com/truenas/documentation/blob/25.10/content/SCALETutorials/Datasets/EncryptionSCALE.md)
- [BLM fireworks ban (Southern California)](https://blm.gov/press-release/fireworks-any-kind-are-prohibited-blm-public-lands-southern-california)
