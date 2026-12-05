# Architecture

How the app is built, for whoever works on it next. The product decisions behind it are in [requirements.md](requirements.md) (§13 is the approved architecture); running it on the NAS is in [SETUP.md](SETUP.md).

## The shape

One container serves everything on one port: the installable web app (static files), the JSON API under `/api/`, and the live channel (`/api/live`, a WebSocket). Nothing names a host: the server works on whatever address Nginx Proxy Manager sends it, and passkeys use the address of each request.

```
shared/   rules and types used by both sides (TypeScript source, no build step)
server/   Fastify 5 on Node 24: API, live channel, push, static files
web/      React 19 + Vite PWA: every screen people see
deploy/   TrueNAS compose file and the in-container `desert-gang` tool
e2e/      end-to-end tests in a real browser (Playwright)
```

npm workspaces tie them together. `npm run check` runs types, lint, format and unit tests; `npm run test:e2e` runs the browser tests.

## Running it on your machine

```bash
npm install
```

```bash
npm run dev
```

The server listens on 8080 and Vite on 5173, proxying `/api` (WebSocket included). Open http://localhost:5173. Data and the master key go in `.data/` and `.keys/` (both git-ignored); the first-run setup code is printed in the terminal. Passkeys work on `localhost` without HTTPS.

## Server

- **Settings** come from environment variables only (`server/src/config.ts`). There's nothing to configure for a normal install.
- **Unlocking** (`boot.ts`, `keys.ts`): the master key in `KEYS_DIR` derives three keys: the database key, the key that wraps each file's own key, and an HMAC key for secrets we only keep fingerprints of (invite tokens, recovery codes). A fresh install makes a key. With data but no key, or the wrong key, the server goes into **locked mode** (`locked.ts`): it answers 503 with a neutral page, logs the fix for the owner, and unlocks itself when the key file changes. It never makes a new key over existing data.
- **Database:** SQLite with SQLCipher (`better-sqlite3-multiple-ciphers`), one encrypted file plus its WAL. Migrations are numbered SQL in `db/migrations.ts` and only go forward.
- **Areas:** `auth/` (setup code, sign-up, passkeys, passwords, sessions, recovery codes, "confirm it's you"), `invites/`, `users/` (profile, nickname, settings, leaving), `admin/`, `notifications/` (stored alerts, Web Push), `live/` (WebSocket hub), `security/` (rate limits, automatic blocking, new-device detection, security events), `system/` (health, bootstrap).
- **Sessions:** an opaque random cookie (`__Host-` prefixed on HTTPS), stored hashed, sliding for about a year (`SESSION_DAYS`). Sensitive changes need a sign-in within the last 10 minutes (`RECENT_AUTH_MINUTES`); a session started with a recovery code may set up its new passkey or password at any time.
- **Passkeys:** SimpleWebAuthn. The relying party ID is the request's host name and the expected origin is the request's origin, which keeps the app host-agnostic. Discoverable credentials, user verification required.
- **Passwords:** backup only. 12+ characters, zxcvbn score 3+ with a built-in common-password list (no outside lookups), Argon2id.
- **Abuse limits** (`auth/routes.ts`, `security/blocker.ts`): password and recovery-code tries are limited per username (5 per 15 minutes; passkeys still work meanwhile), and passkey prompts per address (60 per 10 minutes). Addresses that keep failing (10 in 15 minutes), probe scanner paths, guess invite links or hit unknown API routes are blocked for an hour, or a day (repeat offenders, scanners). Private and local addresses are never blocked. Admins see and lift blocks in the app; the owner also from the console.
- **Requests:** every non-GET API call must be same-origin (Origin or `Sec-Fetch-Site`, or the `x-requested-with` header the app sends) and, for POST/PUT/PATCH, carry a JSON body. Strict security headers, including a CSP with no inline scripts or styles (`http/security.ts`).
- **Notifications:** `Notifier` stores an alert, tells open apps over the live channel, and pushes it to phones that have notifications on, respecting mutes and the lock-screen preview choice. VAPID keys are made once and kept in the database. New-device alerts go only to the account's owner.
- **Live channel:** one WebSocket per open app. Events only say *what changed* (`notification`, `me-changed`, `people-changed`, `trips-changed`, `money-changed` with the trip's id, `signed-out`); the app refetches. Close code 4001 means signed out.
- **Trips** (`trips/`): `repo.ts` holds who may see, edit, create and answer for a trip (members see every trip; guests see the trips they're invited to until those end, then only the ones they went to). `routes.ts` has Home (`/api/home` picks the current trip, the latest by start date, and its mode: before, during or after), trip CRUD with an edit log (`trip_edits`), RSVPs, guests and the cover upload. `alerts.ts` decides who hears about what; `reminders.ts` sends RSVP nudges and the "starts soon" reminder once each (`trip_reminders_sent`).
- **Files** (`files/store.ts`): each stored file (trip covers, pool receipts and photos now, Media later) gets its own random AES-256-GCM key, wrapped with the master key's file key and kept in the `files` table; the bytes are encrypted in 64 KiB chunks under `DATA_DIR/files/`. Pictures arrive already resized by the phone and are checked by their first bytes, not their name. `/api/files/:id` serves a file only to people who can see its trip (never a deleted pool's).
- **Outside services** (`outside/http.ts`): every call to Open-Meteo, the NWS, OpenRouteService and OpenFreeMap goes through one `Outside` class with time limits and a plain User-Agent. Tests set `OUTSIDE_SERVICES_URL`, which sends every service to `<url>/<service>` (`forecast`, `archive`, `air`, `nws`, `ors`, `tiles`), so no test reaches the real ones.
- **Weather** (`weather/`): `openmeteo.ts` fetches and caches answers (`weather_cache`, shared in-flight requests, falls back to the last answer when a service is down). `service.ts` builds a report for any date range: the forecast for up to ~16 days, the archive for past dates, typical weather from the last 10 years beyond the forecast, air quality and dust, and the sun and moon worked out locally (`shared/src/astro.ts`). It also checks NWS warnings for the current trip, chains updates of one warning by their `references`, ranks them (warning > watch > advisory, then severity) and pushes new or upgraded ones to people going, from 2 weeks before through the trip's end. A person's dismissal (`alert_dismissals`) holds until the level goes up. `routes.ts` serves weather, dismissals, the route preview (location rounded to 2 decimals; the key stays on the server) and the map proxy (`/api/map/style.json`, `/api/map/t/*`), which rewrites OpenFreeMap's URLs to itself so the CSP can stay `'self'`.
- **Money** (`money/`): pools and expenses belong to a trip. `repo.ts` loads a trip's money in one pass (`loadMoney`: pools, who's in them, payments and their parts, forgiven and kept amounts) and runs each pool through `poolMath()` in `shared/src/money.ts`, the one place shares, balances and refunds are worked out (whole cents; extra cents of an even split go to the earliest RSVPs; pledges above the final cost shrink in proportion). My to-do, the pool page, Home's card and the Money badge, "Paying for someone else?" (`/api/money/owing`) and the CSV all read that one state, so their numbers agree. `routes.ts` has the pools (create, edit, pledge, opt in, bought, hand off, forgive, keep a refund, receipt and photos, comments, delete and restore) and the reads (`/api/money`, `/api/pools/:id`, `/api/money/history`, and `/api/money/export.csv` for admins); `payments.ts` has "I paid" and refunds (`/api/payments`) with Got it, Didn't get it, I did send it, Undo and cancel. A payment counts only once the person paid taps Got it, and one payment can cover several pools (`payment_parts`, earliest pay-by date first). Every change goes into `money_events` for the change history; "Didn't get it" entries carry `visible_to`, so only the people involved see them. Deleting a pool is a soft delete: it can be restored from the history for 30 days, then the hourly maintenance job erases it with its receipt and photos. `alerts.ts` decides who hears about what (notification category `money`), and `reminders.ts` runs as the `money-reminders` job, sending each reminder once (`money_reminders`).
- **Job queue** (`jobs/runner.ts`, registered in `maintenance.ts`): named jobs stored in the `jobs` table with their next run time, so a restart picks up where it left off. Each run is retried with growing waits (1, 5, 15, 60 minutes) after a failure. `kick(name)` runs one soon (a new trip or off-ramp kicks the weather). Jobs now: `maintenance` (hourly clean-up, including the pools deleted 30 days ago), `weather` (every 15 minutes), `trip-reminders` and `money-reminders` (both hourly). Media processing will join them.
- **Console tool:** `server/src/cli.ts`, run in the container as `desert-gang` (recovery sheet, restore key, recovery code, blocked addresses).

