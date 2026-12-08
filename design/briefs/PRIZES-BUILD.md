# Build brief: milestone 6, Prizes and the ceremony

What to build, the decisions behind it, the data and the API, so several people (or agents) can build pieces side by side and have them fit. The source of truth for *what* is `docs/requirements.md` (§9 Prizes, plus the Prizes rows of §3, §4, §8, §10, §12, §13 and §14a); this brief settles *how*. Read `docs/HANDOFF.md` ("Gotchas learned") and `docs/ARCHITECTURE.md` first, and `design/briefs/MEDIA-BUILD.md` / `CHAT-BUILD.md` for the pieces Prizes reuses.

The contract is already in the code: **`shared/src/prizes.ts`** (types the server sends, limits, the voting window and phases, who is "part of" a nominee, `tally()` with co-winners, `leaderboard()`), the Prizes schemas at the end of **`shared/src/schemas.ts`**, the prize `SystemPost` kinds in **`shared/src/chat.ts`** and their wording in **`shared/src/systemText.ts`**, `PRIZE_ALERT_TYPES` and the new `AppNotification` types and `PersonProfile` fields in **`shared/src/types.ts`**, `HomeData.prizes` and `TripSetupData.voting` in **`shared/src/trips.ts`**, `ChatState.reigning` and `SearchResults.prizes` in `shared/src/chat.ts`, migration 10 in **`server/src/db/migrations.ts`**, and the live event `prizes-changed` in **`server/src/live/hub.ts`**. Build against them. If one is wrong, fix it and say so in your report (the orchestrator decides); don't quietly work around it.

Mockups (`design/mockups/`; text dumps from `design/tools/render_text.js`, copied to a `.cjs` file first): `Prizes` (the ballot, during), `Prizes-Vote` (one category), `Prizes-Nominate` (add a nominee), `Prizes-Categories` (before voting), `Prizes-Live` (the ceremony on a phone), `Ceremony-TV` (1920×1080 presenter), `Hall-of-Fame`; and the Prizes parts of `Home-During` ("Vote · 3 left · 1 skipped · closes Sat 10 PM"), `Home-After` (the winners strip), `Desktop-Home`, `Past-Trip` (Winners tab), `Profile` (crown flair, "9 votes cast", trophy case), `Chat` / `Desktop-Chat` / `Dark-Chat` (the prize post, Smokey's crown), `Chat-Actions` ("Nominate for Quote of the Trip · Sends it to Prizes"), `Media-Viewer` / `Desktop-Media` ("Nominate for Photo of the Trip", "Use as prize evidence", "Used as prize evidence · remove it there before deleting"), `Media-BestOf` (select mode's "Use as prize evidence"), `Search` ("Prizes 1": "Evidence for Tumbleweed"), `Trip-Setup` ("Desert Olympics voting" with the close time stepper). There's no desktop or dark Prizes mockup: follow the design language (below). Read the `.dc.html` for layout and styling; follow the mockups' wording.

## Rules every piece follows

- **Repo gotchas** (HANDOFF): the web app imports `@dg/shared/client`, never zod; no inline styles or scripts (set styles from code through refs and CSSOM); npm install scripts are off; calendar dates are camp-time `YYYY-MM-DD` strings (`zonedTime`, never `new Date('2027-01-28')`); segmented controls are clicked by their label in tests; every change sends a live event (`prizesChanged(s, tripId)` after it commits); post to chat after the change commits (`postSystemSafely` / `postSystemOnce` with a key); builds and e2e runs take the flock (`flock -x /tmp/dg-build.lock npm run build`, then `E2E_SKIP_BUILD=1 flock -s /tmp/dg-build.lock npx playwright test … --output test-results/<yours>`); workflows share one checkout, so stay in your files and only the orchestrator commits.
- **Copy:** nickname first everywhere; the app's own words never use he/she; plain and short, **playful in Prizes** ("No pressure. Some pressure.", "Plenty of time to start a rivalry.", "Honor system: don't make it weird."). Category emoji are content (allowed); icons are lucide.
- **Look:** clean and minimal like the rest of the app (tokens in `styles/tokens.css`, light and dark). Prizes may use heavier, bigger headings (800–900 weight) for the playful parts; **no outside fonts** (requirements §4), so the mockups' Nunito is the system font at 800–900. The ceremony screens (phone follow-along and TV) are dark whatever the theme. Desktop: Prizes keeps the sidebar; the ballot and one category sit side by side (list left, the category right) at ≥ 1024 px; the Hall of Fame is a centered column. Every screen works at the largest text size (layout checks) and in dark mode.
- **Accessibility:** every control has a name (mockup aria labels: "Prizes, vote waiting", "Add evidence for Tumbleweed", "Dusty + Sparky, the hammock tower. You're on this team, so you can't vote for it."); nominees are a radio group; the ceremony's changes are announced (`aria-live="polite"`).
- **Secrecy:** ballots (who voted for whom) and counts per nominee are **never** sent before that category is revealed at the ceremony (or "Reveal all"). The server alone decides what's revealed; the live event only says "refetch". Tests check the JSON, not just the screen.

