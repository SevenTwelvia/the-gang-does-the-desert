# Desert Gang mockups — desktop round: Media and Chat (read all of it before writing)

SCRATCH = /tmp/claude-0/-home-user-the-gang-does-the-desert/725ec062-f9c4-5e74-9c99-a91e37eed90e/scratchpad
PROJECT = SCRATCH/canvas/project (the canvas files; write your board here)
DOC = /home/user/the-gang-does-the-desert/docs/requirements.md (requirements & decisions; sections 7 Media, 8 Chat, 10 Look, 12 defaults, 14a decided questions)

## 0. What the owner asked for
The owner approved the phone mockups and decided (Dec 3): "Desktop: Media and Chat layouts — yes, in the next mockup round." On a computer or iPad the five tabs become a left sidebar (see `PROJECT/Desktop-Home.dc.html`, the existing desktop Home). Build the desktop versions of **Media** and **Chat** in the same style.

The owner's standing direction for every screen: **"data dense, but NOT a slog."** Compare-at-a-glance rows/grids, tap-to-expand detail, focused side panels instead of stacked cards, slim chrome, 15 px primary / 12–13 px secondary text, 44 px targets. Desktop has room: use it for a second pane, not for bigger cards.

## 1. Files, sizes, canvas placement (already added to canvas.json — do not edit canvas.json)
| file | title (`<title>`) | size | moment |
|---|---|---|---|
| `Desktop-Media.dc.html` | Desktop · Media | 1440 × 960 (`$preview` 1440×960) | DURING: Fri, Jan 28, ~2:15 PM, day 2 of the 2028 trip |
| `Desktop-Chat.dc.html` | Desktop · Chat | 1440 × 960 (`$preview` 1440×960) | DURING: same moment |

