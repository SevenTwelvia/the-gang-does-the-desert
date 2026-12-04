# Desert Gang mockups — build brief (read all of it before writing)

You are building clickable phone mockups for **The Gang Does the Desert** ("Desert Gang"), a private app for 10–20 friends who take a yearly desert camping trip. The owner will review these screens on a design canvas, click through them in Play mode, and approve or change them before any real code is written. The owner explicitly does **not** want unilateral design decisions: these screens are *proposals* that make every decided requirement visible. Fidelity to the decisions matters more than invention.

Paths (all absolute):
- SCRATCH = `/tmp/claude-0/-home-user-the-gang-does-the-desert/725ec062-f9c4-5e74-9c99-a91e37eed90e/scratchpad`
- Requirements (the source of truth): `/home/user/the-gang-does-the-desert/docs/requirements.md` — read the sections for your screens, plus 3 (people/access), 4 (cross-cutting rules), 10 (look/feel) and 12 (defaults).
- Write artboards to: `SCRATCH/canvas/project/<File>.dc.html` (flat folder, exact file names from the spec list).
- The reference screen to copy patterns from: `SCRATCH/canvas/project/Main.dc.html` (Home, written by the lead designer). Match its look, spacing, components and code style exactly.
- Format reference: `SCRATCH/brief/type/artifact-type/reference/format.md` (read it once), plus the "Rules that bite" below.
- Icons: `SCRATCH/brief/ICONS.md` (Lucide set, paste inner markup into the wrapper).
- Checker: `python3 SCRATCH/brief/dclint.py <files>` — run it on every file you write; fix every ERROR; read every WARN.
- Do NOT edit `canvas.json`, `Main.dc.html` or any file outside your assignment. Do NOT publish anything. Do NOT render, screenshot or open a browser (no Playwright). Static work only.

---------------------------------------------------------------------------------------------------

## 0. ROUND 2 — DENSITY PASS (read this first; it overrides earlier sizing guidance)