## Decisions (defaults, written into requirements §12 for the owner to veto)

**Owner answers (Dec 6):** the TV joins with a short code (no account on the TV); crowns are a per-category switch (Drunk King has it); results stay secret until the ceremony or an organizer's "Reveal all results" (nothing reveals by itself); a chat message used as a nominee or evidence is locked (no edit or unsend) while it's used.

**Phases** (`prizePhase()`; the trip's camp time zone)
- `none`: the trip has no categories. Organizers and admins see "Add a category"; everyone else an empty state ("No categories yet. Organizers set them up.").
- `setup`: before voting opens. Categories are listed; members and people going **suggest** and +1 until the list is **finalized**; organizers and admins add (from a suggestion or new), edit, remove, reorder, mark loser awards, set what nominees a category takes and the crown. Finalizing closes suggestions (reopen allowed until voting opens). **The list locks when voting opens**: no more changes to categories at all.
- `voting`: from **midnight camp time on the trip's first day** until the close time (default **10 PM camp time the night before the trip ends**; a one-day trip: 10 PM that day). Organizers and admins **move the close time** (Trip setup's ±30 min stepper, and "Move close time" in Prizes' organizer tools with a date and time) any time **until the ceremony starts**: after voting opens and at the latest the end of the 7th day after the trip. Moving it into the past closes voting now ("Close voting now"); moving a closed vote's time into the future reopens it.
- `closed`: results are secret. People see their own picks. Organizers and admins: Start ceremony, Present on TV, Reveal all results, Move close time.
- `live`: the ceremony runs (below). `done`: everything is revealed; Prizes shows the winners and the Hall of Fame has the year.
- **Nominees and evidence are added only while voting is open** (from the trip's first day: the list is locked then, so nominees can't lose their category). The category list carries over: **creating a trip copies the latest earlier trip's categories** (name, description, emoji, loser, crown, order; `copied_from`), and an empty list offers "Copy last trip's categories" to organizers.

**Who does what** (`server/src/prizes/access.ts`)
- **See:** everyone who can see the trip (`canSeeTrip`: members every trip; guests their trips).
- **Vote, nominate, add evidence:** people **going** (RSVP going, still active), guests included, while voting is open. Members not going see the ballot read-only ("Only people going vote. You can still cheer.").
- **Suggest / +1:** active members and people going, in `setup` before the list is finalized. Up to 10 open suggestions per person, 60 per trip. Suggestions are removed by their writer, organizers and admins.
- **Organizer tools:** the trip's organizers and admins (`canEditTrip`): the list, finalizing, the close time, the ceremony, the TV code, "Reveal all results".
- **No self-nomination** (requirements §9): you can't nominate yourself, a team you're on, your own photo or video (you uploaded it) or your own chat message. **No voting for, and no evidence on, a nominee you're part of** (`isPartOf`: the person, the team's people, the uploader, the writer; write-ins nobody). Pickers show yourself disabled ("Dusty (you)", "You can't nominate yourself, or a team you're on.") and list only others' photos and messages.
- **Nominee kinds:** every category takes every kind (person, team, write-in, photo or video, chat message; the per-category `CategoryKinds` setting was removed Dec 8, migration 13). A person is anyone going (guests too); a team is 2–10 people going; a write-in is "who or what" (pets, objects, the weather) with an optional "for"; a photo or video is a **ready, not hidden** item of **this trip's** Media; a chat message is one the nominator can see, written **from the trip's first day until voting closes**, not an automatic post, not deleted, with text or a voice note's transcript (its text is kept as it was: the Hall of Fame quote stays intact).
- **The same nominee twice** in one category is refused ("Already nominated: add evidence instead"): the same person, the same team (any order), the same write-in (case-insensitive), item or message.
- **Removing a nominee:** whoever added it, organizers and admins, until voting closes. Votes for it are cleared and those voters get one alert (`prize_vote_removed`: "Your vote in Funniest was for a nominee that was removed. Vote again before Sat 10 PM").
- **Evidence:** a written reason (280 characters), photos and videos from this trip's Media (any uploader, own included, ready and not hidden), or chat messages (as for nominees, own included). Added by people going, while voting is open, **not on a nominee they're part of**; removed by whoever added it, organizers and admins, until voting closes. Up to 30 pieces per nominee. The mockup's "Photo/video" upload button isn't built: evidence photos come from Media ("Upload it to Media first"), as §12 says.
- **In use** (requirements §4): a Media item that is a nominee or evidence **can't be deleted** ("Used as prize evidence · remove it there before deleting"; `MediaItem.inUse` gains "Prize nominee" / "Prize evidence"), but can be hidden (others then see "Photo unavailable"). A chat message used as a nominee or evidence **can't be edited or unsent** by its writer (`canEdit`/`canUnsend` false; the API answers 409 "Nominated for a prize: it can't be edited or unsent"); an admin can still remove it ("Message removed" shows in Prizes). After voting closes nominees and evidence can't be removed, so they stay in use for good (the Hall of Fame keeps them).

