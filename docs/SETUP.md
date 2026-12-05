# Setting up Desert Gang on TrueNAS

This guide takes you from nothing to the gang signing in. It's written for someone comfortable with TrueNAS and Docker who doesn't write code. Plan on about 45 minutes.

When you're done you'll have:

- the app running as one TrueNAS app, with its data and its master key on two encrypted datasets, side by side;
- your own web address for it, with HTTPS, through Nginx Proxy Manager;
- yourself as the owner and first admin;
- a printed recovery sheet for the master key, and daily snapshots.

> **Menu names:** TrueNAS renames screens between versions. Where a label here doesn't match yours exactly, look for the closest one. The steps were written for TrueNAS 24.10 ("Electric Eel") and newer, where apps run on Docker.

## What you need first

- **TrueNAS 24.10 or newer**, with Apps set up (a pool chosen for apps).
- **Nginx Proxy Manager** (NPM), installed as a TrueNAS app and already receiving ports 80 and 443 from your router.
- **A web address for the app**, like `desert.yourdomain.com`, whose DNS points at your home internet address.
- **Your GitHub account**, the one with the app's repository. The app's image lives in GitHub's private registry.

In the examples below, `tank` is a made-up pool name. Your pool almost certainly has a different name; step 1 shows how to find the real paths to use.

## 1. Make two datasets

The app needs two datasets: one for everyone's data, and a small one for its master key. It keeps them apart so that a copy of the data on its own can't be read.

### Where to put them

You can put them directly on your pool, or inside a dataset you already have (like `apps`). Put the two side by side in the same place; that's simplest, and the rest of this guide assumes it. The one firm rule: **neither may be inside the other**.

```
Fine:                            Also fine:
tank                             tank
├── desert-gang                  └── apps
└── desert-gang-keys                 ├── desert-gang
                                     └── desert-gang-keys

Not this (the key inside the data):
tank
└── desert-gang
    └── desert-gang-keys
```

Why it matters: a dataset inside another goes along with its parent's recursive snapshots and copies, and with any copy of its parent's folder. If the key were inside the data, a copy of the data could carry its key.

Before you pick, check two things:

- **No passphrase above it.** Click the place you picked in **Datasets**, then each line above it up to the pool's top line, and look at each one's **ZFS Encryption** card. It should say **Unencrypted** or show the type **Key**, never **Passphrase**. Under a passphrase, the new datasets would stay locked after a reboot until someone typed it, and the app couldn't start.
- **Nothing copies it off the NAS with the key.** Look in **Data Protection** for a **Replication Task** or **Cloud Sync Task** that copies the place you picked, or your whole pool, somewhere else. If there is one, either pick a place it doesn't copy, or, after making the datasets, edit the task to leave `desert-gang-keys` out (a Replication Task's **Exclude Child Datasets**, a Cloud Sync Task's **Exclude**).

### Make them

In **Datasets**, select the place you chose: your pool's top line, or the dataset you're putting them in. Then click **Add Dataset**. Do this twice, selecting the same place both times:

| Name | What it holds |
|---|---|
| `desert-gang` | The database and everyone's photos and files |
| `desert-gang-keys` | Only the master key |

Give both the same settings:

- **Dataset Preset: Apps.** The app runs as TrueNAS's `apps` user (number 568). If your version doesn't offer the preset, use **Edit Permissions** on each dataset afterwards to give the `apps` user and group full control.
- **Encryption, with a key (not a passphrase).** The encryption settings may be under **Advanced Options**.
  - If the place you chose isn't encrypted, untick **Inherit** if it's ticked, tick **Encryption**, set the type to **Key**, and leave **Generate Key** ticked.
  - If the place you chose is already encrypted with a key, **Inherit** is ticked and the type is hidden. That's fine; leave it.

With a key, TrueNAS unlocks the datasets by itself after a reboot or power cut, and keeps their keys on its boot drive, apart from the data.