## Web app

- **Routing gate** (`web/src/routing.ts`): one function decides where someone may be from the bootstrap (`/api/bootstrap`): setup on a fresh install, sign-in or invite links when signed out, "make a new passkey or password" after a recovery code, then the onboarding steps in order. It's unit-tested.
- **Data:** TanStack Query. Query keys live in `api/queries.ts`; `setMe` updates the signed-in person everywhere at once. A 401 anywhere signs the app out.
- **Session helpers** (`session.tsx`): `useMe()`, `useRecentAuth()` (wraps a sensitive change in the "Confirm it's you" sheet when needed, and retries once if the server asks), toasts.
- **Passkeys** (`lib/passkeys.ts`): wraps SimpleWebAuthn with friendly errors; autofill sign-in where the browser supports it. On iPhone, `create()` must follow a tap closely, so passkey buttons call the API and then the prompt right away.
- **Push** (`lib/push.ts`, `sw.ts`): permission is asked inside the tap (iPhone requires it); the service worker shows notifications and opens the right screen. Signing out turns notifications off for that device.
- **Service worker:** precaches the app shell so it opens fast and offline; a new version waits for the person to tap Reload. MapLibre (`screens/trip/MapView.tsx`, about 1 MB) loads only when a map is shown and isn't precached (`globIgnores` in `vite.config.ts`); its worker is a separate file set with `setWorkerUrl`, which keeps `worker-src 'self'`.
- **Offline for the drive** (`lib/saved.ts`): the bootstrap, Home, each trip, its weather and the last route are saved in `localStorage` as they load, and used only when the server can't be reached; Home then says it's showing what was saved. Signing out clears them.
- **Money screens** (`screens/money/`): My to-do (`Money.tsx`), All pools, Change history (`History.tsx`; grouping by camp day in `history.ts`), the new and edit pool form, the pool page and the pay sheet (`PaySheet.tsx`; pay buttons from `payLinks()` in shared). Pieces they share (progress bars, state chips, debt and Got it rows) are in `parts.tsx`; bar widths are set through refs because the CSP allows no inline styles. Each screen takes `?trip=` and otherwise shows the current trip. `HomeCard.tsx` is Home's money card (before and after a trip, not during); the Money badge in the tab bar and sidebar comes from Home's `money.badge`.
- **Trip accent** (`lib/accent.ts`): the phone takes the cover's average colour while resizing it (re-encoding also drops the photo's location); the server makes it easy to read (`accentFrom` in `shared/src/trips.ts`), and the app sets `--trip-*` custom properties on the page root, which `tokens.css` uses for `--accent` and friends.
- **Look:** design tokens in `styles/tokens.css` (light and dark, with an in-app override), all type in `rem` so phone text-size settings apply, no outside fonts or CDNs. Admin-only screens load on demand.
- **Shared rules without zod:** the app imports `@dg/shared/client`, which has the same checks the server's zod schemas are built from (`shared/src/validate.ts`), so zod never reaches the download. Lint and a test enforce it.