Root element: `<div style="width: 100%; height: 960px; display: flex; overflow: hidden; …">` (like Desktop-Home's root, but a fixed window height: panes scroll inside, `overflow-y: auto; scrollbar-width: none` on scrolling panes). Lay out for 1440 px wide; it must not break at 1280 px.

## 2. Read first (in this order)
1. `SCRATCH/brief/BRIEF.md` sections **1** (the .dc.html format — rules that fail silently if broken), **2** (design language), **3** (scenario & timeline), **4** (image assets — use only these `/_blob/…` URLs), **5** (people: nickname first, initials, avatar colours), **6** (domain data), and section 0 rules 11–12 (no pronouns in app-written text; wrap "text {{ hole }}" in a `<span>` inside flex containers).
2. `PROJECT/Desktop-Home.dc.html` — copy its sidebar `<nav>` exactly (logo block, Search, the five tabs with badges, Dusty row → Settings), its tokens and its code style. Mark your tab as current (`aria-current="page"`, accent tint like Home's).
3. Your phone references — they hold the decided features AND the sample data you must reuse verbatim (names, times, captions, counts):
   - Media: `Media.dc.html` (timeline; its renderVals has the day1/day2 item arrays: blob, caption, uploader, time, tag, favorite, duration), `Media-Viewer.dc.html` (photo viewer: actions, favorites, comments, take-down), `Media-BestOf.dc.html` (Best of, filters, download), `Media-Upload.dc.html` (upload queue).
   - Chat: `Chat.dc.html` (the conversation — copy its messages, times, reactions, poll, voice note, GIF, live location, late message, system cards), `Chat-Thread.dc.html`, `Chat-Pins.dc.html`, `Chat-Actions.dc.html`, `Chat-GIF.dc.html`, `Chat-Voice.dc.html`, `Chat-Mute.dc.html`.
4. `PROJECT/Style.dc.html` for tokens (light mode only for these boards).
Badge counts at the DURING moment (match the phone Chat/Media boards): Money 1, Media 12, Chat 23, Prizes dot. On your own tab the badge clears (Media badge clears when the tab opens; Chat unread clears as you read).

## 3. Desktop-Media — proposed layout (owner will review)
Three columns: **sidebar (260) | timeline (flex) | detail panel (~400, for the selected item)**.
- **Header row** (in the timeline column): "Media", trip switcher chip "2028 · Golden Hour ▾", a search-in-media field or icon, and an **Upload** button (accent). Under it one compact row of filter chips: upload status chip "3 waiting ›" (links to Media-Upload.dc.html), Everyone ▾ (people filter), #hashtags, ★ Favorites, Photos · Videos. Filters work in Play (at least: Favorites only, and a person filter for Sandy).
- **Best of** as one slim row (album link "Best of 2028 · 24 most favorited" → Media-BestOf.dc.html).
- **Timeline**: day headers ("Day 1 · Thu, Jan 27 · 9 photos", "Day 2 · Fri, Jan 28 · today · 7 so far") and a dense grid (6 columns at 1440; square tiles, 4–6 px gaps), same items/order as Media.dc.html, with the video duration chip, the ★ favorite marker and a small comment count where the phone shows one.
- **Drop zone**: dragging files anywhere over the timeline shows a full-pane overlay "Drop to upload to 2028 · Golden Hour (change trip)". Show its resting hint as one line at the top or bottom: "Drag photos and videos here to upload · full quality · location removed". (Decided: desktop drag-and-drop goes to the current trip, with a picker for past trips.)
- **Selection mode**: a "Select" button; in Play, selecting tiles shows a bar "3 selected · Download originals · Clear". (Downloads: originals are kept; owner decided download options exist — see Media-BestOf.)
- **Detail panel** (default: "Golden hour from the ridge", Sandy, Thu, Jan 27, Day 1 tile 6 of 9 — same as Media-Viewer.dc.html): larger preview with ‹ › to step through items (works in Play, at least 3 items), caption, uploader + time, people tagged / hashtags, ★ Favorite (count) and reactions, comments (2–3 short ones, with a reply box), and actions: Download original, Share to chat, **Nominate for Photo of the Trip** (only on other people's photos — never on Dusty's own), and the moderation row. Dusty is an admin: uploader or admin sees **Hide** / **Delete** (Delete = 30-day trash); others see "Ask to take it down" (goes privately to the uploader and admins). Location is removed on upload: no map, no place names from GPS.
- Guests (Jess) can upload, comment, favorite and download their own trip's media — if Jess appears as an uploader, that's fine.

## 4. Desktop-Chat — proposed layout (owner will review)
Three columns: **sidebar (260) | conversation (flex, messages max ~720 px wide) | side panel (~380)**.
- **Header** (conversation column): "The Gang · 16 members + 1 guest", search (→ Search.dc.html or an inline field), mute/alerts bell (opens the mute options: 1 h, 8 h, until 8 AM tomorrow, for good; mentions-only; "@mentions and @everyone still get through" — can link to Chat-Mute.dc.html), and a button that toggles the side panel.
- **Pinned banner**: ONE line, the 3 newest pins rotate one at a time ("Pinned · 1 of 3 · Meet at the Exit 42 gas station, 10 AM Thu", tap = next pin, "All 4 ›" opens the Pins tab of the side panel). Decided by the owner — do not list all three.
- **Guest banner**: one line, "Jess (guest) can see the chat Jan 9 – Feb 6".
- **Conversation**: the same messages, times and features as Chat.dc.html, grouped by sender, with hover actions on desktop (react, reply in thread, more ⋯) shown on ONE example message. Keep: video "Also in Media", @everyone, GIF via GIPHY, Smokey's crown and voice note with the transcript COLLAPSED (decided default; "Show transcript" toggles it), reactions, Scout's late message "Written offline at 12:58 PM · arrived 2:09 PM", the Prizes system card, Chef's message with "3 replies", the poll, The Professor's link preview ("fetched by our server"), "Big Mike confirmed your $38.31 payment" system card, Mojave Mo's @Dusty mention, live location card (app text uses the full nickname "Mojave Mo"; "Updates while Mojave Mo's app is open"), Dusty's own message with "Seen by 9", the "1 earlier message arrived" chip, and "Sandy is typing…".
- **Composer**: wide input "Message The Gang", + (attach: photo/video with "Also add to Media" switch, poll, live location), emoji/sticker, GIF, voice (mic); hint "Enter to send · Shift+Enter for a new line"; drag files onto the conversation to attach.
- **Side panel** with tabs **Thread · Pins · Members** (Thread selected by default; all three work in Play):
  - Thread: Chef's "Tacos at 6 if the wind lets me 🌮" and its 3 replies (copy from Chat-Thread.dc.html), with a reply box and "Also send to chat" checkbox.
  - Pins: the 3 newest "In the chat banner" + "Older" (copy Chat-Pins.dc.html, incl. "Firewood: pay Big Mike by Thu, Jan 20"), each with Unpin; "Anyone can pin."
  - Members: 16 members + 1 guest as compact rows (avatar, nickname, role chip for admins/organizers, guest chip for Jess); nickname first, real name on hover/tap.
- One group chat only: no DMs, channels or calls anywhere. Admins can remove a message ("removed by admin") — available in the ⋯ menu.

## 5. Interactions that must work in Play (state, no backend)
Media: filter chips, tile selection → detail panel, ‹ › in the panel, Favorite toggle (count changes), Select mode + "Download originals", comment box focus. Chat: side-panel tabs, panel open/close, pin banner cycling, transcript toggle, a reaction toggle, poll vote change, attach menu (+). Keep handlers small; every `{{ hole }}` must resolve in every state.

## 6. Quality bar (check before you finish)
- `python3 SCRATCH/brief/dclint.py PROJECT/<file>` → 0 errors. `node SCRATCH/you-tools/holecheck.js PROJECT/<file>` → 0 problems.
- Text fits at real widths: measure tight one-line labels with `python3 SCRATCH/tools/tw.py SIZE WEIGHT MAXWIDTH "text"` (Inter metrics).
- Every link points to an existing board: Desktop-Home.dc.html, Desktop-Media.dc.html, Desktop-Chat.dc.html, or a phone board (Money.dc.html, Prizes.dc.html, Settings.dc.html, Search.dc.html, Media-Upload.dc.html, Media-BestOf.dc.html, Chat-Mute.dc.html, Prizes-Nominate.dc.html, …). Sidebar: Home → Desktop-Home, Money → Money, Media → Desktop-Media, Chat → Desktop-Chat, Prizes → Prizes.
- No pronouns in app-written text; nickname first; no email/phone anywhere; no signal/offline claims beyond the decided ones (chat messages written without signal send later; uploads resume).
- Accessibility: icon-only controls have aria-labels that contain any visible text; 44 px targets; contrast tokens from Style.
- Data matches the phone boards exactly (names, initials, times, counts, captions).