**Keep the dataset keys.** TrueNAS doesn't hand you the key file when it makes a dataset. Afterwards, select each dataset in **Datasets**, and on its **ZFS Encryption** card click **Export Key**, then **Download Key**. A dataset whose encryption is inherited has no key of its own: export the key of the place it inherits from instead (if you kept that one when you set the pool up, you already have it). Keep these files with the TrueNAS configuration backup (step 6).

The names don't matter to the app, only the paths in step 3. This guide calls them `desert-gang` and `desert-gang-keys`.

### Write down their paths

Step 3 needs each dataset's folder on the NAS. You don't have to piece it together: TrueNAS can print it. Open **System**, **Shell** and type:

```
zfs list -o name,mountpoint | grep desert-gang
```

(If you named the datasets differently, type part of your name instead of `desert-gang`.) You should see two lines like these:

```
My Pool/apps/desert-gang         /mnt/My Pool/apps/desert-gang
My Pool/apps/desert-gang-keys    /mnt/My Pool/apps/desert-gang-keys
```

The second column, starting with `/mnt/`, is the path to write down. Copy it exactly, capital letters and spaces included. If the two lines don't show up, the datasets aren't where you think: go back to **Datasets** and look.

## 2. Let TrueNAS download the app

The app's image is private, so TrueNAS needs a read-only key to your GitHub packages.

1. On GitHub: your picture, **Settings**, **Developer settings**, **Personal access tokens**, **Tokens (classic)**, **Generate new token (classic)**.
   - Note: `TrueNAS Desert Gang`
   - Expiration: **No expiration** (or a year, with a calendar reminder to replace it)
   - Scopes: tick only **read:packages**
   - Copy the token. GitHub shows it once.
2. In TrueNAS: **Apps**, **Configuration**, **Docker Registries**, **Add**.
   - Registry: GitHub's, `https://ghcr.io` (choose "other registry" if it's not listed)
   - Username: your GitHub username
   - Password: the token

## 3. Install the app

