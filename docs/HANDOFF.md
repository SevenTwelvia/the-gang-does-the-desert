# Handoff: The Gang Does the Desert

Status as of Dec 5, 2026: **building.** Milestones 1 (accounts, invites and passkeys) and 2 (trips, Home and weather) are merged, along with the container image, the TrueNAS setup guide and GitHub Actions. Milestone 3 (Money) is finished on `claude/confident-faraday-4ufpi8` and ready to merge (no pull request is open yet).

Start the next session with: *"Read docs/HANDOFF.md, docs/requirements.md and docs/ARCHITECTURE.md on the default branch, claude/focused-hypatia-rtghmv, then build the next milestone: Chat."* (Merge milestone 3's branch into the default branch first.)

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
| Branches | `claude/focused-hypatia-rtghmv` is the repository's default branch (there's no `main`). Milestone 1's build branch, `claude/admiring-johnson-uzylc1`, is merged into it (SevenTwelvia/the-gang-does-the-desert#1). Milestone 2's branch, `claude/hopeful-carson-3bekr3`, is merged too (SevenTwelvia/the-gang-does-the-desert#2, merge commit `313a6b1`). Milestone 3's branch, `claude/confident-faraday-4ufpi8`, is ready to merge. |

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
    - it counts only after "Got it". "Didn't get it" stays private to the people involved, and Got it can be undone;
    - refunds, "Keep it", and forgiving all or part of a debt.
  - Screens:
    - My to-do, All pools, the pool page and New/Edit pool;
    - the change history (filters, Undo Got it, deleted pools restorable for 30 days) and the pay sheet;
    - Home's money card before and after a trip ("Money to-do" and "You're all square"), plus unread money alerts on Home;
    - the Money badge, and a Money tab on past trips.
  - Reminders run on the job queue, only in the daytime at camp:
    - pay-by dates and a last call before a buy date;
    - a weekly reminder of what's still owed;
    - Got it nudges and "Didn't get it" follow-ups;
    - organizers hear when a collector can't take payments anymore.
  - Admins export a trip's money as CSV. Trips with confirmed payments can't be deleted, and guests with money on a trip can't be taken off it.
  - A full review found 40 problems (2 critical, 6 high), all fixed. Three more review rounds checked the fixes and found 22 more, mostly about people who leave a trip while money is open; those are fixed too.
  - Tested: 372 unit and server tests, and 51 end-to-end tests (23 new Money tests in `money.spec.ts`, `money-more.spec.ts` and `money-edges.spec.ts`, plus the Money screens and their sheets in the layout checks). All run on GitHub on every push.
  - New defaults are listed in requirements §12 ("Set while building Money") for the owner to veto.

## Next steps

1. **Owner:** merge milestone 3's branch. Then try a private test install on the NAS (`docs/SETUP.md`: step 9 is the first trip, and step 10 is Money, where collectors add their payment handles). Until the first release, use the `edge` image, which GitHub publishes when work is merged into the default branch. Or tag a release (`v0.1.0`) to publish `latest`. Add a free `ORS_API_KEY` for route previews. Note anything in the guide whose TrueNAS menu names don't match.
2. **Build**, in the order from requirements §13:
   1. ~~accounts, invites and passkeys~~ (done)
   2. ~~trips, Home and weather~~ (done)
   3. ~~Money~~ (done)
   4. Chat (including the chat note for nickname changes)
   5. Media
   6. Prizes and the ceremony
   7. Desert Wrapped
3. **Then**: notification hardening, real-device testing (iPhone and Android), a security review, a key-recovery and snapshot-restore drill, group invites, and a release freeze before the trip.

## Known risks from milestone 3

- **Pay buttons haven't been tried on real phones.** The Venmo, Cash App and PayPal links follow each service's documented format, and every handle also has Copy. Check on an iPhone and an Android phone that each app opens with the amount filled in, and what happens without the app installed.
- **Chat posts for money** (automatic updates, and New pool's "Post in chat" switch) arrive with Chat.
- **App-wide search** isn't built yet. When it is, it must cover pools (requirements §4).
- **Money rules decided while building** (requirements §12, "Set while building Money") are defaults, so the owner should skim them. The bigger ones: what happens when someone who can't open the trip anymore is owed money, the daytime-only reminders, and Keep it and forgiving never flipping a debt.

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
- **The image is built on GitHub.** The merge of milestone 2 rebuilt `ghcr.io/seventwelvia/the-gang-does-the-desert:edge` (also `sha-313a6b1`; the run succeeded). No release is tagged yet, so there's no `latest`. (In a cloud session the Dockerfile's `apt-get install tini` step is blocked by the network; a local variant can download `tini` instead.)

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
  - "Use as prize evidence" has no picker screen yet.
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
