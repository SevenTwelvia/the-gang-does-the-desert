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
- **Live channel:** one WebSocket per open app. Events only say *what changed* (`notification`, `me-changed`, `people-changed`, `signed-out`); the app refetches. Close code 4001 means signed out.
- **Console tool:** `server/src/cli.ts`, run in the container as `desert-gang` (recovery sheet, restore key, recovery code, blocked addresses).

## Web app

- **Routing gate** (`web/src/routing.ts`): one function decides where someone may be from the bootstrap (`/api/bootstrap`): setup on a fresh install, sign-in or invite links when signed out, "make a new passkey or password" after a recovery code, then the onboarding steps in order. It's unit-tested.
- **Data:** TanStack Query. Query keys live in `api/queries.ts`; `setMe` updates the signed-in person everywhere at once. A 401 anywhere signs the app out.
- **Session helpers** (`session.tsx`): `useMe()`, `useRecentAuth()` (wraps a sensitive change in the "Confirm it's you" sheet when needed, and retries once if the server asks), toasts.
- **Passkeys** (`lib/passkeys.ts`): wraps SimpleWebAuthn with friendly errors; autofill sign-in where the browser supports it. On iPhone, `create()` must follow a tap closely, so passkey buttons call the API and then the prompt right away.
- **Push** (`lib/push.ts`, `sw.ts`): permission is asked inside the tap (iPhone requires it); the service worker shows notifications and opens the right screen. Signing out turns notifications off for that device.
- **Service worker:** precaches the app shell so it opens fast and offline; a new version waits for the person to tap Reload.
- **Look:** design tokens in `styles/tokens.css` (light and dark, with an in-app override), all type in `rem` so phone text-size settings apply, no outside fonts or CDNs. Admin-only screens load on demand.
- **Shared rules without zod:** the app imports `@dg/shared/client`, which has the same checks the server's zod schemas are built from (`shared/src/validate.ts`), so zod never reaches the download. Lint and a test enforce it.

## Building and releasing

- **Image** (`Dockerfile`): build stage (web app + bundled server), a dependencies stage with only the server's packages, and a small final stage on `node:24-trixie-slim` with `tini`, running as user 568 (TrueNAS's `apps` user). Only `/data` and `/keys` are writable; the compose file runs it read-only with no capabilities.
- **Install scripts are off** (`.npmrc`): native modules ship prebuilt binaries, and npm 11 would otherwise compile SQLCipher from source.
- **GitHub Actions:** `checks.yml` runs on every push. `image.yml` publishes to `ghcr.io/seventwelvia/the-gang-does-the-desert`: version tags (`v1.2.3`) publish `1.2.3`, `1.2` and `latest`; the repository's default branch publishes `edge` (whatever the branch is called); a manual run builds any branch as `sha-…`. Every image also gets its commit's `sha-…` tag.
- **Releasing:** tag a commit `vX.Y.Z` and push the tag. TrueNAS installs follow `latest`, so the owner sees the update and clicks Update. The private test install follows `edge`.

## Tests

- `server/test/`: the real app in memory against a temporary encrypted database, with a software passkey authenticator, a fake clock and fake push. Covers setup, invites, passkeys, passwords, sessions, recovery, people, push, live updates, security and the console tool.
- `web/src/*.test.ts`: the routing gate, and the zod-free shared entry point.
- `shared/src/shared.test.ts`: the shared rules.
- `e2e/`: Playwright in Chromium, with a virtual authenticator for each person's phone. `npm run test:e2e` builds the app, then each test file starts the built server in production mode on its own temporary data, so files run side by side while the steps in a file run in order. `accounts.spec.ts` walks through setup, invites, live updates, nicknames, recovery, passkey autofill, the passkey button, passwords, admin-only screens and leaving; `layout.spec.ts` checks every screen at the largest text size and dark mode on a desktop screen. Any console error, uncaught page error or server error fails the test. On a failure, screenshots of every open screen and the server's output are attached (CI keeps them as the `e2e-results` artifact).
  - The virtual authenticator approves every passkey prompt by itself, including the sign-in screen's autofill prompt, so tests turn that off (`approvePasskeyPrompts(false)`) for a phone that should wait on the sign-in screen.
  - New-device alerts aren't sent in an account's first hour, so the browser tests can't see one; the server tests cover them with a fake clock.
  - `E2E_SKIP_BUILD=1` skips the build when it's fresh.