The owner reviewed draft 1 and said: "We want the app to be data dense, but NOT a slog to get through." Draft-1 screens stack one big card per item, so most run 2–4 phone screens long. The owner picked a direction from a pilot: **"A, but with a little bit of B"**:
- **A = compare-at-a-glance**: items that share fields become compact rows or a table with aligned columns, and tapping a row expands its details inline (see the new `Weather.dc.html`: one table for all four days; tapping a day expands its detail).
- **B = focused detail**: when one thing has several facets, show its key numbers big and switch facets with a segmented control or tabs instead of stacking every section (the expanded day in `Weather.dc.html` borrows B's big-number, 2×2 tiles and sun/moon row).

The two new reference screens (read both, copy their patterns and code style): `SCRATCH/canvas/project/Main.dc.html` (the new compact Home, 1010 px) and `SCRATCH/canvas/project/Weather.dc.html` (844 px). Draft-1 versions for content: `SCRATCH/look/Main.draft1.dc.html`, `SCRATCH/look/Weather.draft1.dc.html`. For every other screen, the current file IS draft 1: redesign it in place (overwrite the same file name), keeping its content and features.

Density rules:
1. **Budget.** The essentials must be visible in the first ~760 px (one phone screen above the tab bar). Overview screens should total about 1.3 screens or less (~1100 px); detail screens may reach ~1300 px only if extra sections are collapsed by default. Bottom sheets stay exactly 390×844. Each assignment line below gives a target; beat it if you can.
2. **Rows, not one card per item.** Lists are compact rows, 44–56 px tall, with an optional 12–13 px second line, grouped inside ONE card with hairline separators. Avatars in rows are 28–32 px.
3. **Tables for comparisons (A).** Items with the same fields (days, pools, people + amounts, categories, winners) get aligned columns.
4. **Tap to expand (A).** Secondary detail (breakdowns, notes, hourly, history, per-person lists beyond the first few) sits behind an expandable row or a "Show all (14)" row. Show ONE example expanded so the owner sees it, and make the toggle work.
5. **Focus switches (B).** A detail screen with several facets uses a segmented control or tabs (e.g. a pool: Overview · Pledges · Comments · History). The main facet is selected; the others work in Play (state).
6. **Horizontal scrollers** for collections of cards (past trips, photo highlights, badges, winners): `display:flex; gap; overflow-x:auto` with partial next card visible.
7. **Compact chrome.** Sub-screens use the 52 px nav bar; no big heroes except Home's (300 px) and story/ceremony screens; slim heroes (≤ 200 px) are fine for During/After/Past trip/Prizes. Tab-root large titles may be 28 px.
8. **Type for density.** Rows use 15 px primary and 12–13 px secondary; key numbers bold. Never below 12 px; touch targets still ≥ 44 px (a 44 px row satisfies it).
9. **Cut repetition, not features.** Remove paragraphs that restate the obvious; keep one-line helper text only where a decision needs it; move long rules (e.g. "How voting works") behind an "How it works" row that expands or opens a sheet. Every decided feature and every interactive control from draft 1 must still exist somewhere (collapsed or in a tab is fine). Do not invent new features.
10. **Measure honestly.** After writing, add up the real height (text wraps at the real width) and set root + `$preview` to it.
11. **No pronouns in app-generated text.** The app stores no pronouns, so anything the app writes (history, activity, notices, chips) uses the name or rephrases: "Sandy changed a pledge", "Chef says they paid $13.31", "everyone repays Big Mike". People's own chat messages and comments can say anything.
12. **Text next to a hole inside a flex container loses its space** ("Pay {{ amount }}" renders as "Pay$25"). Wrap the run in a `<span>`. `dclint.py` now flags this as an error.

Owner answers since draft 1 (apply them wherever they show):
- **A payment counts as paid ONLY after the collector taps "Got it".** "I paid" shows as "Waiting for Got it" and is NOT counted in any paid total, progress bar or "paid back" count. Recompute every paid number so it excludes unconfirmed payments and stays consistent across Money screens and Home (e.g. Firewood: paid $130 confirmed, plus $30 waiting from Smokey and Sunny; Camp kitchen run: 6 of 13 paid back, Chef waiting). The debt clears only after Got it.
- **Nominating:** anyone going can add nominees until voting closes, but **nobody can nominate themselves** (or a team they're on). In pickers, show yourself disabled with "You can't nominate yourself". Team nominees that include you can exist only if someone else added them ("added by Big Mike"). **This also covers your own photos/videos and your own chat messages** (owner, Dec 3): never offer "Nominate" on your own photo or message, and pickers list only other people's items. **You can't add evidence to a nominee you're part of** (no "Add evidence" on your own team). **Admins who aren't organizers can also move the voting close time and lock the category list.**
- **Sign-in:** a passkey first; the backup is a **username + password**. No email is stored. Create-Account asks for name, a username (e.g. "jess.park" for the newcomer), then passkey, with "Use a password instead" as backup.
- **Next trip:** admins and the current trip's organizers create the next trip and appoint organizers. On Home-After, show (to Dusty, who is both) a "Create the 2029 trip" action that links to Trip-Setup.dc.html.
- **Recap:** the post-trip recap is automatic (Desert Wrapped, winners, Best of). No written recap field anywhere.
- **Guests** can upload, comment, favorite and download media from their own trip (Jess can appear as an uploader).
- **Signal & offline (owner, Dec 3):** camp has good signal; the drive there can be spotty. **Keep offline ONLY:** trip info, the last-loaded weather and directions (saved for the drive); chat messages written without signal, which send automatically later (the "Written offline · arrived" late-message label stays); uploads that pause and pick up where they left off. **Dropped, remove from every screen:** offline voting, saved photo previews ("Previews of this trip are saved for offline"), offline "I paid", and offline chat history/pins ("Saved offline · readable with no signal"). Never say signal at camp is weak or missing; frame the rest neutrally ("if you lose signal on the drive", "picks up where it left off").
- **Icon A** (sun over dunes) is the chosen app icon.

Assignments for this pass (file → target height → what to do):
MONEY
- `Money.dc.html` → ≤ 900. One summary card (You owe $58.31 · Owed to you $25.00 to confirm). "You owe" = one card of compact person rows (avatar, name, one-line breakdown, amount, Pay button; Tumbleweed's Pay stays a plain button). "To confirm" rows with working Got it. Merge pledges + deadlines into one "Coming up" card of rows. Past-trip debts and change history as two rows in a final card.
- `Money-Pools.dc.html` → ≤ 1000. One compact row per pool (name, type chip, collector avatar, thin 4 px 3-state bar, "$160 of $240" style amounts, your status as the second line), all in one card; trip totals as a one-line header.
- `Pool-Firewood.dc.html` → ≤ 1300 (from 3600). Summary header (goal, bar + legend in one line, pay-by and buy-date chips) and your-pledge actions; then a segmented control **Overview · Pledges (11) · Comments (3) · History** with Overview selected (itemized list as compact rows, store link row, note + photo thumbnail). Pledges/Comments/History work as tabs (state). Collector tools collapse into one "Collector tools" expandable row.
- `Expense-Kitchen.dc.html` → ≤ 1200. Small receipt thumbnail (tap to zoom stays) beside the summary; split + rounding note in one line; tabs **People (14) · Comments (2) · History** with People selected as compact rows with state chips (6 of 13 confirmed + Chef waiting).
- `New-Pool.dc.html` → ≤ 1300. Kind picker as a 2×2 grid of compact choice tiles; core fields grouped; optional fields (itemized list, notes & photos, link) under one "More details" expandable section (open it in Play).
- `Money-History.dc.html` → ≤ 1100. Compact rows (28 px avatar, one-line sentence, time + pool chip on line two), day headers, working filter chips.
- `Pay-Sheet.dc.html` stays 390×844. Only update copy for the Got-it rule ("It counts once Big Mike taps Got it").
PRIZES
- `Prizes.dc.html` → ≤ 1100 (from 2970). Slim header (title, countdown, "You've voted in 6 of 10" + progress). Categories as compact rows (emoji, name, loser tag, second line "Your pick: …" / "Not voted"). "How voting works" becomes one expandable row. Organizer tools become one expandable row. Hall of Fame as one row.
- `Prizes-Vote.dc.html` → ≤ 1200. Nominees as compact radio rows with small evidence thumbnails inline and an "Add evidence" text link; your own team nominee disabled ("You're on this team"); "Add a nominee" row; Save vote button.
- `Prizes-Nominate.dc.html` stays 844. Apply the no-self-nomination rule (Dusty shown disabled in the person/team pickers).
- `Prizes-Categories.dc.html` → ≤ 1200. Compact category rows; suggestions as compact rows with +1; lock notice one line; organizer tools as one expandable row.
- `Hall-of-Fame.dc.html` → ≤ 1200. Year segmented control (2028 · 2027); winners as a compact table (emoji, category, winner + avatar); all-time leaderboard as a compact table (top 5 + "Show all").
HOME (Main and Weather are done)
- `Home-During.dc.html` → ≤ 1100. Slim hero (~200 px, "Day 2 of 4"); NWS Wind Advisory as a compact banner; "Right now" as a compact stat grid; quick actions (Vote, Upload, Chat) as three compact tiles in one row; tonight + tomorrow as two rows; getting-there as one row.
- `Home-After.dc.html` → ≤ 1100. Slim hero; compact Wrapped card; winners as a horizontal scroller of small cards; Best of as a 4-thumbnail strip; settle-up as one row; "Create the 2029 trip" action; past trips as compact rows.
- `Directions.dc.html` → ≤ 1000. Map ~280 px; one card with distance + destination + coordinates/Copy; hand-off buttons as a 3-up row; the notes as one-line callouts.
- `Past-Trip.dc.html` → ≤ 1300 (from 2660). Slim hero (2027 accent); a one-line stats row; segmented **Highlights · Winners · Weather · Money** with Highlights selected (others work in Play).
YOU
- `Profile.dc.html` → ≤ 1000. Compact header (avatar, nickname + flair, real-name reveal); badges + trophies as horizontal scrollers; stats as one row; payment handles + nickname history as compact rows ("Show all").
- `Settings.dc.html` → ≤ 1200. iOS-style grouped rows. Show the main notification switches as compact switch rows (Weather warnings included); lock-screen previews as a compact segmented control; the rest as rows with chevrons.
- `Admin-Members.dc.html` → ≤ 1300. Invite card compact (QR thumbnail + link + role + expiry in one card); members as compact rows with role chips (show 8 + "Show all 17"); security and recovery as rows.
- `Trip-Setup.dc.html` → ≤ 1300. Grouped form rows with the value on the right ("Dates   Thu, Jan 27 – Sun, Jan 30 ›"), tap to edit (one row shown expanded). Cover photo row with the accent swatch and "readable ✓". No recap field.
- `Search.dc.html` → ≤ 1100. Compact result rows with type icons, grouped with "See all".
CHAT & MEDIA
- `Chat.dc.html` → ≤ 2000 (a conversation scrolls by nature, but tighten it): group consecutive messages from the same person (one avatar + name per group), 28 px avatars, tighter bubble spacing, one-line pins banner and guest banner. Keep every chat feature visible.
- `Chat-Pins.dc.html` → ≤ 900. Compact rows.
- `Media.dc.html` → ≤ 1100. Header, trip switcher, filters and upload status in two compact rows above the grid.
- `Media-Upload.dc.html` → ≤ 1000. Queue as compact rows; batch caption/tags/hashtags in one collapsed "Add details to all" row; notes cut to one line each; neutral signal wording.
GETTING STARTED
- `Invite.dc.html` → ≤ 844. `Create-Account.dc.html` → ≤ 900 with the username field. `Install-Guide.dc.html` → ≤ 900. `Setup-Notifications.dc.html` → ≤ 1000 (compact notification-type rows; lock-screen choice as a compact segmented control).

---------------------------------------------------------------------------------------------------

## 1. The file format (Design Component `.dc.html`) — rules that fail silently if broken

Skeleton (copy Main.dc.html's head/helmet exactly, change only `<title>` and the root size):

```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Screen name</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&amp;display=swap">
<style>
body{margin:0;background:#F5F3F0}
*{box-sizing:border-box}
a{color:#8A3D18}a:hover{color:#5E2810}
button{font:inherit;cursor:pointer}
</style>
</helmet>
<div style="width: 390px; height: NNNpx; display: flex; flex-direction: column; background: #F5F3F0; color: #1C1917; font-family: Inter, -apple-system, system-ui, sans-serif; -webkit-font-smoothing: antialiased; overflow: hidden">
  ... screen ...
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"accent":{"editor":"color","default":"#BF5522","options":["#BF5522","#2C32F2","#1F7A5C","#9D2F6B"]},"$preview":{"width":390,"height":NNN}}'>
class Component extends DCLogic {
  renderVals() {
    const accent = this.props.accent ?? '#BF5522';
    return { accent };
  }
}
</script>
</body>
</html>
```

- Keep `<script src="./support.js"></script>` EXACTLY. One `<x-dc>`. The root `<div>` is the first element after `</helmet>`, FIXED `width`/`height` in px, equal to `$preview`.
- Close every non-void element, including SVG children: `<path d="..."></path>` (never `<path/>`). Quote every attribute.
- `{{ hole }}` = dotted lookup ONLY (`{{ item.name }}`, `{{ $index }}`, `{{ true }}`). Never `{{ a + b }}`, `{{ !x }}`, `{{ x ? y : z }}`, `{{ fn() }}`. Compute everything in `renderVals()` and return it by name.
- Attributes: `x="{{ path }}"` passes the raw value (functions, booleans); `style="color: {{ accent }}; ..."` interpolates. Never `style="{{ wholeStyle }}"`.
- Events: `onClick="{{ handler }}"` where `handler` is returned by `renderVals()`. Per-item handlers: attach in `renderVals()` (`items: xs.map(x => ({...x, pick: () => this.setState({picked: x.id})}))`) and bind `onClick="{{ item.pick }}"`.
- Branches: `<sc-if value="{{ cond }}" hint-placeholder-val="{{ true }}">…</sc-if>` (no else — use two sc-ifs with `cond` and `notCond`). Loops: `<sc-for list="{{ items }}" as="item" hint-placeholder-count="3">…</sc-for>`. Always set the hint attributes.
- State: `constructor(...args) { super(...args); this.state = {...}; }`, `this.setState`. Plain JS only: no TypeScript, no import/export, no `document`, no `innerHTML`, no fetch, no global key handlers. All UI is markup, never built by script.
- Links between screens: `<a href="Money.dc.html">` (the target must be one of the artboard file names listed in section 7). Style the `<a>` itself as the button; never put a `<button>` inside an `<a>`. A control that does nothing in the mockup is a `<button type="button">`.
- Images: only the `/_blob/...` URLs in section 4, used in `<img src>` with `object-fit: cover`. No `background-image` in inline styles, no data: URIs, no other hosts. Icons are inline SVG from ICONS.md; **never emoji as icons**. (Emoji are allowed only as *content*: Desert Olympics category emoji, chat reactions, a chat message someone typed.)
- Prefer literal markup for copy (so the owner can retype it in place). Use `renderVals()` data + `sc-for` only for things that genuinely repeat AND change with state; otherwise write rows literally.
- Tweaks: every screen declares the same single tweak prop `accent` (as in the skeleton). Derive tints in JS when needed (copy `mix()` from Main.dc.html: `accentSoft = mix(accent, 0.12, '#FFFFFF')`, `accentInk = mix(accent, 0.72, '#000000')`). Dark-mode screens add nothing else. Do not add other tweaks.
- Size: phone screens are 390 px wide. Height = the full scrolled length of the screen (a tall "long screenshot"; over-tall beats clipped). Bottom sheets and full-screen viewers are exactly 390×844. After writing, add up your heights (padding, gaps, each text line at its line-height, wrapped lines at the real width) and set the root height and `$preview` height to that total (round up to the next 10). Report the final height.
- Keep `<helmet>` to fonts + the 5 style lines (Prizes/Wrapped/ceremony screens may add Nunito to the Google Fonts URL: `family=Inter:wght@400;500;600;700;800&amp;family=Nunito:wght@700;800;900`).
- Lean markup: about 12–30k characters per screen is normal here. Never cut required content to save characters.

## 2. Design language (match Main.dc.html)

Direction chosen by the owner: **clean and minimal, Apple-like, the photos do the talking.** Big hero photo; the app's accent color is taken from that year's cover photo (readability-checked); playful only where it fits (Prizes, empty states, reminders, Wrapped); clear and straight in Money and settings. Light/dark follows the phone. Standard modern app, respects text size.

Colors (light):
| token | value | use |
|---|---|---|
| bg | `#F5F3F0` | screen background (warm grouped gray) |
| surface | `#FFFFFF` | cards, sheets, tab bar |
| surface-2 | `#F7F4F0` / `#F2EEE9` | inset tiles / secondary buttons on white |
| separator | `#EFEAE4` (inside cards), `#E7E2DB` (tab bar, hairlines on bg) |
| text | `#1C1917` | primary text |
| text-2 | `#625A52` | secondary text, captions (passes 4.5:1 on bg and white). There is no lighter text color — don't invent one. |
| accent | `{{ accent }}` default `#BF5522` (taken from the 2028 cover photo) | primary buttons, links, active tab, selected states. As TEXT, use it only on white surfaces; on bg/tints use `{{ accentInk }}`. |
| accent-soft / accent-ink | `{{ accentSoft }}` / `{{ accentInk }}` | tinted chips and their text |
| warning | bg `#FDF0D5`, text `#8A4B08` | deadlines, wind advisory |
| danger | bg `#FDE8E8`, text `#B42318` | NWS warnings, destructive actions |
| success | `#1F7A3F` (text/icons), bg `#E6F4EA` | confirmed payments ("Got it") — always pair with a check icon + words, never color alone |
| badge | `#D92D20` with white text | tab badges, unread counts |
| info blue | `#2F6BE0` | the map route line / "you" dot only |

Dark mode (only the Dark-* screens): bg `#0C0A09`, surface `#1C1917`, surface-2 `#292524`, separator `#3A3430`, text `#FAFAF9`, text-2 `#B5ADA5`, accent fills stay `{{ accent }}` with white text; accent as text on dark = `#FB923C`; warning bg `#3A2A10` text `#F7C77A`.

Type: Inter (stand-in for the phone's system font). Large title 34/41 800 letter-spacing -0.02em · screen title in a nav bar 17/22 600 · section title 20/25 700 · headline 17/22 600 · body 17/24 400 · callout 15/20 · footnote 13/18 · caption 12/16 (minimum; tab labels 11/13 600 only). Numbers that matter (amounts, countdowns) 28–44px 800. Playful display (Prizes, ceremony, Wrapped only): Nunito 800–900.

Spacing & shape: 16 px side gutters; 24 px between sections; cards `background:#FFFFFF; border-radius:18px; padding:16px`; inner tiles radius 12–14; primary buttons height 48–52, radius 14 (or pill 999 for compact "Pay"-style buttons, height 44); secondary buttons `#F2EEE9` bg, text `#1C1917`; chips pill `padding:6px 10px; font-size:13px; font-weight:600`. Touch targets ≥ 44 px. Text contrast ≥ 4.5:1. Flex/grid with `gap` for every group of siblings. No gradient washes (a dark scrim over a photo for legible text is fine), no left-border accent cards, no drop-shadow-heavy cards, no emoji icons, no fake status bar, no fake keyboard (leave room at the bottom of a compose screen instead).

### Reusable patterns (copy the markup from Main.dc.html)
- **Tab bar** (every main-tab screen and most sub-screens keep it): 5 links — Home `Main.dc.html`, Money `Money.dc.html`, Media `Media.dc.html`, Chat `Chat.dc.html`, Prizes `Prizes.dc.html`. Active tab: `aria-current="page"`, color `{{ accent }}`. Badges (sample state): Money **4**, Chat **8** (before the trip). During the trip (Fri Jan 28): Money 1, Media 12, Chat 23, Prizes 1 (a red dot or count — "vote waiting"). Use the numbers that fit your screen's moment. Sheets/viewers/onboarding don't show the tab bar.
- **Nav bar** for sub-screens (no hero): `<header>` 52 px tall, white or bg: back link (chevron-left icon + parent name, `<a href="Parent.dc.html">`, min 44×44) on the left, title 17/600 centered, optional trailing icon button (aria-label!). Optional large title below (34/800) for top-level tab screens without a hero (Money, Media, Chat, Prizes).
- **Avatar**: initials circle, white bold initials on the person's color (section 5). Sizes 32 (stacks, with `border: 2px solid #FFFFFF` and `margin-left:-8px`), 40 (rows), 72–96 (profile).
- **Row**: `display:flex; align-items:center; gap:12px; min-height:56px` + hairline `border-top:1px solid #EFEAE4` between rows inside a card.
- **Bottom sheet** (390×844 board): show the screen behind it as a calm abstraction — top ~120–200 px: the parent screen's bg with a dark scrim `rgba(12,8,6,0.45)` over it (a couple of faint card shapes are enough, no fake detail); then the sheet: `background:#FFFFFF; border-radius:22px 22px 0 0; padding: 8px 16px 32px`; grabber `36×5 radius 3 #D6CFC6` centered; header row with "Cancel"/"Done" (links back to the parent screen) and a 17/600 title.
- **Section header** inside cards: 20/700 title + optional trailing link "Details ›" in `{{ accent }}` (min-height 44).
- **Money progress bar** (one bar, three states that differ in LIGHTNESS, never by hue alone, always labelled): track `#EFEAE4`; pledged = `{{ accentSoft }}` with a 1px `{{ accent }}` dashed outline; paid = `{{ accent }}` at 55% opacity… simpler: use three stacked segments — bought `#1C1917`, paid `{{ accent }}`, pledged `{{ accentSoft }}` — and a legend row under it with small swatches + words + amounts ("Bought $0 · Paid $160 · Pledged $230 of $240").

Copy voice: plain, friendly, short. Money and settings are literal ("You owe Big Mike $38.31"). Playful lines are welcome in Prizes, empty states, reminders and Wrapped ("Voting closes in 31 h. No pressure. Some pressure."). Use real words not jargon (say "Add to Home Screen", not "PWA"; "Face ID or fingerprint" not "WebAuthn"). Times in camp time, US formats ("Fri, Jan 28 · 2:15 PM", "$38.31", "64°", "mph", "mi").

## 3. Scenario & timeline (keep every screen consistent with this)

- The app launched in early 2027; **2027 "Mirage"** (Thu Jan 28 – Sun Jan 31, 2027) was the first trip in the app. Trips before 2027 aren't in the app.
- Current trip: **2028 "Golden Hour"** — Thu, Jan 27 – Sun, Jan 30, 2028. Same exact camp spot every year (US desert). Directions only go to the closest paved-road off-ramp: **Exit 42, Old Mine Rd**. From the viewer's home: **287 mi, about 4 h 40 min** driving; straight-line 214 mi.
- Description: "Same spot, more firewood, and a ceremony worth staying up for." Organizers: Dusty and Big Mike. Admins: Dusty and The Professor.
- Moments used by the screens:
  - **Before** = Mon, Jan 17, 2028 (10 days out; forecast now covers all 4 trip days).
  - **During** = Fri, Jan 28, 2028, 2:15 PM (day 2 of 4). Wind Advisory in effect.
  - **Voting** opens Thu, Jan 27 (trip start) and closes **Sat, Jan 29 at 10:00 PM** camp time (organizers can move it). Ceremony Sat night after voting closes, ~10:30 PM.
  - **After** = Tue, Feb 1, 2028.
- You (the viewer) are **Dusty** (Dustin Hale), admin + organizer, going.

Weather (Open-Meteo forecast as of Jan 17; NWS for alerts; attribution line "Weather: Open-Meteo (CC BY 4.0) · Warnings: National Weather Service" wherever weather data appears):
| day | sky | high/low | wind (gust) mph | rain chance / amount | dust (AQI) | UV |
|---|---|---|---|---|---|---|
| Thu 27 | sunny | 68° / 38° | 6 (14) | 0% / 0 in | 28 Good | 4 |
| Fri 28 | windy | 64° / 41° | 18 (32) | 5% / 0 in | 64 Moderate (dust) | 4 |
| Sat 29 | partly cloudy | 61° / 36° | 9 (20) | 15% / 0.02 in | 35 Good | 3 |
| Sun 30 | sunny | 66° / 35° | 5 (12) | 0% / 0 in | 25 Good | 4 |
Typical for these dates (last 10 years): high 65°, low 37°, rain on 1 day in 12, avg wind 8 mph. Sunrise 6:51 AM, sunset 5:18 PM, civil twilight ends 5:44 PM. Moon: new moon Jan 26 → thin waxing crescent all trip (1% Thu → 16% Sun), sets ~1 h after sunset → dark skies. During-moment live conditions (Fri 2:15 PM): 63°, wind 18 gusting 34, AQI 88 Moderate (blowing dust), UV 3, sunset in 3 h 3 min. **Wind Advisory** (NWS): Fri 10 AM – 10 PM, SW winds 20–30 mph, gusts to 45 mph, blowing dust may cut visibility.

## 4. Image assets (use these exact URLs; `alt` text required, `alt=""` if decorative)

| what | url | shape |
|---|---|---|
| 2028 cover — sunset dunes, 3 glowing tents + string lights, 2 people cheering | `/_blob/59c04b2f410019a0304a3f3fc53b056d` | 4:5 portrait |
| 2028 cover, wide (desktop/TV) | `/_blob/95b8ea615d49b6f90b4566b192ece752` | 16:9 |
| 2027 cover — blue-hour mesas, crescent moon, campfire circle | `/_blob/a37a82ecc61c35f73607ea54b4c318c3` | 4:5 |
| 2027 cover, wide | `/_blob/89136431d197b12363def52ce9a6f863` | 16:9 |
| photo: pastel sunrise over mountain ranges | `/_blob/3f3bb37489a9f59bcd7920018f019d35` | 4:3 |
| photo: Milky Way over Joshua trees (night) | `/_blob/db9f96ad1ea2131f07625d979e081b7b` | 3:4 |
| photo: tents at dusk under string lights | `/_blob/e4546f0e0114ee068c23a028bd914bce` | 4:3 |
| photo: dust storm rolling over the flats | `/_blob/e67049fde892be01521b1427233d6363` | 4:3 |
| photo: noon on the dry lake bed, a truck | `/_blob/d93ae89a92f63200c0ccb2644180b419` | 4:3 |
| photo: big moonrise behind a ridge with a cactus | `/_blob/693a19806ace032226373d4dc45d3073` | 3:4 |
| photo: slot canyon walls | `/_blob/62c33db4a1ac6056dd43a28dbd5c984b` | 3:4 |
| photo: saguaro cactus silhouettes at sunset | `/_blob/c3d9a7da29c95dfec36a94831055f9bc` | 4:3 |
| photo: the drive out — empty two-lane desert road | `/_blob/708d5cced0d5974c38b4958ab5c39e20` | 4:3 |
| photo: 7 friends silhouetted on a ridge at sunset (cheering) | `/_blob/321d2a1356bcb2837b6954104a30842a` | 4:3 |
| photo: truck kicking up dust on a dirt road | `/_blob/d54f8a2bdbd0cbfb38b6aa394f4b5f5e` | 4:3 |
| photo: star trails over a glowing tent | `/_blob/795ae9fff41eb3760675aae3a2816ee0` | 3:4 |
| photo: sand ripples close-up | `/_blob/e96faebf19a69fe19c3bc098caa43c5b` | 4:3 |
| photo: lantern and two mugs on the camp table at night | `/_blob/6e6bb38a6cab22d99e87e7df74ba9dc0` | 3:4 |
| photo: dramatic sunset clouds | `/_blob/78aa6773cfc5dc936a43c14ebd69ed49` | 4:3 |
| photo: campfire circle, people in camp chairs | `/_blob/ffbdb4ca41cb8aeeb04e3210b41d3984` | 4:3 |
| map: route from you (blue dot, bottom-left) to the Exit 42 pin (top-right), light map style | `/_blob/e539d865aa136e019219b35f0ba05dde` | 6:5 (1080×900) |
| receipt photo: "Mesa Warehouse #212", 01/15/2028, total $186.40 | `/_blob/4b669846c253e9522f7766d974a6c122` | 3:4 |
| GIF (animated): campfire flicker | `/_blob/e69656e0202335ebdfb29ad2716b33a7` | 1:1 |
| GIF (animated): "LET'S GOOO" bouncing letters on orange | `/_blob/c0b4b86d6c0c1b09a16029ae885c7f95` | 9:5 |
| GIF (animated): tumbleweed rolling | `/_blob/51392f13205a639e3b03b4210bede251` | 9:5 |

Video items in Media/Chat reuse a photo as the poster with a play badge and a duration label ("0:42").

## 5. People (nickname shown first everywhere; real name appears on tap / in profile)

| nickname | real name | initials | avatar color | notes |
|---|---|---|---|---|
| Dusty | Dustin Hale | DH | `#9A3412` | YOU. Admin, 2028 organizer, Trophy fund collector |
| Big Mike | Michael Alvarez | MA | `#1E40AF` | 2028 organizer, collects Firewood + bought the Camp kitchen run |
| Sandy | Alexandra Sandoval | AS | `#9D174D` | 2027 Quote of the Trip |
| Tumbleweed | Tom Becker | TB | `#854D0E` | collects Shade canopy; 2027 Best Camp Addition (solar shower) |
| Cactus Pete | Peter Nguyen | PN | `#166534` | 2027 Worst Tent Setup (loser award) |
| Sparky | Jordan Ellis | JE | `#6B21A8` | 2027 Best Explosion (the Jiffy Pop volcano) |
| The Professor | Priya Raman | PR | `#155E75` | Admin; 2027 First to Bed (loser award); collects Porta-potty |
| Mojave Mo | Maurice Okafor | MO | `#3F3F46` | 2027 Photo of the Trip (Milky Way) |
| Rattler | Ryan Kowalski | RK | `#7C2D12` | 2027 Funniest (co-winner, tie) |
| Sunny | Hannah Brooks | HB | `#A16207` | 2027 Funniest (co-winner, tie) |
| Scout | Lena Fischer | LF | `#0F766E` | 2027 Most Likely to Get Lost |
| Smokey | Marcus Reed | MR | `#44403C` | reigning **Drunk King 2027** (crown flair until the 2028 ceremony) |
| Chef | Kenji Sato | KS | `#15803D` | 2027 Camp Chef |
| Coyote | Carlos Mendez | CM | `#B45309` | hasn't answered the 2028 RSVP |
| Biscuit | Beth Larson | BL | `#BE185D` | not going 2028 |
| Doc | Daniel Cho | DC | `#1D4ED8` | not going 2028 |
| Jess | Jessica Park | JP | `#6D28D9` | **guest** (Sunny's partner), going 2028 only; can see chat Jan 9 – Feb 6 |

2028 RSVP: **14 going** (Dusty, Big Mike, Sandy, Tumbleweed, Cactus Pete, Sparky, The Professor, Mojave Mo, Rattler, Sunny, Scout, Smokey, Chef + guest Jess), **2 not going** (Biscuit, Doc), **1 no answer** (Coyote). 2027: 13 went.

## 6. Domain data

### Money (2028 pools, as of Before = Jan 17; USD; per-person totals, no cross-person netting; the app never moves money)
1. **Firewood** — *Pledge any amount* · goal $240 · collector Big Mike · pay by Thu, Jan 20 · Big Mike buys Fri, Jan 21. Pledged $230 by 11 people; paid $160 (confirmed $130 + $30 marked paid, waiting for "Got it"); bought $0. Itemized: 12 bundles mesquite × $15 = $180 · 2 bags kindling × $10 = $20 · delivery $40 = $240. Store link "Mesa Firewood Co. — 1/4 cord mesquite". Your pledge: $25 (not paid yet). Comments: Rattler "Mesquite > oak. Fight me." · Big Mike "Ordering Friday morning — last call for pledges." · Sandy "Bumped mine to $30 🔥".
2. **Camp kitchen run** — *Already bought* by Big Mike on Jan 15 at Mesa Warehouse · $186.40 · receipt photo attached · even split among the 14 attendees: $13.31 each (6 people pay $13.32 so it adds up exactly) · everyone pays Big Mike back · 7 of 13 paid back so far.
3. **Porta-potty rental** — *Even split* among attendees · $350 → $25.00 each · collector The Professor · pay by Mon, Jan 24 · 9 of 14 paid · you paid ✓ (confirmed).
4. **Shade canopy** — *Opt-in split* (only people who tap "I'm in") · $180 · 9 people in → $20.00 each · collector Tumbleweed · you're in, not paid.
5. **Trophy fund** — *Pledge any amount* · goal $120 · collector **you** · pledged $95 · Smokey ($15) and Jess ($10) tapped "I paid" → you need to tap "Got it".
- Your to-do (Before): **You owe Big Mike $38.31** (Firewood $25.00 + Camp kitchen run $13.31) · **You owe Tumbleweed $20.00** (Shade canopy) · **2 payments to confirm** (Smokey $15, Jess $10 → Trophy fund). Total you owe $58.31.
- Payment handles: Big Mike — Venmo @bigmike-alvarez, Zelle (phone shown masked: (555) •••-0142), Cash App $BigMikeA. Pay buttons: Venmo / Cash App / PayPal open with the amount prefilled; Zelle / Apple Cash show the handle with a Copy button. Then "I paid" → collector taps "Got it". Pledges can be changed or withdrawn until the purchase, paid in installments, or paid for someone else.
- Change history (visible to everyone): "Sandy changed her Firewood pledge $20 → $30 · Jan 16, 4:02 PM" · "Big Mike confirmed Rattler's $20 (Firewood) · Jan 15" · "Big Mike added Camp kitchen run (already bought, $186.40, receipt) · Jan 15, 7:10 PM" · "Cactus Pete withdrew his $15 Firewood pledge · Jan 14" · "Big Mike changed the Firewood goal $200 → $240 — 'Added delivery' · Jan 12".

### Media (2028 trip, viewed During = Fri Jan 28)
Timeline by day, sorted by capture time, in trip order: Day 1 · Thu, Jan 27 (9 items) first, then Day 2 · Fri, Jan 28 (7 so far). Examples: "The drive out" (road, Big Mike, 9:12 AM Thu), "Tent city is up" (tents dusk, Tumbleweed), "Golden hour from the ridge" (group, Sandy), "First fire of the year" (campfire, Chef), "Mo's Milky Way, attempt #1" (milky way, Mojave Mo), "Star trails, 2 hrs" (star trails, Mojave Mo), "Dust wall incoming" (dust storm, Rattler, Fri 11:40 AM, VIDEO 0:42), "Dry lake run" (playa, Sparky, VIDEO 1:15), "Sand ripples" (ripples, Scout), "Moonrise" … use the photos above. Hashtags: #firstnight #stars #tentcity #dust #drylake. People tagged on photos (no face detection). Location data is removed on upload, so no photo map. Favorites feed an automatic **Best of** album. Upload queue: "3 waiting to upload — keeps going while the app is open". Downloads: originals or a zip of a selection / whole trip. Take-downs: the uploader or an admin hides/deletes; anyone else sends a private take-down request.

### Chat (one group chat; no DMs, channels or calls)
Pins (newest 3 show in the banner; anyone can pin): "Meet at the Exit 42 gas station, 10 AM Thu" (Big Mike) · "Bring 2 gallons of water per person per day" (The Professor) · "Firewood pool closes Thu, Jan 20" (auto post pinned by Big Mike) · older: "Quiet hours? Never heard of them." (Rattler).
Sample conversation (During, Fri Jan 28): Rattler posts the "Dust wall incoming" video; Sunny: "Everyone zip your tents NOW"; Sparky GIF (tumbleweed); Smokey voice note 0:18 with transcript "Who moved the ice chest… I'm not mad, I just want my beer"; Chef: "Tacos at 6 if the wind lets me 🌮"; a poll by Big Mike "Ceremony start time Sat?" options 10:30 PM (8 votes) / 11 PM (3) / After the fire dies (2); Mojave Mo shares live location "Mo is sharing live location · 12 mi out · updated 2 min ago"; automatic posts: "Voting for the Desert Olympics closes Sat at 10 PM — 6 of 14 have voted" (spoiler-free), "Big Mike confirmed your $38.31 payment"; a late message chip "1 earlier message arrived" where an offline message slotted in "back where it was written"; reactions (😂 4, 🔥 2), replies (quoted), a thread ("3 replies"), read receipts ("Seen by 9"), typing indicator ("Sandy is typing…"), link preview, @mentions and @everyone. Guest banner: "Jess (guest) can see the chat Jan 9 – Feb 6". GIFs: GIPHY search (with "Powered by GIPHY" attribution) + a **House** GIF library stored on the NAS; rating up to R. Voice notes up to 5:00, hold to record, slide up to lock, listen before sending, private transcript made on the server. Mute: 1 hour / 8 hours / until tomorrow / forever; mentions-only mode; @everyone breaks through mutes.

### Prizes — Desert Olympics (sample categories; the owner will supply the real list)
Pick one per category; most votes wins; ties = co-winners; no voting for yourself (or a team you're on); skipping allowed; guests can vote and win; votes can be changed until close; ballots secret while open and revealed with results at the ceremony; offline ballots count if cast before close and received before the ceremony starts; honor system. Nominees can be members, teams of members, write-ins (pets, objects, "the wind"), trip photos/videos, or chat messages. Anyone can attach evidence (a written reason, photo/video, an item already in Media, a chat message). Categories carry over yearly; members suggest/add; organizers finalize; the list locks when voting opens.
2028 categories (emoji + one line; "Loser award" tag on the last two):
1. 🏕️ Best Camp Addition — "The upgrade we didn't know we needed."
2. 👑 Drunk King — "Long may they reign." (reigning: Smokey)
3. 😂 Funniest — "Made the whole camp cry-laugh."
4. 💥 Best Explosion — "Biggest boom. Legally."
5. 🍳 Camp Chef — "Fed the gang best."
6. 💬 Quote of the Trip — nominees are chat messages
7. 📸 Photo of the Trip — nominees are photos/videos from Media
8. 🧭 Most Likely to Get Lost — "Points for creativity."
9. 🙈 Worst Tent Setup — Loser award
10. 🥱 First to Bed — Loser award
Ballot state (During, Fri 2:15 PM): you voted in 6 of 10; voting closes in 31 h 45 min. Best Camp Addition nominees: Tumbleweed — "the hot tub made of a stock tank" (evidence: 2 photos), Big Mike + Chef (team) — "the taco bar", write-in "The new shade canopy" (object), Sandy — "solar fairy lights". Your pick: Big Mike + Chef.
**2028 results** (revealed at the ceremony Sat, Jan 29 — use these EXACTLY wherever 2028 winners appear: Home-After, Hall of Fame, ceremony screens, Wrapped): Best Camp Addition — Big Mike + Chef, "the taco bar" (7 votes; this is award 1 of 10 in the ceremony; the revealed ballots, already shown on Prizes-Live and to be reused exactly on Ceremony-TV: Big Mike + Chef 7 — Dusty, Sandy, Cactus Pete, The Professor, Rattler, Sunny, Jess · Tumbleweed 3 — Sparky, Smokey, Chef · The new shade canopy 1 — Scout · Sandy 1 — Tumbleweed · Dusty + Sparky 1 — Big Mike · skipped 1 — Mojave Mo; 14 ballots, no self-votes) · Drunk King — Rattler (Smokey loses the crown) · Funniest — Sunny · Best Explosion — Sparky (again) · Camp Chef — Chef · Quote of the Trip — Smokey: "I'm not mad, I just want my beer" · Photo of the Trip — Mojave Mo, "Star trails, 2 hrs" · Most Likely to Get Lost — Jess (a guest — guests can win) · Worst Tent Setup — Tumbleweed (the wind took it) · First to Bed — The Professor (back to back).
2027 Hall of Fame: Best Camp Addition — Tumbleweed (solar shower) · Drunk King — Smokey · Funniest — Rattler & Sunny (tie, co-winners) · Best Explosion — Sparky (the Jiffy Pop volcano) · Camp Chef — Chef · Quote of the Trip — Sandy: "It's not lost, it's camping." · Photo of the Trip — Mojave Mo (Milky Way) · Most Likely to Get Lost — Scout · Worst Tent Setup — Cactus Pete · First to Bed — The Professor. (10 awards; 11 winners counting the tie.)

## 7. Screens to build (file → spec). Your assignment names the files that are yours.

Group HOME (`Main.dc.html` already exists — copy its patterns)
- `Home-During.dc.html` 390×tall — Home in DURING mode (Fri 2:15 PM): hero is shorter (~300) with "Day 2 of 4"; **today's conditions first**: big now-card (63°, wind 18 gust 34, dust AQI 88 moderate, UV 3, sunset 5:18 PM in 3 h 3 min, tonight low 41°, moon 4% sets 6:38 PM → "Dark sky after 6:40 PM"). **NWS Wind Advisory banner** (danger/warning style, icon + words, "Pushed to attendees at 9:52 AM") at the very top of content. Quick actions: Vote ("4 categories left · closes Sat 10 PM" → Prizes.dc.html), Upload ("3 waiting to upload" → Media-Upload.dc.html), Chat (→ Chat.dc.html). Rest of today/tonight + tomorrow mini forecast. Getting there card shrinks to a one-line row (people still arriving: "Mojave Mo is 12 mi out" live location → Chat). Tab bar with During badges.
- `Home-After.dc.html` — AFTER mode (Tue, Feb 1): hero = 2028 cover with "That's a wrap" and dates; **Desert Wrapped** card ("Your recap is ready" → `Wrapped-1.dc.html`); winners strip (after the ceremony) → `Hall-of-Fame.dc.html` (2028 winners: invent plausible results consistent with the nominees; e.g. Best Camp Addition — Big Mike + Chef, the taco bar; Drunk King — Rattler (Smokey loses the crown)); photo highlights from Best of → `Media-BestOf.dc.html`; money settle-up ("You're all square" or a remaining debt with reminder); "Next trip: not announced yet" (organizer note: creating the next trip switches Home to the countdown); past trips list (2028 now becomes a past trip only once the next trip exists — explain with a small footnote).
- `Weather.dc.html` — detail screen with nav bar (back → Main): segmented control **Forecast | Typical for these dates** (interactive, state); per-day cards Thu–Sun: hi/lo, sky, wind + gusts, rain chance + amount, dust/AQI, UV & heat; **Sun & moon** card (sunrise, sunset, civil twilight, moon phase % and moonset, "dark skies" note); **Typical** view shows the 10-year averages for the same dates and a small per-year table of what actually happened at camp in 2027 (so the same dates); **NWS alerts** section ("No alerts right now · we'll push one if the NWS issues anything for camp"); attribution footnote. Tab bar Home active.
- `Directions.dc.html` — "Getting there": nav bar (back → Main); big in-app **route preview** (map image, ~360 tall) with "online only, nothing stored" note; summary card "287 mi · about 4 h 40 min · from your location" and straight-line 214 mi (works without signal); destination card "Exit 42 · Old Mine Rd — closest paved-road off-ramp", coordinates with Copy button; **hand-off buttons** Google Maps / Apple Maps / Waze (full-width list rows with external-link icon); callouts: "Directions stop at the off-ramp — from there you're on your own (ask in chat)", "No signal at camp: open directions before you lose coverage". Map attribution line "© OpenStreetMap contributors · OpenFreeMap". Tab bar Home active.
- `Past-Trip.dc.html` — 2027 "Mirage": hero with 2027 cover (accent here = 2027 photo accent `#2C32F2`, so pass that as the default value of the accent prop in THIS file's data-props default and fallback), dates Thu Jan 28 – Sun Jan 31, 2027, description ("The first year in the app. The wind won, the Jiffy Pop volcano didn't."), who went (13), **weather that actually happened** (archive: highs 59–66°, lows 33–38°, one windy day, 0.01 in rain), **winners** (10 awards → Hall-of-Fame), media highlights grid (→ Media), money totals ("$1,284 across 6 pools · all settled"), Desert Wrapped link. Nav bar back → Main.

Group MONEY
- `Money.dc.html` — Money tab, opens on **My to-do** (segmented **My to-do | All pools**; All pools links to `Money-Pools.dc.html`). Large title "Money". Summary: "You owe $58.31" (2 people), "Owed to you: $25.00 to confirm". Per-person cards: Big Mike $38.31 (Firewood $25.00 + Camp kitchen run $13.31) with **Pay** (→ Pay-Sheet) and Tumbleweed $20.00; **To confirm**: Smokey $15 and Jess $10 said they paid (Trophy fund) with "Got it" buttons (interactive: tapping turns into a confirmed check state); **Your pledges** (Firewood $25 — change or withdraw until Big Mike buys on Jan 21); **Deadlines** (Firewood due Thu, Jan 20 — in 3 days); debts from past trips: "Nothing left from 2027". Link to `Money-History.dc.html` ("Change history · visible to everyone"). New pool button (+) in the nav → `New-Pool.dc.html`. Tab bar Money active (badge 4).
- `Money-Pools.dc.html` — All pools for 2028: one card per pool (name, type label: "Pledge any amount" / "Already bought" / "Even split" / "Opt-in split", collector avatar, deadline chip, **the 3-state progress bar** with legend, your status line). Firewood → `Pool-Firewood.dc.html`; Camp kitchen run → `Expense-Kitchen.dc.html`. Shows the totals for the trip ("$1,076 across 5 pools · $612 paid"). Segmented control with All pools selected (My to-do → Money.dc.html).
- `Pool-Firewood.dc.html` — pool detail (pledge pool): nav bar (back → Money-Pools) with "…" menu; header: name, type, collector "Big Mike collects", goal $240, the 3-state progress bar + legend; **pay-by deadline** Thu Jan 20; "Big Mike buys Fri, Jan 21"; **itemized list** with subtotal = $240; **store link** row (external-link icon); notes & photos (1 photo of last year's woodpile → use the campfire photo); **your pledge** card $25 with actions **Change amount**, **Withdraw**, **Pay $25** (→ Pay-Sheet), and links "Pay in parts" / "Pay for someone else"; **pledges list** (11 people: amount + state pill — Pledged / Paid · waiting for Big Mike / Confirmed ✓); **comment thread** (3 comments from the data + compose field); **History** mini-list (last 3 changes) with "See all" → Money-History. Organizer/collector actions noted ("Mark as bought", "Edit pool") as Big Mike would see them — show them in a muted "Collector tools" card that says "Only Big Mike, organizers and admins see this".
- `Pay-Sheet.dc.html` — bottom sheet (390×844) over Money: "Pay Big Mike" · amount $38.31 with breakdown (Firewood $25.00 + Camp kitchen run $13.31) and an **edit amount / pay in parts** control (stepper or field); payment app list: **Venmo** "opens with $38.31 filled in", **Cash App** "opens with $38.31 filled in", **PayPal**, **Zelle** "(555) •••-0142" + Copy, **Apple Cash** "Text Big Mike" + Copy; footnote "The app never moves money — it opens your payment app"; primary button **"I paid $38.31"** (interactive → success state: "Marked as paid. Big Mike will tap Got it.") ; link "Paying for someone else?". Cancel → Money.dc.html.
- `Expense-Kitchen.dc.html` — already-bought expense: receipt photo (tap to zoom), bought by Big Mike Jan 15 at Mesa Warehouse, $186.40, **even split** among 14 = $13.31 each (rounding note: 6 people pay $13.32 so it adds up), "Everyone pays Big Mike back", progress 7 of 13 paid back, list of people with state pills, your row "You owe $13.31 · Pay" (→ Pay-Sheet), comments (1–2), history mini-list. Mention the alternative opt-in split exists when creating (not here). Nav back → Money-Pools.
- `New-Pool.dc.html` — create a pool (organizer/member): step 1 **What kind?** four big choice cards (Pledge any amount · Even split among attendees · Opt-in split (only people who tap "I'm in") · Already bought (attach the receipt, everyone pays you back)) with one selected (interactive); then fields: name, goal/amount, collector (you by default, "change"), pay-by deadline, itemized list (add item), notes & photos, store/product link; post to chat toggle ("Post in chat when created", on); primary "Create pool". Nav: Cancel → Money.
- `Money-History.dc.html` — change history for the trip (everyone sees it): grouped by day, each entry with avatar, sentence, timestamp, pool chip; filter chips (All · Pledges · Payments · Edits); footnote "Records stay editable; every change is logged here."

Group MEDIA
- `Media.dc.html` — Media tab (During, Fri): large title "Media" + trip switcher chip "2028 · Golden Hour ▾"; **upload button** (+); upload status pill "3 waiting to upload · keeps going while the app is open" (→ Media-Upload); **Best of** album entry (→ Media-BestOf); filter chips (Everyone ▾, People, #hashtags); **timeline by day**: "Day 1 · Thu, Jan 27" then "Day 2 · Fri, Jan 28 · today", 3-column square grid (gap 2px), video tiles with play badge + duration, favorite heart on some; tapping a photo → Media-Viewer. Tab bar Media active (badge 12).
- `Media-Viewer.dc.html` — full-screen viewer (390×844, dark #000 background): top bar (Close → Media, "…" menu), the photo (contain), bottom panel: uploader avatar + "Sandy · Thu, Jan 27, 5:41 PM", caption "Golden hour from the ridge", tagged people chips, hashtags, reactions row (❤️ 6, 🔥 3 + add), "4 comments" (→ shows 1–2 inline), action row: Favorite (star, adds to Best of), Download original, Share to chat, **Use as prize evidence**; the "…" menu items listed visibly as a small open menu or described: Edit caption (uploader), Hide/Delete (uploader/admin), **Request take-down** (private, others). Note "Location removed on upload".
- `Media-Upload.dc.html` — upload queue: header "Uploading to 2028 · Golden Hour"; batch caption field ("Add a caption to all"), tag people, hashtags; queue list with thumbnails + progress bars + states (Uploaded ✓ · Uploading 64% · Waiting · Paused — no signal · Video waits for photos first), "Photos go first, then videos", "Full quality. Resumes where it left off.", iPhone note "Keep the app open — iPhone web apps can't upload in the background", "Skipped 1 duplicate (already uploaded by Sandy)". Nav back → Media.
- `Media-BestOf.dc.html` — Best of album (favorites, auto) + filter sheet state: header "Best of 2028" (auto: "photos with the most favorites"), grid; a visible **filter panel** (uploader list with avatars, people, hashtags chips) and **select mode** with "3 selected" and actions: Download originals · Download as zip · Add to prize evidence; "Download the whole trip (2.4 GB zip)". Nav back → Media.

Group CHAT
- `Chat.dc.html` — Chat tab (During, Fri 2:15 PM): nav bar "The Gang" with member count + search + mute bell (→ Chat-Mute); **pins banner** showing the 3 newest pins (→ Chat-Pins); **guest banner**; the sample conversation above with ALL these visible: day divider, photo/video message, GIF (→ Chat-GIF), voice note with waveform + duration + transcript toggle (→ Chat-Voice), quoted reply, reactions, thread link "3 replies" (→ Chat-Thread), poll with live results, live location card, link preview, @mention highlight, automatic posts (system style, spoiler-free), "1 earlier message arrived" chip, read receipts, typing indicator, your own messages right-aligned in accent; long-press hint on one message (→ Chat-Actions). Composer at the bottom: + (attach: photo/video, poll, live location), text field "Message", GIF button, mic button. Leave the bottom area clear (no fake keyboard). Tab bar Chat active (badge 23 before reading → show 0 now since you're in chat, so no badge on Chat).
- `Chat-GIF.dc.html` — GIF picker sheet: tabs **GIPHY | House**; search field ("tumbleweed"); masonry/grid of GIFs (use the 3 GIFs + photos as stand-ins); "Powered by GIPHY" attribution; rating note "Rated up to R"; in House tab state (interactive toggle) show "House GIFs live on our server — they never disappear" + "Add to House" button; a "Search limit reached — showing House GIFs" fallback callout (small) so the owner sees the degraded state.
- `Chat-Voice.dc.html` — voice note: recording state (locked) with big timer "0:42 / 5:00", live waveform bars, "Slide up to lock" hint already locked, Stop; then the **review state** (interactive toggle Record ↔ Review): play/pause, scrub waveform, duration, Delete, Send; caption "Transcript will be made privately on our server after sending". Show a sent voice note bubble with transcript expanded as an example.
- `Chat-Thread.dc.html` — thread view: original message at top (Chef "Tacos at 6 if the wind lets me 🌮"), "3 replies", replies, composer "Reply in thread", toggle "Also send to chat". Nav back → Chat.
- `Chat-Actions.dc.html` — long-press menu over a dimmed chat: the pressed message lifted, emoji reaction row (6 + "+"), action list: Reply, Reply in thread, Pin, Bookmark, Copy text, Edit (yours only — note "Edit or unsend anytime; leaves 'edited' / 'message deleted'"), Unsend, "Add to Media" (for photos), "Nominate for Quote of the Trip" (sends to Prizes). Admin-only "Remove (admin)".
- `Chat-Pins.dc.html` — all pinned messages list (newest first; anyone can pin; the 3 newest show in the banner; saved offline ✓); each with who pinned + when + Unpin; plus **Bookmarks** (your private saved messages) as a second segment.
- `Chat-Mute.dc.html` — sheet: Mute chat for 1 hour / 8 hours / Until tomorrow / Until I turn it back on; **Mentions only** toggle; note "@everyone still breaks through"; notification preview setting link → Settings; "Notifications are on for this device" state; interactive selection.

Group PRIZES (use Nunito 800–900 for big playful headings; keep Inter for body)
- `Prizes.dc.html` — Desert Olympics ballot overview (During): hero band "Desert Olympics 2028" + countdown "Voting closes Sat 10:00 PM · 31 h 45 m left" + progress "You've voted in 6 of 10"; category list (emoji, name, one-liner, **Loser award** tag on 2, your pick or "Not voted" / "Skipped"), each → `Prizes-Vote.dc.html` (only the first is a real link target; others can link there too); notes: "Votes are secret until the ceremony", "You can change votes until close". Links: Hall of Fame (→ Hall-of-Fame), "How voting works" (bottom sheet text inline), organizer tools card (Dusty is organizer: "Move close time", "Start the ceremony" → Prizes-Live / Ceremony-TV). Tab bar Prizes active (badge dot).
- `Prizes-Vote.dc.html` — one category (🏕️ Best Camp Addition): description, nominee cards of the 4 types (member, team, write-in object, plus show one photo nominee example in another category? keep to this category's 4 nominees), each with evidence thumbnails / reason and "Add evidence"; **select one** (interactive radio; selected = accent ring + check); you can't vote for yourself (a nominee including Dusty would show disabled — include "Dusty + Sparky — the hammock tower" as a disabled team nominee with "You're on this team"); "Skip this category" link; "Add a nominee" (→ Prizes-Nominate); primary "Save vote" + "You can change it until Sat 10 PM". Nav back → Prizes.
- `Prizes-Nominate.dc.html` — add a nominee sheet: type picker (Person · Team · Write-in · Photo or video · Chat message) interactive; for Team: multi-select avatars; for Write-in: text ("the wind", "Big Mike's dog Waffles"); evidence: written reason + attach photo/video or pick from Media or pick a chat message; "Add nominee".
- `Prizes-Categories.dc.html` — BEFORE voting (Jan 17): the 2028 category list carried over from 2027, member suggestions with +1 counts ("Best Costume — suggested by Sunny · 5 +1s"), "Suggest a category" button, organizer actions (Finalize list, reorder, mark Loser award), lock notice "The list locks when voting opens Thu, Jan 27".
- `Prizes-Live.dc.html` — the ceremony on a phone with signal (390×844, dark): "Live from camp" pill, current category (🏕️ Best Camp Addition), state "Drumroll…" → winner reveal card "Big Mike + Chef — the taco bar" with vote count 7 and the **ballots revealed** list (who voted for whom); progress "Award 1 of 10"; host controls hint (only the host sees "Next award"). Interactive: tap to go Drumroll → Winner → Ballots (state).
- `Hall-of-Fame.dc.html` — Hall of Fame: year switcher (2028 · 2027), 2027 winners list (from data, with the Funniest tie shown as co-winners) and 2028 placeholder "Revealed at the ceremony" (Before) — choose AFTER state instead? → show 2027 complete and 2028 complete (post-ceremony) with tabs; **all-time leaderboard** (trophies per person, crowns); trophies link to profiles (→ Profile.dc.html for Smokey).

Group START (onboarding; no tab bar; each step links to the next)
- `Invite.dc.html` — what an invite link shows in the phone's browser: 2028 cover photo, "Dusty invited you to The Gang Does the Desert", trip teaser, "Single-use invite · expires Jan 24", primary "Get started" (→ Create-Account). For a guest invite variant line: "You're invited as a guest for 2028 · Golden Hour".
- `Create-Account.dc.html` — your name (first + last), **Create a passkey** (Face ID / fingerprint, primary) and "Use a password instead" as backup (show the password field collapsed/expanded), terms-free, "We'll never share anything outside the group". Next → Install-Guide.
- `Install-Guide.dc.html` — **Add to Home Screen** guide with an iPhone/Android segmented control (interactive): iPhone steps: 1 tap Share (share icon) 2 "Add to Home Screen" (square-plus icon) 3 open Desert Gang from your Home Screen; explain why ("Notifications only work from the Home Screen app on iPhone"); Android: "Tap Install app" in Chrome menu. Buttons: "I've installed it" (→ Setup-Profile) and "Not now" (nudge, not force: "We'll remind you with a banner").
- `Setup-Profile.dc.html` — in the installed app: sign in done; **photo** (add photo circle with camera) + **nickname** field ("Dusty"; "Anyone in the group can change it later — it's tradition"), payment handles optional (Venmo, Cash App, PayPal, Zelle, Apple Cash) collapsed row. Continue → Setup-Notifications.
- `Setup-Notifications.dc.html` — turn on notifications: what you'll get (chat, money, prizes, media digest, trip alerts), lock-screen preview choice (Name and text · Name only · Generic), **Turn on notifications** primary (must be a tap on iPhone), **Send a test** button with success state (interactive), "Not now". Continue → Tour.
- `Tour.dc.html` — quick tab tour: Home screen behind a scrim with a coach-mark bubble pointing at a tab, steps 1–5 (interactive Next cycles through Home/Money/Media/Chat/Prizes explanations), "Skip tour", finish → Main.dc.html.

Group YOU (profile, settings, admin, search)
- `Profile.dc.html` — Smokey's profile (viewed by you): big avatar, **nickname first** "Smokey" with **reigning flair** (crown + "Drunk King 2027 · until the 2028 ceremony"), real name revealed on tap ("Marcus Reed" — show a "Tap to show real name" interactive toggle), **years-attended badges** (2027, 2028), **trophy case** (Drunk King 2027), **stats** (uploads 48, messages 1,203, votes cast 9), payment handles (Venmo @smokeyreed …), **nickname history** ("Smokey — set by Rattler, Jan 2027" · "Marcus — at setup"), "Change nickname" (→ Nickname). Nav back → Hall-of-Fame.
- `Nickname.dc.html` — change Smokey's nickname sheet: field (prefilled "Smokey" → typed "Smokey the Bear"), preview of the chat announcement ("Dusty changed Smokey's nickname to Smokey the Bear"), "Anyone can change anyone's nickname. Everyone sees it in chat and the history is kept.", Save.
- `Settings.dc.html` — "You & settings" (your own: Dusty): profile card (photo, nickname, real name, edit), payment handles; **Notifications** section with per-type toggles (Every chat message, @mentions (always on), Money: new pools & reminders, Prizes: voting & results, New photos & videos (daily digest), Trip alerts: details changed / get-ready reminders / RSVP nudges / new trip announced, plus **Weather warnings (NWS)** as its own switch, on by default — everyone can mute anything) — interactive switches; **Lock-screen previews** (Name and text ✓ · Name only · Generic); "Send a test notification"; device section ("Signed in on this iPhone · stays signed in about a year"); **Admin** section (you're an admin): Members & invites (→ Admin-Members), Trip setup (→ Trip-Setup), Trash (30 days), Sign out. It's reached from the avatar on Home: nav bar with back → Main, and the tab bar with Home active.
- `Admin-Members.dc.html` — admins only: **Invite someone** card with a QR code (draw a simple square QR-like grid with divs, labelled "Invite QR") + link + "Single-use · expires in 7 days" + role picker (Member · Guest for 2028); members list with roles (Admin, Organizer 2028, Member, Guest) and state ("hasn't answered RSVP"); a removed-member note ("Their posts and photos stay; their access ends"); security: "New-device sign-in alerts on", "Blocked 3 addresses after repeated failed sign-ins this week"; account recovery: "Issue a one-time recovery code".
- `Trip-Setup.dc.html` — organizers: edit 2028 trip: name/theme, dates, off-ramp location (map pin + coordinates), description, **cover photo** (pick from Media or upload; shows the accent taken from it with a "readable ✓" check and the swatch), organizers (1–3: Dusty, Big Mike), **Desert Olympics voting**: opens on the start date; closes Sat Jan 29 10:00 PM (editable), **guest chat window** (from RSVP until 1 week after the trip: Feb 6, adjustable), RSVP list link; "Changes are logged and attendees get a 'details changed' alert".
- `Search.dc.html` — app-wide search: field "tumbleweed", result groups **Chat** (2 messages with highlights), **Media** (captions/tags: 2 thumbs), **Money** (pool "Shade canopy" — Tumbleweed collects), **Prizes evidence** (1), **People** (Tumbleweed); filter chips; recent searches. Nav back → Main.

Group BIG (desktop/TV + Wrapped)
- `Desktop-Home.dc.html` — the responsive desktop/tablet layout of Home (Before). This one is a PAGE, not a fixed device frame: its canvas entry has `"expand": "fill"` at w=1440. Root: NO px width — `style="width: 100%; min-height: 1100px; display: flex; flex-wrap: wrap; ..."`; `$preview` = 1440 × (height at 1440 wide). Left **sidebar** (`flex: 1 1 240px; max-width: 260px`, NOT sticky, NOT 100vh) with the five sections + badges + your avatar + search; main content `flex: 999 1 560px; min-width: 0`: wide hero using the wide cover (px height, e.g. 420px) with title/dates/countdown; a card grid `grid-template-columns: repeat(auto-fit, minmax(min(360px, 100%), 1fr))` with the Home cards (RSVP, forecast, getting there with a larger map, money to-do, past trips) and a chat preview card ("8 unread"). Big-upload hint ("Drag photos and videos here to upload — great for camera and drone files"). At phone width the sidebar stacks above the content.
- `Ceremony-TV.dc.html` 1920×1080 — presenter mode on a TV: dark, huge Nunito type, category emoji + name "Best Camp Addition", the winner reveal ("Big Mike + Chef — the taco bar", 7 votes), ballot reveal strip (who voted for whom, avatars), progress dots "Award 1 of 10", subtle host hint "Host: press → for next". No browser chrome.
- `Wrapped-1.dc.html` 390×844 — Desert Wrapped story slide 1: progress segments at top (3), full-bleed 2028 cover, "Desert Wrapped 2028 · Golden Hour", "14 of us. 4 days. 1 off-ramp." tap areas (→ Wrapped-2).
- `Wrapped-2.dc.html` — slide 2: big stats ("2,318 messages · 486 photos & videos · 37 GIFs · 1 dust storm"), your personal line ("You sent 212 messages and 31 photos"), top photo of the trip (Best of #1) (→ Wrapped-3).
- `Wrapped-3.dc.html` — slide 3: winners montage (crowns), money ("$1,076 pooled · all settled"), "See you next year" + Share to chat button (→ Home-After).

Group LOOK (style, icon, dark mode)
- `Style.dc.html` 1280×(fit) — **design language board**: (1) the accent-from-photo idea: the 2028 and 2027 covers side by side, each with its extracted accent swatch (`#BF5522`, `#2C32F2`) and "white text 4.6:1 ✓"; (2) color tokens light + dark (swatches with names/hex); (3) type scale specimens (Inter; Nunito for playful moments) with sizes; (4) components: primary/secondary buttons, pill Pay button, chips, segmented control, list rows, avatars + stack, tab bar, money progress bar with legend, badges, banners (warning, danger, success), toggle switch; (5) icon set sample (12 icons) "Lucide, open source". Fixed width 1280; height to fit.
- `Icon.dc.html` 1280×(fit) — **three app icon options**, each drawn with inline SVG at 180×180 (rounded-square mask radius 40) + a small iPhone home-screen row preview (icons at 60 px with label "Desert Gang" under — no status bar) + Android round mask preview: **A "Sun over dunes"** (warm gradient sky, half sun, two dune curves — uses the accent family), **B "Campfire under stars"** (deep indigo, small flame, 3 stars, crescent), **C "DG monogram"** (bold rounded D+G letterforms on sand). Under each: one honest line on its strength and tradeoff. Name text "Desert Gang" (home-screen name) and "The Gang Does the Desert" (app name).
- `Dark-Home.dc.html` — Main.dc.html in dark mode (same content, dark tokens from section 2). Copy Main.dc.html and convert colors faithfully; keep the photo hero.
- `Dark-Chat.dc.html` — the top part of the Chat screen in dark mode (pins banner, 6–8 messages incl. a GIF and a voice note, composer, tab bar).

## 8. Quality bar — check before you finish
1. Every decided requirement for your screens is visible (re-read the requirements sections; when in doubt, show it).
2. Nothing contradicts a decision (no DMs/channels/calls, no photo map, no camp data-saver mode, no in-app quiet hours, no custom per-person amounts, no cross-person netting, no slideshow/auto reel, no face grouping, no RAW files, no fake status bar/keyboard, no emoji icons, no invented features beyond the specs). If you think something is missing from the decisions, don't add it — list it in your report under "questions".
3. Sample data matches sections 3–6 exactly (names, amounts, dates, counts add up).
4. Format: `dclint.py` passes with 0 errors; every link target exists; height totals added up and set in BOTH root style and `$preview`.
5. Accessibility: real `<button type="button">` / `<a href>`; aria-label on icon-only controls; `alt` on images; contrast per section 2; ≥44px targets.
6. Visual consistency with Main.dc.html (same paddings, radii, type sizes, card style, tab bar, link style).
