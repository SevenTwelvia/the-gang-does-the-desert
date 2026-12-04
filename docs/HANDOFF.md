# Handoff: The Gang Does the Desert

Status as of Dec 4, 2026: **ready to build.** Mockups are approved, every open question is answered, and the architecture is signed off.

Start the next session with: *"Read docs/HANDOFF.md and docs/requirements.md on branch claude/focused-hypatia-rtghmv, then start the build: project setup first, then accounts, invites and passkeys."*

## Where things are

| What | Where |
|---|---|
| Requirements and every decision (the source of truth) | `docs/requirements.md`. Owner answers are marked **Decided** or "(owner, Dec 3/4)". Section 14a lists mockup questions with their answers or defaults. |
| Clickable mockups (53 screens, 10 pages) | https://claude.ai/artifact/93vxUVsGgV2mLQe3wHk8dd (version 50, shared with anyone who has the link) |
| Mockup source files (copy of version 50) | `design/mockups/` (`*.dc.html` boards + `canvas.json`) |
| Build briefs used for the mockups | `design/briefs/BRIEF.md` (format rules, design language, sample scenario, people, data, density rules), `design/briefs/BRIEF-DESKTOP.md` |
| Mockup tools | `design/tools/` (see below) |
| Branch | `claude/focused-hypatia-rtghmv` |

## What's done

- Requirements doc, fact-checked and updated with all owner answers through Dec 4.
- Mockups: phone screens for all five tabs, onboarding, profile & admin, Desert Wrapped, desktop Home / Media / Chat, the TV ceremony, the design language, dark mode, and the app icon (A, sun over dunes, chosen).
- Density pass ("data dense, but not a slog") on every long screen, a cross-screen audit (67 findings, adversarially verified, fixes applied), and every open mockup question answered or defaulted by the owner.

## Next steps

1. **Owner inputs: none needed up front.**
   - Trip dates, the off-ramp pin, categories, admins and organizers are all entered in the app.
   - The owner is the sole admin to start, via the first-run setup code (requirements §12).
   - No hostnames are configured.
   - The GIPHY and OpenRouteService keys are environment variables set at install.
   - Hardware: i9-14900K, 128 GB RAM, 100+ TB RAIDZ2.
2. **Architecture: approved by the owner (Dec 4)** (requirements §13): one TrueNAS Docker Compose app with a **single container**.
   - The web app, API and WebSocket run alongside a built-in job queue for media conversion, Whisper transcripts, weather, notifications and Wrapped.
   - Heavy jobs run as low-priority, unprivileged child processes.
   - Storage: SQLite + SQLCipher, and per-file AES-256-GCM with wrapped keys.
   - Releases: GitHub Actions builds images into a private registry.
3. **Build**, in the order from §13, with a private test install on the NAS early:
   1. accounts, invites and passkeys
   2. trips, Home and weather
   3. Money
   4. Chat
   5. Media
   6. Prizes and the ceremony
   7. Desert Wrapped
4. **Then**: notification hardening, real-device testing (iPhone and Android), a security review, a key-recovery and snapshot-restore drill, group invites, and a release freeze before the trip.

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