**Voting**
- One pick per category, or **Skip**; change or clear it until close. Picks are secret. The ballot shows "Your pick: Big Mike + Chef", "Skipped · you can still vote", "Not voted". Progress: "You've voted in 6 of 10 · 1 skipped · 3 to go".
- **Turnout** ("6 of 14 have voted": going people with at least one vote or skip) shows in organizer tools and the closing-day chat post; it's not secret.
- **Tally** (`tally()`): most votes wins; a **tie makes co-winners**; no votes: no winner ("No votes"). **Ballots** = votes + skips; the reveal lists who voted for each nominee and "Skipped: Mojave Mo". People who never touched a category aren't listed (nudging non-voters wasn't chosen, §11). Someone who later stops going or leaves keeps their ballot.

**The ceremony** (`server/src/prizes/ceremony.ts`)
- Any organizer or admin **starts** it once voting has closed; they're the **host**. Another organizer or admin can **take over hosting**. Awards are the categories with at least one nominee, in list order ("Award 1 of 10"). Each award has three steps: **drum** (the category, its nominees, "5 nominees. 14 ballots. One winner."), **winner** ("And the winner is… Big Mike + Chef · the taco bar · 7 votes"; co-winners together) and **ballots** (who voted for whom). The host's button says "Reveal the winner", "Reveal the ballots", "Next award", and at the last ballots "Finish the ceremony"; "Back" steps back (what was revealed stays revealed). Finishing makes it `done` and reveals any category left (with no nominees: "No nominees").
- **Reveal all results** (organizers and admins, once closed, instead of or during a ceremony): everything is revealed at once and it's `done` (asks first: "Skip the ceremony and show every winner now?").
- **Phones follow along live**: `prizes-changed` → refetch `GET /api/prizes/ceremony?trip=`. Prizes shows a "The ceremony is live · Follow along" banner; the follow-along screen (dark, Prizes-Live) shows the current step; the host sees the step button. Leaving and coming back shows the current step.
- **Presenter mode** (`/prizes/present?trip=`, signed in, Ceremony-TV): full screen, dark, huge type, progress dots, "Everyone's phones follow along live", "Exit presenter mode". The host drives it with → / Space (next) and ← (back) and the on-screen buttons; anyone else just watches.
- **The TV** (owner, Dec 6): the host taps **Present on TV** (Prizes' organizer tools, the follow-along screen) and gets a 6-character code (`CODE_ALPHABET`, valid 12 hours or until an hour after the ceremony ends). On the TV (or anything with a browser), `/tv` asks for the code; `POST /api/tv/join` gives that browser its own read-only TV sign-in (an `HttpOnly` cookie, `__Host-dg_tv` on HTTPS, separate from accounts; stored as an HMAC) for **that trip's ceremony only**, until the code would expire. The TV shows presenter mode without controls and asks every 1.5 s (`TV_POLL_MS`; no live channel). Wrong codes count toward automatic blocking like invite links (5 wrong tries per address in 15 minutes are refused for 15 minutes). The host can end TV sign-ins ("Stop showing on TVs"). The TV sees only what the ceremony has revealed and no ballots before their step, like everyone else.
- The TV view never shows the setup or anything outside the ceremony; signing out or leaving doesn't apply to it.

**After: the Hall of Fame, trophies and crowns**
- **Hall of Fame** (`/prizes/hall`): a year switcher (each revealed trip, newest first: "2028 · Golden Hour"), each year's winners in ceremony order (co-winners together, loser awards tagged), each row expands to its ballots ("14 ballots, no self-votes · revealed Sat, Jan 29"), photo and quote winners show the photo / quote; and the **all-time leaderboard** ("since 2027"; "Loser awards count too. Team wins and ties: one each."): people by wins, loser awards counted and marked, the top 5 then "Show all 13". Write-ins aren't people, so they're not on it; a winning photo counts for its uploader, a quote for its writer.
- **Trophies** on profiles ("Trophies & years"): each win (emoji, category, year · trip name, "Reigning"), newest first, linking to the Hall of Fame; plus **"9 votes cast"** (votes, not skips, across trips) in the stats.
- **Crowns** (owner, Dec 6): categories have a **Crown** switch (organizers set it; a new list starts with it off, so the owner turns it on for Drunk King). Winners of crown categories in the **latest revealed ceremony** reign until the next trip's results are revealed: a crown icon (amber, lucide `Crown`) labelled "Drunk King 2027" after their nickname in the chat, and "Drunk King 2027 · Reigning until the 2028 ceremony" on their profile (no later trip yet: "until the next ceremony"). The ballot shows "Smokey reigns" on a crown category.
- **Notes** under winners (`PrizeResult.note`, server-made, never names a non-winner before reveal): crown taken ("Takes the crown from Smokey") or kept ("Keeps the crown"); the same winner as the previous trip's same category (`copied_from`) "Again. Two years running"; co-winners "Co-winners · a tie"; a guest "Our guest. Guests can win too"; otherwise the nominee's "for", the quote, or the photo's caption; else "N votes".

**Notifications** (category `prizes`, stored and pushed, respecting mutes; Prizes shows the newest unread ones at the top, like Media's alerts)
- `prize_voting_open`: at 9 AM camp time on the trip's first day (the `prize-reminders` job, hourly), to everyone going: "The Desert Olympics are open · 10 categories · vote by Sat 10 PM". Once per trip.
- `prize_nominated`: to the people a nominee is about (not whoever added it): "Sandy nominated you for Funniest". Once per nominee per person.
- `prize_vote_removed` (above). `prize_ceremony`: when a ceremony starts, to everyone going and every member who can see the trip ("The 2028 ceremony is starting · follow along"). `prize_results`: when it's done, to the same people ("The 2028 winners are in"), except winners, who get `prize_won` ("You won Funniest 2028!" / "You and Chef won …").
- **No reminder to people who haven't voted** (nudging non-voters wasn't chosen). The **Prizes badge** is the nudge: a dot ("Prizes, vote waiting") while voting is open, the viewer is going, and some category has neither a vote nor a skip; also a dot while the ceremony is live.
- **Automatic chat posts** (spoiler-free, §8): `prizes_open` (9 AM on the first day), `prizes_closing` (9 AM camp time on the close day, only if it closes after 9 AM that day: "Voting for the Desert Olympics closes Sat at 10 PM — 6 of 14 have voted"), `prizes_closed` (when voting closes, by the hourly job, within the hour), `prizes_ceremony` (start), `prizes_done` (finished or revealed). Each opens `/prizes?trip=`. Once each (`postSystemOnce` keys `prizes:<kind>:<tripId>`; a moved close time gets a new closing/closed key with the time).

**Other screens**
- **Home:** during the trip, the quick action "Vote · 3 left · 1 skipped · closes Sat 10 PM" (going people, voting open); "Ceremony is live · Follow along" while live; after the trip, "2028 winners · Ceremony Sat, Jan 29 · ballots revealed" strip (category emoji, avatars, winner, note) → Hall of Fame; before results: "Winners revealed at the ceremony". Desktop Home the same in its column. Home's response gains `prizes: HomePrizes | null`.
- **Past trip:** the Winners tab ("10 awards · Funniest was a tie", the rows, → Hall of Fame).
- **Trip setup:** "Desert Olympics voting · Opens on the start date; closes the night before the end." Opens (fixed), Closes · camp time with ±30 min buttons ("Close 30 minutes earlier/later"), and "Back to 10 PM the night before" when moved. `PUT /api/prizes/trips/:id/close`. Changes go in the trip's change log ("Voting closes").
- **Profile:** crown flair, "9 votes cast", Trophies & years (trophy rows before the years-attended badges), "Hall of Fame" link.
- **Chat:** the actions sheet and desktop hover menu: **"Nominate for Quote of the Trip · Sends it to Prizes"** on others' messages with text or a transcript, while voting is open and the viewer is going, when some category takes messages (one category: its name; several: "Nominate for a prize" opens a category picker); and **"Use as prize evidence"** the same way for nominees. The crown after reigning names. Prize posts are system rows with a trophy icon linking to Prizes. A message in use hides Edit and Unsend.
- **Media:** the viewer's and desktop panel's **"Nominate for Photo of the Trip"** (others' ready, unhidden photos and videos of the trip, voting open, going; one media category: its name, several: picker) and **"Use as prize evidence"** (opens a sheet: category → nominee; "Added as evidence for Tumbleweed"); select mode's "Use as prize evidence" for up to 20 at once. `GET /api/prizes/targets?mediaId=|messageId=` says what to offer; no dead buttons.
- **Search:** a Prizes group ("Prizes 1"): write-in names, "for" lines and reasons ("Evidence for Tumbleweed · “the hot tub made of a stock tank” · 🏕️ Best Camp Addition · 2 photos by Sparky"), opening the category. Only trips the searcher can see; `kind=prizes`.
- **Tab bar and sidebar:** the Prizes badge (`GET /api/prizes/badge`, refetched on `prizes-changed`).
- **Settings and onboarding** already list "Prizes · Voting and results".

## API

All under `/api`, JSON unless said. Every route needs a signed-in, active person (except the TV routes) and answers 404 for a trip or thing they can't see, 403 for what they see but may not do, 409 for the wrong phase or a rule ("Voting has closed", "You can't vote for a team you're on"). After a change: `prizesChanged(s, tripId)`.

| Route | Body / query | Answer |
|---|---|---|
| `GET /prizes` | `prizesQuerySchema` (`trip`; none = the current trip) | `PrizesView` |
| `GET /prizes/badge` | | `PrizesBadge` |
| `GET /prizes/categories/:id` | | `PrizeCategoryView` |
| `POST /prizes/categories` | `categorySchema` | `PrizesView` (organizers/admins, setup or none) |
| `PATCH /prizes/categories/:id` | `editCategorySchema` | `PrizesView` |
| `DELETE /prizes/categories/:id` | | `PrizesView` |
| `PUT /prizes/order` | `categoryOrderSchema` | `PrizesView` |
| `POST /prizes/trips/:id/copy-categories` | | `PrizesView` (empty list only) |
| `POST /prizes/suggestions` | `suggestionSchema` | `PrizesView` |
| `PUT /prizes/suggestions/:id/plus` | `plusOneSchema` | `PrizesView` (not your own) |
| `DELETE /prizes/suggestions/:id` | | `PrizesView` |
| `PUT /prizes/trips/:id/finalized` | `finalizeSchema` | `PrizesView` |
| `PUT /prizes/trips/:id/close` | `votingCloseSchema` | `PrizesView` |
| `PUT /prizes/categories/:id/vote` | `prizeVoteSchema` | `PrizeCategoryView` |
| `POST /prizes/categories/:id/nominees` | `nomineeSchema` | `PrizeCategoryView` (201) |
| `DELETE /prizes/nominees/:id` | | `PrizeCategoryView` |
| `POST /prizes/nominees/:id/evidence` | `evidenceSchema` | `PrizeCategoryView` (201) |
| `DELETE /prizes/evidence/:id` | | `PrizeCategoryView` |
| `GET /prizes/pick` | `prizePickQuerySchema` | `PrizePickList` (only `kind`'s list filled) |
| `GET /prizes/targets` | `prizeTargetsQuerySchema` | `PrizeTargets` |
| `GET /prizes/ceremony` | `ceremonyQuerySchema` | `CeremonyView` |
| `POST /prizes/trips/:id/ceremony/start` | | `CeremonyView` |
| `POST /prizes/trips/:id/ceremony/step` | `ceremonyStepSchema` | `CeremonyView` (the host) |
| `POST /prizes/trips/:id/ceremony/host` | | `CeremonyView` (take over) |
| `POST /prizes/trips/:id/reveal` | | `PrizesView` (reveal all) |
| `POST /prizes/trips/:id/tv-code` | | `{ code: string; expiresAt: number }` |
| `DELETE /prizes/trips/:id/tv` | | 204 (ends TV sign-ins) |
| `GET /prizes/hall` | | `HallOfFame` |
| `POST /tv/join` | `tvJoinSchema` | `CeremonyView` (sets the TV cookie; signed out is fine) |
| `GET /tv/ceremony` | | `CeremonyView` (TV cookie) |
| `DELETE /tv/session` | | 204 |

Other changes: `GET /api/home` gains `prizes`; `GET /api/trips/:id/setup` gains `voting`; `GET /api/people/:id` gains `votesCast`, `trophies`, `reigning`; `GET /api/chat` gains `reigning`; `GET /api/search` gains `prizes` (and `kind=prizes`); `GET /api/notifications?kind=prizes`; `MediaItem.inUse` and the delete check; chat edit/unsend refuse messages in use (`ChatMessage.canEdit`/`canUnsend`); creating a trip copies categories; deleting a trip deletes its prizes first.

## Who builds what

Wave 1, the server core (one agent): `server/src/prizes/` — `access.ts` (who may see/do what), `repo.ts` (rows → the shared shapes, batch-loaded; `PrizeNominee` with evidence; results with `tally()`; Hall of Fame, trophies, reigning, notes), `routes.ts` (everything in the table except the ceremony and TV routes), `events.ts` (`prizesChanged`), `search.ts`; and the edits: `app.ts` (register), home (`trips/routes.ts` `prizes`, setup `voting`, create copies categories, delete deletes prizes), profile (`users/routes.ts`), chat (`chat/routes.ts` `reigning`, `chat/search.ts` `prizes`, edit/unsend lock in `chat/send.ts` or wherever edits live, `chat/repo.ts` `canEdit`/`canUnsend`), Media (`media/repo.ts` `inUse`, the delete check), notifications kind `prizes`, `prize_nominated` and `prize_vote_removed` alerts. Tests: `server/test/prizes*.test.ts` with a `prizesKit.ts`.

Wave 2 (two agents side by side):
- **Ceremony and jobs** (server): `server/src/prizes/ceremony.ts` (start, step, host, reveal all, what each viewer sees), `tv.ts` (codes, the TV cookie, `/api/tv/*`, limits), `jobs.ts` (`prize-reminders`, hourly: voting-open alert and post, closing-day post, closed post), the ceremony and results alerts and posts, and the routing gate's allowance for `/tv` (server side: the TV routes need no account). Tests: `server/test/prizesCeremony.test.ts`, `prizesTv.test.ts`, `prizesJobs.test.ts`.
- **Screens** (web): `web/src/screens/prizes/` — the ballot (`Prizes.tsx`, every phase), one category (`Vote.tsx`), add a nominee and add evidence (`Nominate.tsx`, `EvidenceSheet.tsx`), the category list before voting with suggestions and organizer tools (`Categories.tsx`), the close-time sheet, `web/src/api/prizes.ts`, routes in `App.tsx`, the Prizes badge, the live event in `lib/live.ts`, `styles/prizes.css`.

Wave 3 (two agents): **Ceremony screens** (web: `Live.tsx` follow-along, `Present.tsx` presenter mode and the `/tv` page `Tv.tsx` with its code form, `HallOfFame.tsx`) and **Prizes elsewhere** (web: Home and Desktop Home, Past trip's Winners, Trip setup's voting, Profile's trophies and stats, the chat crown, chat actions, Media viewer, desktop panel and select mode, Search's Prizes group, Prizes alerts at the top of Prizes).

Wave 4: e2e tests (`e2e/prizes.spec.ts`, `e2e/prizes-more.spec.ts`, helpers in `e2e/support/prizes.ts`, every new screen and sheet in `e2e/layout.spec.ts`, desktop and dark), then adversarial review rounds until they come back dry.