## Building and releasing

- **Image** (`Dockerfile`): build stage (web app + bundled server), a dependencies stage with only the server's packages, and a small final stage on `node:24-trixie-slim` with `tini`, running as user 568 (TrueNAS's `apps` user). Only `/data` and `/keys` are writable; the compose file runs it read-only with no capabilities.
- **Install scripts are off** (`.npmrc`): native modules ship prebuilt binaries, and npm 11 would otherwise compile SQLCipher from source.
- **GitHub Actions:** `checks.yml` runs on every push. `image.yml` publishes to `ghcr.io/seventwelvia/the-gang-does-the-desert`: version tags (`v1.2.3`) publish `1.2.3`, `1.2` and `latest`; the repository's default branch publishes `edge` (whatever the branch is called); a manual run builds any branch as `sha-…`. Every image also gets its commit's `sha-…` tag.
- **Releasing:** tag a commit `vX.Y.Z` and push the tag. TrueNAS installs follow `latest`, so the owner sees the update and clicks Update. The private test install follows `edge`.

## Tests

- `server/test/`: the real app in memory against a temporary encrypted database, with a software passkey authenticator, a fake clock, fake push and fake outside services (`fakeServices.ts`: made-up but steady weather for any date, NWS alerts the test sets, a route, map tiles). Covers setup, invites, passkeys, passwords, sessions, recovery, people, push, live updates, security, the console tool, trips, RSVPs, guests, covers, reminders, weather, warnings, routes, the map proxy and the job queue, and Money (`money*.test.ts` with `moneyKit.ts`: pool math through the API, who may do what, guests, payments and refunds, forgiving, delete, restore and purge, history, the CSV, files and reminders on the fake clock).
- `web/src/**/*.test.ts`: the routing gate, the zod-free shared entry point, and the Money screens' history grouping and helpers.
- `shared/src/*.test.ts`: the shared rules, and the money math (`money.test.ts`: splits, pool math, allocating a payment, pay links, history wording, CSV cells).
- `e2e/`: Playwright in Chromium, with a virtual authenticator for each person's phone. `npm run test:e2e` builds the app, then each test file starts the built server in production mode on its own temporary data, so files run side by side while the steps in a file run in order. `accounts.spec.ts` walks through setup, invites, live updates, nicknames, recovery, passkey autofill, the passkey button, passwords, admin-only screens and leaving; `trips.spec.ts` follows a trip from none to the countdown, RSVPs, a warning each person hides, Weather, Directions, Trip setup and its cover, a guest, a past trip, the trip itself, no signal and the recap; `layout.spec.ts` checks every screen at the largest text size and dark mode on a desktop screen. `e2e/support/fakeServer.ts` serves the same fake outside services over HTTP for the test server (`app.fake` lets a test add NWS alerts or read the calls made). Any console error, uncaught page error or server error fails the test. On a failure, screenshots of every open screen and the server's output are attached (CI keeps them as the `e2e-results` artifact).
  - The virtual authenticator approves every passkey prompt by itself, including the sign-in screen's autofill prompt, so tests turn that off (`approvePasskeyPrompts(false)`) for a phone that should wait on the sign-in screen.
  - New-device alerts aren't sent in an account's first hour, so the browser tests can't see one; the server tests cover them with a fake clock.
  - `E2E_SKIP_BUILD=1` skips the build when it's fresh.