1. Copy the text of [`deploy/compose.yaml`](../deploy/compose.yaml) into a text editor and change:
   - the two lines under `volumes`, one for each dataset. Each line reads *path on the NAS*`:`*folder in the app*. Change only the part before the colon, to the paths you wrote down in step 1. Leave `:/data` and `:/keys` as they are:

     ```yaml
         volumes:
           - /mnt/tank/apps/desert-gang:/data
           - /mnt/tank/apps/desert-gang-keys:/keys
     ```

     The `/data` line gets the `desert-gang` dataset and the `/keys` line gets `desert-gang-keys`. Don't swap them, and don't use the same path for both.

     A space in the path (like `My Pool`) is fine as it is. You can also put plain single quotes around the whole line after the dash, like `- '/mnt/My Pool/desert-gang:/data'`, but type them yourself: copied "curly" quotes (`‘ ’`) break the YAML.
   - `TZ` to your time zone, if it isn't `America/Los_Angeles`;
   - if port `30080` is already taken on your NAS (or you'd rather use another), the number before the colon in `'30080:8080'`, for example `'31080:8080'`. Leave `8080` as it is, and use your number as the Forward Port in step 4;
   - while the app is still being built (before the first release), `:latest` at the end of the `image` line to `:edge`. That's the test version, updated with every change.
2. In TrueNAS: **Apps**, **Discover Apps**, **Custom App**, **Install via YAML**.
   - Name: `desert-gang`. TrueNAS only accepts lower-case letters, numbers and hyphens here, starting with a letter. With capitals, spaces or underscores it refuses with "String should match pattern".
   - Paste your edited text into the YAML box and **Save**.
3. Wait until the app shows **Running**. The first download takes a minute or two.
4. If it doesn't reach **Running**, or keeps restarting, a path under `volumes` is usually wrong. You'll see one of these:
   - TrueNAS says it couldn't create a "mount source path": the start of that path (usually the pool's name) is wrong.
   - The app's **Logs** say `Could not start:` and then `permission denied`, or `unable to open database file`. The path doesn't lead to your dataset, so Docker made a new, empty folder there that the app isn't allowed to use. (A dataset made without the Apps preset gives the same message.)

   Check both paths against the `zfs list` output from [step 1](#write-down-their-paths), then edit the app, fix the YAML, and save. Docker may have left an empty folder at the wrong path; once the app works, remove it in the **Shell** with `rmdir` followed by the wrong path in quotes (`rmdir` only removes empty folders).

If it can't download the image, check step 2. Some versions also have a **Pull Image** screen (under Apps, Configuration) where you can enter `ghcr.io/seventwelvia/the-gang-does-the-desert`, the tag (`latest` or `edge`), and the same username and token. Then try the install again.

## 4. Give it its web address (Nginx Proxy Manager)

In NPM: **Hosts**, **Proxy Hosts**, **Add Proxy Host**.

- **Details** tab:
  - Domain Names: `desert.yourdomain.com`
  - Scheme: `http`
  - Forward Hostname / IP: your NAS's address on your home network (like `192.168.1.10`)
  - Forward Port: `30080` (or the number you chose in step 3)
  - **Websockets Support: on.** Without it, new alerts and changes only show up after a refresh.
  - Block Common Exploits: on
- **SSL** tab:
  - SSL Certificate: **Request a new SSL Certificate**
  - **Force SSL**, **HTTP/2 Support** and **HSTS Enabled**: on
  - Agree to the Let's Encrypt terms, then **Save**.

You can point more addresses at the app later (add them to this proxy host, or make another one). Nothing in the app needs changing. But each person should stick to one address: passkeys, the Home Screen app and notifications all belong to the address they were set up on.

## 5. Become the owner

1. In TrueNAS, open the app's **Logs**. Look for the box titled **first-run setup** and its setup code.
2. On your phone, open `https://desert.yourdomain.com`. Enter the code.
3. Create your account: your name, a username, and a passkey (Face ID or fingerprint). A password is an optional backup.
4. Follow the four short steps (profile, install, notifications, tour).

Whoever enters the code first becomes the owner and only admin, so do this right after installing. The code changes each time the app restarts, until it's used.

## 6. Print the recovery sheet (today)

Everything in the app is encrypted with a master key. If the key is lost, the data can never be read again, not even by the developer.

1. In the app: **You & settings**, **Recovery sheet**. Confirm it's you, then **Print**.
2. Keep one copy somewhere safe at home. Give a second, in a sealed envelope, to one trusted friend.
3. Anyone with the sheet *and* a copy of the data can read everything, so never store it next to the NAS or on it.

Also download a TrueNAS configuration backup (**System**, **General Settings**, **Manage Configuration**, **Download File**, including the secret seed), and keep it with the dataset key files from step 1.

## 7. Turn on snapshots (your backup)

Snapshots are the app's only backup (requirements §3). In **Data Protection**, **Periodic Snapshot Tasks**, **Add**:

- Dataset: your `desert-gang` dataset (choose it from the list; for example `tank/apps/desert-gang`)
- Snapshot Lifetime: **30 days** (it matches the app's 30-day trash)
- Schedule: **Daily** (or hourly, if you like)

Add a second task the same way for `desert-gang-keys`.

You can skip both if you already have a recursive snapshot task on the place you put them, or on anything above it (like the whole pool), as long as it runs at least daily, keeps snapshots for at least 30 days, and doesn't list either dataset under **Exclude**.

If you copy anything off the NAS (a Replication Task or a Cloud Sync Task, now or later), copy only `desert-gang`: the key stays home. A task that copies a place holding both datasets, or your whole pool, must leave `desert-gang-keys` out (see [step 1](#where-to-put-them)).

Losing the NAS itself still means losing the data. An off-site copy can be added later.

## 8. Invite the gang

On Home, tap **Invite someone**, then **Create invite link**. Share the link, or let them scan the QR code. Each link works once, for one person, for 7 days.

For a guest (a friend along for one trip), create the trip first, then pick **Guest** and the trip before making the link. Guests see only that trip.

## 9. Create the first trip

On Home, tap **Create the 2027 trip** (or whichever year). Give it a name, the dates and, for weather and directions, the **off-ramp**: the closest paved-road exit to camp. In Google Maps, long-press the exit and copy the numbers it shows (like `34.8461, -116.3209`). Never the campsite itself. Add a cover photo afterwards in **Trip setup**.

The app fetches weather itself, so the NAS needs to reach these addresses on the internet (it normally can; only a strict firewall would block them):

| Address | For |
|---|---|
| `api.open-meteo.com`, `archive-api.open-meteo.com`, `air-quality-api.open-meteo.com` | Forecasts, past weather and air quality. Free, no key. |
| `api.weather.gov` | National Weather Service warnings. Free, no key. |
| `tiles.openfreemap.org` | The map on Directions. Free, no key. |
| `api.openrouteservice.org` | The driving route preview, only with `ORS_API_KEY` (below). |

Phones only ever talk to your app; the app talks to these.

iPhone people should open the link in Safari, sign up, then add the app to their Home Screen when it asks. They sign in once more inside the Home Screen app (iPhone keeps the two apart); the app tells them so.

## 10. Money

Money needs no settings, and the app never moves money itself: it keeps track of who owes what, and people pay each other in their own apps. Before the first pool, ask whoever usually collects to add their payment handles in **Settings**, **Payment handles**. The pay buttons open Venmo, Cash App or PayPal with the amount filled in (Zelle and Apple Cash are copy-only), and a payment counts once the person paid taps **Got it**. These open on people's phones, so the NAS doesn't need to reach those apps.

Admins can download a trip's money as a spreadsheet (CSV) from **Money**, **All pools**.

## 11. Chat

Chat works without settings. Two things are worth setting up:

- **GIF search.** Get a free GIPHY key: sign in at developers.giphy.com, click **Create an API key** (pick **API**, not SDK), give it any name, and copy the key. Add it as `GIPHY_API_KEY` (Optional settings, below) and restart the app. GIF searches go straight from people's phones to GIPHY (GIPHY's rules require it), so the NAS doesn't need to reach GIPHY. The free key allows about 100 searches an hour for the whole group; when it runs out, the GIF picker shows the group's own **House** GIFs instead. If that happens a lot, apply for a production key on the same site. Without a key, only House GIFs show.
- **Link previews.** When someone posts a link, the NAS fetches the page's title and picture, so phones don't have to. The NAS needs to reach the websites people link to (normal internet access). It never fetches addresses on your home network.

Voice-note transcripts are made on the NAS by Whisper, which is built into the app; nothing to set. A transcript takes a few seconds per minute of talking.

Photos, videos and voice notes are stored encrypted like everything else. Videos are converted on the NAS so every phone can play them; a long video can take a few minutes, and the chat says "Processing…" meanwhile.

## Updating

- When a new version is out, TrueNAS shows an update for the app on the **Apps** screen. Click **Update**. Your data stays where it is.
- Before updating, take a manual snapshot: **Datasets**, `desert-gang`, **Create Snapshot**.
- **No updates during trip week** (the release freeze).
- To stay on a particular version, edit the app and change `:latest` at the end of the image line to a version number like `:1.2.0`. To move a test install over to releases, change `:edge` to `:latest` the same way. Going back to an *older* version after an update can fail if the update changed the database; restore the snapshot from before the update instead, and tell the developer.
- **Once, for the Media version:** if you installed the app before Media came out, edit the app's YAML and delete these two lines near the end, then save (see the next section for why):

  ```yaml
      security_opt:
        - no-new-privileges:true
  ```

  Until you do, photos and videos stay on "Processing…", chat videos and voice notes wait too, and the app's logs say "Media conversion is waiting: the container can't switch to the media user". Nothing is lost: they're converted as soon as the line is gone.

- **Once, for the Media fixes:** edit the app's YAML and make two small changes, then save:
  1. Under `tmpfs:`, change the line `- /tmp` to `- /tmp:size=256m`. Change the line that's there; don't add a second `tmpfs:` (TrueNAS refuses a YAML with two).
  2. Add this line under the `cap_drop` list, at the same indent as `cap_drop`:

     ```yaml
         pids_limit: 4096
     ```

  If you added `group_add` lines for an earlier test version, delete them (the `group_add:` line and the four numbers under it). Until you do, photos and videos stay on "Processing…" and the app's logs say "Media conversion is waiting: the container can't run the media tools as their own users".

### Media tools run as their own user

ffmpeg, Whisper and the photo tools read files people upload, so the app runs them as separate users (`media`, number 569, and three more, 570 to 572, one for each kind of conversion) that can't read the master key, the database or the stored files. A booby-trapped photo or video then can't reach anyone's data, or spy on another conversion running at the same time. To switch to those users, the app uses small helper programs in the image (the only ones there allowed to change users; they can only give up rights, never gain them). Docker's `no-new-privileges` option blocks that switch, which is why the YAML no longer has it. Keep `read_only: true` and `cap_drop: ALL`: they still apply, and the helper relies on the app's files being read-only.

Each conversion works in a folder with a random name that the media users can write in but can't list. The app must not be in the media users' groups (no `group_add` in the YAML): the tools would inherit those groups and could then open each other's folders, so with them the helpers refuse and conversions wait. `pids_limit` caps the processes in the container (each media user may run 512), so a booby-trapped file can't fork-bomb the NAS, and the `tmpfs` line keeps `/tmp` small.

The app also makes the `desert-gang` dataset's top folder `drwx--x--x` (others may pass through to the app's work folder, not look inside), and its database and files readable by the app's user only. If the app's logs say it couldn't set a folder's permissions, give the `apps` user ownership of the dataset (**Datasets**, `desert-gang`, **Edit Permissions**).

## Owner tools

For the rare jobs the app's screens can't do, open the app's **Shell** in TrueNAS (from the app's details) and type one of these:

| Command | What it does |
|---|---|
| `desert-gang help` | Lists the commands. |
| `desert-gang recovery-code <username>` | Makes a one-time sign-in code for someone, for example when you're the only admin and lost your phone. It works once, for 24 hours. |
| `desert-gang recovery-sheet` | Shows the master key recovery sheet as text. |
| `desert-gang blocked` | Lists addresses the app has blocked for scanning or failed sign-ins. |
| `desert-gang unblock <address>` | Unblocks one address. `desert-gang unblock --all` unblocks every one. |
| `desert-gang restore-key "<sheet>"` | Puts the master key back from the recovery sheet (next section). |

## Restoring the master key

You'll need this if the `desert-gang-keys` dataset is lost or replaced, for example after rebuilding the NAS from snapshots of the data.

Without its key the app stays **locked**: visitors see "Desert Gang is unavailable", and the logs say what's wrong. It never makes a new key while data exists, because that data could never be opened again.

If the `desert-gang-keys` dataset itself is gone (not only the key in it), make a new one first:

1. In **Apps**, stop the app.
2. In **Datasets**, make a new `desert-gang-keys` beside `desert-gang` (not inside it), with the same settings as in [step 1](#make-them).
3. Edit the app and check both lines under `volumes` against `zfs list` ([step 1](#write-down-their-paths)): the `/keys` line must point at the new dataset, and the `/data` line at `desert-gang`. After a rebuild, the pool's name may have changed. Save, and start the app.

Then put the key back:

1. Open the app's **Shell** in TrueNAS.
2. Type `desert-gang restore-key "` followed by all 14 groups from the sheet, in order, then `"`. Spaces and dashes are fine, and so are lower-case letters.
3. The app unlocks by itself a few seconds later.

If it says a key already exists but the app is still locked, the key it has is the wrong one: add `--force` at the end to replace it.

## Optional settings

Add these under `environment:` in the app's YAML (edit the app, then save):

| Setting | What it's for |
|---|---|
| `GIPHY_API_KEY` | GIF search in chat ([step 11](#11-chat)). A free key from developers.giphy.com. It allows about 100 searches an hour for the whole group. |
| `WHISPER_MODEL` | Rarely needed: a different Whisper model file for voice-note transcripts (a `ggml-*.bin` file on the `desert-gang` dataset, given as its path inside the app, like `/data/models/ggml-medium.en.bin`). Bigger models are more accurate and slower. The app comes with English `small.en`. Set it to `off` to turn transcripts off. Whisper runs as the `media` user, so the file must be readable by everyone (`chmod 644`, and `755` on its folder). |
| `MEDIA_SANDBOX` | Leave it out. The image sets it to its helper (`/opt/sandbox/media-sandbox`), which runs ffmpeg, Whisper and the photo tools as the separate `media` user ([Media tools run as their own user](#media-tools-run-as-their-own-user)). `off` runs them as the app's own user instead: only if the helper can't work on your NAS, and tell the developer. |
| `ORS_API_KEY` | The driving route preview on **Getting there** (miles and time from you to the off-ramp). A free key from openrouteservice.org (sign up, then **Dashboard**, **Tokens**). Without it, the maps-app buttons and the straight-line distance still work. |
| `ALLOWED_HOSTS` | Only answer on these addresses, comma-separated, like `desert.yourdomain.com,desert.other.gg`. Empty means any. |
| `TRUSTED_PROXIES` | Only if NPM runs somewhere other than your home network. By default the app trusts proxies on private addresses. |
| `SETUP_CODE` | Your own first-run setup code, instead of the one in the logs. |
| `LOG_LEVEL` | `info` (the default), `warn`, or `debug` when chasing a problem. |

## When something's wrong

| What you see | What to do |
|---|---|
| New alerts and changes only appear after a refresh | Turn on **Websockets Support** for the proxy host in NPM. |
| The app says the connection isn't secure, or passkeys won't start | Open it at its `https://` address, not the NAS's IP address. Passkeys and notifications need HTTPS and a name. |
| Someone can't sign in (lost phone, forgotten password) | An admin opens **Members & invites**, taps the person, then **Issue recovery code**, and hands the code over privately. |
| Someone is told they're blocked | **Members & invites**, **Automatic blocking**, then **Unblock**. Or `desert-gang unblock --all` in the Shell. |
| Installing says `app_name: String should match pattern` | The **Name** box (not the YAML) has something TrueNAS doesn't allow. Use `desert-gang`: lower-case letters, numbers and hyphens only. |
| The app never reaches **Running**: TrueNAS says it couldn't create a "mount source path", or the logs say `Could not start:` with `permission denied` or `unable to open database file` | A path before the colon under `volumes` doesn't lead to your dataset. Check both against `zfs list` ([step 1](#write-down-their-paths)) and fix them. If they're right, give the `apps` user and group full control of both datasets (**Datasets**, the dataset, **Edit Permissions**). Then save. See [step 3](#3-install-the-app) for removing a stray folder. |
| The logs say `/data is inside the container` or `/keys is inside the container` | The YAML is missing the `volumes` line that ends in `:/data` (or `:/keys`), or the part after its colon was changed. Put the line back as in [step 3](#3-install-the-app), changing only the part before the colon, then save. |
| Weather or the map doesn't load | Check the app's **Logs** for the address it couldn't reach, and that the NAS can reach the addresses in [step 9](#9-create-the-first-trip). The app shows the last weather it got in the meantime. |
| "Route previews aren't set up on this server yet" | Add `ORS_API_KEY` (Optional settings) and restart the app. |
| The GIF picker shows only House GIFs | Add `GIPHY_API_KEY` ([step 11](#11-chat)) and restart the app. If it says "Search limit reached", the free key's hourly searches are used up; they come back within the hour. |
| No link previews | The NAS couldn't reach that website, or the page doesn't offer a preview. Check the app's **Logs**. |
| Photos, videos or voice notes stay on "Processing…", and the logs say "Media conversion is waiting" | Delete the `no-new-privileges` lines from the app's YAML ([Updating](#updating)) and save. |
| A video stays on "Processing…" or voice notes have no transcript | Check the app's **Logs** for `ffmpeg` or `whisper` errors. Very long videos take a while; the app tries each one a few times. |
| "Desert Gang is unavailable" | The app is locked: see [Restoring the master key](#restoring-the-master-key). The logs say exactly what's missing. |
