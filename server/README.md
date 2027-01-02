# Lootmaster Persistence Server

A minimal, dependency-light Node.js HTTP server (`server/index.js`) that reads and writes a DayZ server's config files on disk for the Lootmaster frontend. It has no framework and no database — just the Node standard library plus `moment` (log timestamp parsing) and a small in-memory `ingest-store` for the optional companion-mod integration.

The server is **API-only** — it does **not** serve the built SPA or any static assets. In development the frontend is served by Vite; in production you host the built `dist/` separately and point it at this server.

## Running

```bash
# Production
node server/index.js

# Development (auto-injects an example test profile)
node server/index.js --dev
# or
NODE_ENV=development node server/index.js
```

- **Port:** `PORT` env var, default **4317**.
- **Log timezone:** `LOG_TIMEZONE` env var (an IANA name such as `Australia/Sydney`),
  used for profiles that have no `logTimeZone` of their own. Defaults to the host's zone.
- **Dev mode** (`--dev` or `NODE_ENV=development`): if `../example dayz server directory` exists, a non-persisted test profile is prepended:
  `{ id: "example-dev-data", name: "Example Server (Dev Data)", missionName: "empty.deerisle" }`. It is stripped before `profiles.json` is ever written.

## Architecture

### Profiles

The server operates against one **profile** at a time, selected per request. Profiles live in `server/profiles.json`:

```json
{ "id": "<uuid>", "name": "My Server", "serverPath": "C:/…/serverfiles", "missionName": "dayzOffline.chernarusplus", "logTimeZone": "Australia/Sydney" }
```

`logTimeZone` is the IANA zone the **game server's** clock runs in. DayZ logs record a
bare wall clock with no zone, so this is the only thing that turns a log line into a
moment; it is used by ADM Records, the Expansion log reader, the stash report and the
ADM history import. It must be a zone name rather than an offset because half the world
observes daylight saving — Australia/Sydney is +11:00 (AEDT) from October to April and
+10:00 (AEST) otherwise, and a fixed offset is silently an hour out for half of every
archive. Falls back to `LOG_TIMEZONE`, then to the zone this host is in. All conversion
lives in `server/log-clock.js`.

`GET` responses additionally include a dynamically-detected `addons` array (not persisted). Add-on detection probes the server directory:

- `expansion` — `<serverPath>/profiles/ExpansionMod` **or** `<serverPath>/mpmissions/<missionName>/expansion`
- `deerisle` — `<serverPath>/profiles/Deerisle`

### Path resolution (`getPaths`)

All file access for a profile is derived from `serverPath` + `missionName`, where
`missionPath = <serverPath>/mpmissions/<missionName>` and `profilesPath = <serverPath>/profiles`:

| Config | Location |
|---|---|
| Definitions | `<missionPath>/cfglimitsdefinition.xml` |
| Economy core | `<missionPath>/cfgeconomycore.xml` |
| CLE types & spawnables | `<missionPath>/db/…` |
| Expansion Market | `<profilesPath>/ExpansionMod/Market/*.json` |
| Expansion Trader profiles | `<profilesPath>/ExpansionMod/Traders/*.json` |
| Expansion Trader maps | `<missionPath>/expansion/traders/*.map` |
| Expansion Trader zones | `<missionPath>/expansion/traderzones/*.json` |
| Expansion Airdrop settings | `<profilesPath>/ExpansionMod/Settings/AirdropSettings.json` |
| Expansion Mission settings | `<profilesPath>/ExpansionMod/Settings/MissionSettings.json` |
| Expansion Airdrop missions | `<missionPath>/expansion/missions/Airdrop_*.json` |
| ADM logs | `<serverPath>/log_storage` |
| Expansion logs | `<profilesPath>/ExpansionMod/Logs` |

### Request headers

- **`X-Profile-ID`** — selects the active profile. **Required for every `/api/*` route** except `/api/health` and the profile-independent routes listed below. A missing/unknown id returns `400 {"error":"Missing or invalid X-Profile-ID header"}`.
- **`X-Editor-ID`** — audit attribution, recorded in `changes.txt` and snapshot metadata (defaults to `unknown`).

Profile-independent routes (no `X-Profile-ID` needed): `/api/profiles*`, `/api/loadouts*`, `/api/scan-missions`, `/api/health`, the companion-mod routes (`/api/catalog*`, `/ingest*`, `/items*`, `/api/items/*`), and the sync settings and export routes (`/api/sync/config|source|export-token|remote-profiles`, `/api/sync/export/*` — see **Server-to-server sync**).

### CORS

Every response sends `Access-Control-Allow-Origin: *`, allows `GET,PUT,POST,OPTIONS,DELETE`, and permits the `Content-Type, X-Editor-ID, X-Profile-ID` headers. `OPTIONS` preflight returns `204`.

### Conventions

- **Request bodies:** raw XML string for XML routes; raw JSON string for JSON routes. JSON `PUT`s are validated (`JSON.parse`) before writing.
- **Indentation:** `profiles.json`, `loadouts.json`, and snapshot `metadata.json` use 2-space indent; all Expansion / mission / trader / market / addon JSON writes use 4-space indent (market, trader-profile, and trader-zone writes also append a trailing newline).
- **Backups:** `types`, `spawnabletypes`, and `randompresets` `PUT`s copy the previous file into a sibling `.lootmaster-backups/` folder with an ISO-timestamped `.bak` name before overwriting; the backup path is returned in the response.
- **Name safety:** group/file/category/trader/addon names are validated against `^[A-Za-z0-9._-]+$` and composed under fixed `getPaths` directories.

## API reference

Unless noted, XML routes return `Content-Type: application/xml` and JSON routes return `application/json`. Errors are JSON: `400` (bad request / bad profile), `404` (not found), `405` (method not allowed), `500` (internal error).

### Profiles & snapshots

| Route | Methods | Purpose |
|---|---|---|
| `/api/profiles` | GET, POST | List profiles (with detected `addons`); create a profile (requires `name`, `serverPath`, `missionName`) |
| `/api/profiles/:id` | GET, PUT, DELETE | Read / update (merge, id preserved) / delete a profile |
| `/api/profiles/:id/missions` | GET | List mission subfolders under the server's `mpmissions/` |
| `/api/profiles/:id/snapshots` | GET, POST | List snapshots (newest first); create a snapshot of the mission's CLE + Expansion config |
| `/api/profiles/:id/snapshots/:snapshotId` | DELETE | Delete a snapshot |
| `/api/profiles/:id/snapshots/:snapshotId/restore` | POST | Auto-backup current state, then restore the snapshot |
| `/api/scan-missions` | POST | Given a raw `serverPath`, list its mission subfolders (used before a profile exists) |

Snapshots are stored in `<missionPath>/.lootmaster/snapshots/` and capture `cfgeconomycore.xml`, `cfglimitsdefinition.xml`, `cfgspawnabletypes.xml`, `cfgrandompresets.xml`, the whole `db/` and `expansion/` trees, and `ExpansionMod/Market` + `ExpansionMod/Traders`.

### CLE core & mission configs

| Route | Methods | Purpose |
|---|---|---|
| `/api/definitions` | GET, PUT | `cfglimitsdefinition.xml` |
| `/api/economycore` | GET | `cfgeconomycore.xml` (synthesized by scanning `db/` if missing/empty) |
| `/api/types/:group/:file` | GET, PUT | A group's `types.xml`. See **Vanilla protection** and **Audit trail** below |
| `/api/spawnabletypes/:group/:file?` | GET, PUT | A group's spawnabletypes file (auto-registers new non-vanilla files in `cfgeconomycore.xml`) |
| `/api/mission/randompresets` | GET, PUT | `cfgrandompresets.xml` |
| `/api/mission/globals` | GET | `db/globals.xml` |
| `/api/deerisle/diving-loot` | GET, POST, PUT | Deerisle `DivingLootConfig.json` |
| `/api/deerisle/carrier-loot` | GET, PUT | `profiles/spacecat/carrier_loot/carrier_loot.json`, the config of the `spacecat_deerisle_carrier_loot` mod. `GET` answers `404` when the file is absent and `422` (`corrupt: true`) when it exists but does not parse; `PUT` shape-checks the body (`server/carrier-loot.js`) before writing |

**Vanilla protection:** `PUT /api/types/vanilla/types` is rejected (`400`). Edits to vanilla items are saved to the `vanilla_overrides` group (`db/vanilla_overrides/types.xml`); the base `db/types.xml` is read-only.

**Audit trail:** `PUT /api/types/:group/:file` appends a human-readable diff to `<groupDir>/changes.txt`, attributed to `X-Editor-ID`. Each entry records added/removed types and per-field changes (e.g. `Nominal: 10 -> 20`) across nominal/min/lifetime/restock/quant/flags/usage/value/tag.

### Expansion — airdrops

| Route | Methods | Purpose |
|---|---|---|
| `/api/expansion/airdrop-settings` | GET, PUT | `AirdropSettings.json` — global airdrop config + per-container loot |
| `/api/expansion/mission-settings` | GET, PUT | `MissionSettings.json` — the airdrop scheduler (airdrops are the only Expansion mission type) |
| `/api/expansion/airdrop-missions` | GET, PUT, DELETE | Per-drop `Airdrop_*.json` files; `GET` lists `[{file, data}]`, `PUT`/`DELETE` take `?file=Airdrop_*.json` |
| `/api/expansion/airdrop-locations` | GET, PUT | Lootmaster-owned drop-zone library under `.lootmaster/` (not read by the game); missions reference these by Name |
| `/api/expansion/airdrop-loot-lists` | GET, PUT | Lootmaster-owned reusable loot-list library under `.lootmaster/` (not read by the game); `{lists, links}` — a list's loot is flattened into linked containers/missions on save |

### Expansion — market & traders

| Route | Methods | Purpose |
|---|---|---|
| `/api/market/categories` | GET | List market category names |
| `/api/market/category/:name` | GET, PUT | Read/write one market category JSON |
| `/api/market/remove-item-completely` | POST | Purge a `className` from every market file, trader zone, and trader profile (body `{className}`); returns removal counts |
| `/api/traders` | GET | List trader `.map` names |
| `/api/traders/:name` | GET, PUT | Read/write a trader `.map` (parsed to/from structured JSON) |
| `/api/trader-profiles` | GET | List trader-profile names |
| `/api/trader-profile/:name` | GET, PUT | Read/write a trader-profile JSON |
| `/api/traderzones` | GET | List trader-zone names |
| `/api/traderzones/:name` | GET, PUT | Read/write a trader-zone JSON |

### Logs (all `POST`)

Log timestamps are interpreted as **UTC+10**. Bodies take a `{start, end}` ISO range plus route-specific options.

| Route | Purpose | Body extras |
|---|---|---|
| `/api/logs/adm` | Concatenate ADM records in range → downloadable `.ADM` | optional `x,z,radius` spatial filter, `expandByIds` |
| `/api/logs/expansion` | Same, for Expansion `ExpLog_*.log` → downloadable `.log` | same as ADM |
| `/api/logs/stash-report` | Rank players by stash-radar suspicion (see below) | `sort`, `minScore`, `includeLedger`, `maxBuryAgeDays`, `trackLookback`, `maxTrackLookups` |
| `/api/logs/heatmap-data` | Extract coordinates for a heatmap | `dataType`: `all` \| `connect` \| `disconnect` \| `kill` |

#### Stash report

`stash-report.js` matches every `Dug out` to the `Dug in` that put the stash there, so
digging up a stranger's stash can be told from digging up your own. Two things about it
are load-bearing:

- **The date range never reaches the matcher.** The bury ledger is always built from the
  whole archive and the window is applied afterwards, to the dig-ups being reported. A
  bury from six weeks ago is exactly what makes a dig-up today attributable, so filtering
  lines by date first — which is what this route used to do — silently turns real thefts
  into zeroes as the operator narrows the range.
- **Positions match exactly.** A bury and its dig-up agree bit-for-bit on X and Z, while
  buries routinely sit under a metre apart, so the tolerance is 0.5 m and a matched bury
  is consumed. Anything looser attributes thefts to the wrong victim.

Scoring is a set of named factors, each returned with the evidence behind it, split into
theft factors (need a matched bury) and behaviour factors (need only the digs, so they
still work when the victims' buries predate the logs). When the history store has movement
samples, `stash-track.js` adjusts the score by how the digger approached — a straight run
to a stash they had never visited counts against them, a stash on ground they have camped
for a week counts for them. Missing movement data never raises a score.

### Loadouts (profile-independent, `server/loadouts.json`)

| Route | Methods | Purpose |
|---|---|---|
| `/api/loadouts` | GET | List shared modular loadout templates |
| `/api/loadouts/:id` | PUT, DELETE | Upsert / delete a loadout by id |

### Utility

| Route | Methods | Purpose |
|---|---|---|
| `/api/lint` | GET | Lint every `.xml`/`.json` under the mission and profiles dirs |
| `/api/health` and `/` | GET | Health check: `{ok: true, profilesCount}` |

### Server-to-server sync (`/api/sync/*`)

Makes one server match another: a staging server pulls the live server's mission files
and mod settings so that what is tested is what is running. It is a **pull**, started on
the server that receives, and a **mirror**: files the source does not have are removed
here. Screen: Tools → Sync from live. Console: `node tools/sync-from-live.mjs`.

Each install can be a source, a destination, or both.

| Route | Methods | Purpose |
|---|---|---|
| `/api/sync/config` | GET | Redacted settings for this install (+ the selected profile's link and last sync). Never returns a token |
| `/api/sync/export-token` | POST, DELETE | **Source.** Turn the export on / rotate the token (the response is the only time the token is readable); turn it off |
| `/api/sync/source` | PUT, DELETE | **Destination.** `{baseUrl, token?}` of the source Lootmaster. Saved, then tested: `{ok, profiles}` or `{ok:false, reason, error}` |
| `/api/sync/remote-profiles` | GET | **Destination.** The source's profiles; doubles as the connection test |
| `/api/sync/link` | PUT | **Destination**, `X-Profile-ID`. `{remoteProfileId, remoteProfileName, excludes[]}`: which source profile this one mirrors, and what to leave alone |
| `/api/sync/preview` | POST | **Destination**, `X-Profile-ID`. `{includePersistence?}` → the plan: every add, replace and delete, with warnings. Writes nothing |
| `/api/sync/apply` | POST | **Destination**, `X-Profile-ID`. `{planId, confirmStopped?}` → `202 {job}`. Runs in the background |
| `/api/sync/status` | GET | **Destination**, `X-Profile-ID`. `{job, lastSync}`: progress of the running apply, or how the last one ended |
| `/api/sync/export/profiles` | GET | **Source**, bearer token. Profiles that can be pulled from |
| `/api/sync/export/manifest` | GET | **Source**, bearer token. `?profile=<id>[&persistence=1]` → every in-scope file with size, mtime and SHA-256 |
| `/api/sync/export/file` | GET | **Source**, bearer token. `?profile=<id>&root=mission\|profiles&path=…` → one file's bytes |

Failures carry a `reason` (`unreachable`, `bad_token`, `export_disabled`, `rules_mismatch`,
`remote_root_missing`, `source_changed`, `server_running`, `plan_expired`, …): `502` when
the other server is the problem, `409` when something has to be fixed first, `400` when
this install is not set up.

#### What is synced

Two folders, relative to each profile's `serverPath` (`server/sync-rules.js` is the one
place this is decided, and both ends run it):

| Bucket | What | Synced |
|---|---|---|
| mission | `mpmissions/<mission>`: CE xml, `db/`, `init.c`, `cfggameplay.json`, `expansion/`, `env/`, map group files | always |
| settings | `profiles/<mod>/…`: Expansion settings, market, traders, quest definitions; Deerisle; spacecat; Zenarchist; … | always |
| persistence | `mpmissions/<mission>/storage_*`, and player data under `profiles/` (Expansion ATM, groups, hardline, quest progress, AltGuard ledgers, …) | only when ticked |
| never | `gamelabs.cfg`, `BattlEye/`, `@GameLabsStorage/` (a server's identity); `CommunityOnlineTools/`, `PermissionsFramework/` (admin permissions); logs and dumps; archives; `.bak`; `.git`, `.idea`, `.lootmaster*` | never, in either direction |

Nothing outside those two folders is touched: not `serverDZ.cfg`, not the mod folders, not
the launch parameters. A mod nobody has classified counts as **settings**, so a new mod's
data file is synced until it is added to `PROFILE_PERSISTENCE`; the reverse mistake would
silently leave a setting out of every sync.

Each profile link also carries an **exclusion list** (`mission/init.c`,
`profiles/Zenarchist/`, `*.py`) for files the destination keeps as its own — a test
harness in `init.c`, a config that posts to a Discord webhook. An excluded file is
neither written nor deleted. The preview warns when an incoming file contains a webhook.

#### How an apply stays safe

- **Preview first, and exactly that.** A plan is the hash of every file on both sides at
  one moment. Apply downloads everything into `<serverPath>/.lootmaster-sync/incoming/`
  and checks each file against the hash the preview promised *before* anything is
  changed; if the source moved on, it stops with `source_changed` and nothing is touched.
  Plans are held in memory for 30 minutes, one per profile, and are applied once.
- **Nothing is destroyed.** A file that is replaced or deleted is renamed into
  `<serverPath>/.lootmaster-sync/backups/<timestamp>/`, in the shape of the tree it came
  from, beside a `report.json` of what was done. The newest 10 are kept. To undo a sync,
  move the files back.
- **Unknown is not absent.** A file either side could not read is held out of the plan.
  A source profile with no mission folder is refused outright rather than read as
  "delete every mission file".
- **Persistence needs the game server stopped.** It is refused when a `DayZServer_x64.exe`
  is running out of the profile's `serverPath`, and needs an explicit confirmation when
  that cannot be determined (a server running under another account). The copy is taken
  from a source that may be mid-save, so world files that change during the download are
  accepted as downloaded and counted in the report.
- **Both ends must run the same rules.** `RULES_VERSION` travels with every manifest and a
  mismatch is refused: a file one end skips and the other does not would be deleted.
  Bump it with any change to `classify()`, and update both servers together.

Settings live in gitignored `server/.cache/sync.json` (`SYNC_CONFIG_FILE` overrides). Both
tokens are write-only from the browser.

#### Connecting two servers

The export is authenticated, but the rest of this API is not, so the source must not be
put on the open internet. Use a private tunnel:

1. Install [Tailscale](https://tailscale.com/download) (or WireGuard) on both machines and
   sign both in to the same account. Note each machine's tunnel address (`100.x.y.z`).
2. On the **source**, allow the destination in, and nobody else:
   `New-NetFirewallRule -DisplayName "Lootmaster sync" -Direction Inbound -Protocol TCP -LocalPort 4317 -RemoteAddress <destination tunnel address> -Action Allow`
3. On the **source**, open Tools → Sync from live → *Let another server pull from this
   one* → Generate token, and copy it.
4. On the **destination**, same screen: enter `http://<source tunnel address>:4317` and
   the token, Save and test, choose the source profile to mirror, Save.
5. Preview, read it, Apply. Restart the game server to load the new files.

That firewall rule is also what keeps the source's unauthenticated routes (every editor
write, `/ingest/*`) reachable from exactly one machine rather than the whole tunnel.

### Companion-mod integration (optional)

These profile-independent routes back an in-game companion mod that pushes live state and answers world scans, via the in-memory `server/ingest-store.js`. Catalog state is persisted across restarts.

| Route | Methods | Purpose |
|---|---|---|
| `/api/catalog/health` | GET | `{ok, modConnected}` |
| `/api/catalog/types` | GET | Bulk type list `[{name, displayName}]` |
| `/api/catalog/types/:name` | GET | Normalized type detail + attachment graph |
| `/ingest/snapshot` | POST | Mod pushes full live state |
| `/ingest/catalog` | POST | Mod pushes config-derived type metadata |
| `/ingest/events` | POST | Mod pushes a batch of action events (pickup/drop/death/…) |
| `/ingest/inventory` | POST | Mod pushes one player's full inventory tree |
| `/ingest/commands` | GET | Mod polls pending commands |
| `/ingest/commands/ack` | POST | Mod acks a command result |
| `/items` | GET | Live world-item scan around `?x&z&radius` (default 30, cap 200) |
| `/items/near/:playerId` | GET | Same scan centred on a player's last-known position |
| `/api/items/find` | GET | Map-wide item finder: every live item of `?cls=A&cls=B` (1–2 classes), wherever it is |
| `/api/items/action` | POST | Bulk action on found items: `{action, session, targets:[{cls,iid}], level?, seconds?}` |

`/items*` block until the mod responds (default 10s, `ITEM_SCAN_TIMEOUT_MS`) → `504` on timeout, `503` if the mod is disconnected.

#### Item finder (mod 1.6.0+)

`/api/items/find` reads the mod's item index (`findItems`) rather than sweeping the
world, so it is map-wide, filtered by class, and returns a per-item id, the remaining
CE lifetime and how the entity came to exist. `/api/items/action` applies
`resetLifetime | repair | delete | expire | setHealthLevel` to a selected set
(`itemAction`). The pure half — query parsing, wire normalisation, request validation,
ack summary — is `server/item-finder.js`; response shapes are in `openapi.json`.

- **Item ids are run-local.** `iid` restarts at 1 every mission, so a find returns a
  `session` and an action must send it back; the mod refuses a mismatch
  (`409 stale_session`) rather than resolve last run's ids to this run's objects.
- **Finder commands expire.** Both are queued with a 15 s ttl (`ITEM_COMMAND_TTL_MS`).
  A command the mod has not collected by then is completed as `expired` and never
  delivered — without that, a delete whose HTTP waiter had given up would fire
  whenever the mod next polled. `enqueueCommand(type, args, { ttlMs })` is opt-in;
  the older commands (`kick`, `message`, `restorePlayer`, …) pass none and still wait
  for the mod indefinitely.
- **Three ways of not getting an answer, kept apart** on the action route:
  `409 expired` (never reached the mod — nothing changed), `504 timeout` (the mod has
  it and has not answered — may or may not have been applied) and `502 bad_response`.
  Waits are 10 s for a find (`ITEM_FIND_TIMEOUT_MS`) and 20 s for an action
  (`ITEM_ACTION_TIMEOUT_MS`), which the mod applies across simulation frames.
- **Counts are derived from the per-item statuses**, not the mod's counters, so
  `done + missing + skipped + failed === requested` always holds. An item the ack
  does not account for is reported `failed` (and counted in `unreported`), never done.
- **One audit row per applied action**: `kind: 'admin_item'` in the action log, with
  `detail` as `action=…;done=…;missing=…;skipped=…;failed=…;classes=…` (plus
  `;level=N` for `setHealthLevel` and `;seconds=N` for `expire`). Written only when
  at least one item changed; a failure to write it is logged and does not fail the
  response.
- **What a found item carries (mod 1.7.0+)**: each item has `attachments` (classnames
  of its direct attachments, at most 12) with `attachmentCount`, and `cargo` (the
  first 5 classnames directly in its cargo) with `cargoCount`. The lists are samples
  and the counts are totals, never below the list beside them. `cargoCount` is `null`
  when there is no container to describe — the mod sent `-1` (no cargo space) or, on
  1.6.0, nothing — and `cargo` is then always empty; `0` is an empty container. A
  1.6.0 mod still answers a find, with `[]` / `0` / `[]` / `null`. Entries that are
  not classnames are dropped, not repaired.

Other answers: `409 unsupported` (mod older than 1.6.0 acks `"ignored"`),
`409 disabled` (the mod's `itemIndex` is off), `503 mod_offline`.

The full wire contract lives in the mod's own `openapi-ingest.json` (currently 1.8.0; a
copy sits at the repo root). 1.8.0 puts the class of the container a `pickup` came out of
in its `detail` (empty for the ground), 1.7.0 adds each found item's attachments and cargo to the
`find` rows, 1.6.0 the item finder's `findItems` / `itemAction`
commands, and 1.5.0 the combat kinds. 1.4.0 added item identity to action events — `iid` (per-run
item number), `fresh` (CE-spawned this run and never held) and `held` (ms in the
player's hierarchy before a drop) — and a private `message` command alongside
`broadcast` / `kick`. `batch.dropped` is now stored on the first row of the batch.
Two conventions from it are worth restating here because they shape the storage:

- **Events and inventories carry an `age`, not a timestamp.** The mod has no wall
  clock — `GetGame().GetTime()` counts from mission start — so the backend anchors
  every row to its own receive time. The age is capped (1 h) so a garbage value
  cannot back-date a row into the middle of an imported archive.
- **`(session, n)` is a dedup key.** The mod re-queues a batch it never saw
  acknowledged, so both writes are `INSERT OR IGNORE` against it. Without that, a
  dropped reply would invent a second pickup that never happened.

`/ingest/events`, `/ingest/inventory` and `/ingest/commands/ack` are the only routes
with a request-body cap (1 MB, 2 MB and 4 MB — a map-wide find is the first ack
sized by the server's whole item population). A `413` on the first two is safe in a
way it would not be on `/ingest/snapshot`: only snapshot success un-latches catalog
delivery, and the dedup key makes the mod's retry free. A refused ack is not
retried; its command's waiter times out and says so.

### Recorded history (profile-independent)

`server/history-store.js` tees `/ingest/*` into a `node:sqlite` database at
`server/.cache/history.db`. Read routes follow the house rule and never 5xx — they
answer `200 { available: false, reason }` so the tool can render its own empty state
for a feature that is merely switched off.

| Route | Methods | Purpose |
|---|---|---|
| `/api/history/stats` | GET | Volume, span, recorder health. Answers even when recording is off |
| `/api/history/online` | GET | Who the mod says is connected right now (no CF Tools needed) |
| `/api/history/players` | GET | Players with samples in `?from&to` |
| `/api/history/track` | GET | Decimated paths for `?ids=a,b`, `?max=` points each |
| `/api/history/at` | GET | One row per player nearest `?ts`, within `?tol` |
| `/api/history/area` | GET | Presence intervals inside `?x&z&radius` |
| `/api/history/actions` | GET | Action feed; filter by `?ids`, `?kinds`, or a circle |
| `/api/history/inventory` | GET | A player's snapshots, WITHOUT their trees; `?limit` (default 200, max 2000), `truncated` says if it bit |
| `/api/history/inventory/:id` | GET | One snapshot with its full tree, names resolved |
| `/api/history/capture` | POST | Ask the mod to snapshot a player's inventory now |
| `/api/history/rollback` | POST | Apply a stored loadout back onto a live player |
| `/api/history/flags` | GET | Loot-cycle flags (`?kind&minSeverity&includeCleared`) plus detector health |
| `/api/history/flags/:pid` | GET | One player's flag, the ladder, and what has fired |
| `/api/history/flags/:pid/clear` | POST | Dismiss a flag; the ladder resets |
| `/api/history/flags/:pid/enforce` | POST | Fire a ladder rung by hand (`{rung}`) |
| `/api/history/loot-cycle/policy` | GET, PUT | The ladder, cooldown, webhook and weight overrides |
| `/api/history/loot-cycle/preview` | GET | Score `?pid` over `?from&to` without touching stored flags |

#### Loot-cycle detector

"Loot cycling" is picking up loot you do not want so the spawn point frees up.
`server/loot-cycle.js` is a pure scorer over the action log in the same shape as
the stash report: it pairs every `drop`/`stash` with the `pickup` of the same item
(by the mod's per-run item id `iid`, falling back to classname FIFO on an older
mod), calls a pairing a *cycle* when the item was held under ten minutes and not
dropped at the player's own base, and scores named factors — quick cycles, fresh
CE loot discarded, peak rate, mass dumps, cycle ratio, drops where the pickup
happened, distinct classes — each with its evidence string. Home zones come from
the player's own `deploy`/`stash` history and the territories they belong to; a
burst of drops with no matching pickups reads as storage triage and halves the
score. A mod that sends no item identity produces a `silent` row scored 0.

Three rules keep a gear change from reading as cycling. An item closes at most
one cycle per player, and none at all if the first thing seen of it was that
player dropping it — it was theirs, and handling it again on the floor frees no
spawn point (`counts.rehandled`). A drop carrying an `iid` never pairs with a
pickup carrying a different one, so two bags of one class are two bags. And a
pickup whose `detail` names a container (ingest 1.8.0: an attachment off a gun on
the ground, something out of a crate or a dead infected) is not a cycle candidate
(`counts.fromContainer`). Finally the score is scaled by `confidence` =
cycles / `CONFIDENT_CYCLES` (10), capped at 1: with the default bands that puts a
notice at roughly five or six discarded items in the hour and a warning at eight
to ten, where two used to be enough for a notice.

`server/loot-cycle-runner.js` drives it every 30 s from a cursor over `action`,
persists per-player verdicts to `player_flag` with hysteresis (two evaluations to
raise a level, 15 points/hour of decay to drop one), and walks the ladder in
`server/.cache/loot-cycle.json`: automatic rungs fire on their own (default: a
notice at medium, a warning at high), manual rungs are buttons (default: kick and
temp ban at critical). Every rung writes an `enforcement` row and an action-log row
(`warned` / `kicked` / `banned`). The runner never escalates on a tick where the
mod reported dropped events, never skips a manual rung, and never messages a
player twice inside the cooldown. Player messages and kicks go through the mod's
command queue (`message`, `kick`) with CF Tools as the fallback; a temp ban is a
BattlEye `addBan` over the CF Tools raw-RCon route, keyed by the BE GUID derived in
`server/be-guid.js`. A Discord webhook, when set, gets an embed on every raise,
escalation and automatic rung.

Environment: `LOOT_CYCLE_CONFIG_FILE` (policy location) and `LOOTMASTER_PUBLIC_URL`
(base for the deep links in webhook embeds; defaults to `http://localhost:<PORT>`).

The two POSTs are action routes, not read routes: they change the game world, so
they return real status codes (`503` mod offline, `409` player offline / snapshot
truncated, `504` no ack in time). `/api/history/capture` returns `202` — the
snapshot itself arrives over `/ingest/inventory` on the mod's next flush, so the
caller re-reads the list rather than being handed a tree that does not exist yet.

**A rollback duplicates items**, and there is no way around it: the economy keeps no
record of where an item came from, so restoring a rifle the player has since traded
puts a second one into circulation. It is stated in the confirmation dialog, refused
outright for a snapshot whose capture was truncated (unless overridden), and written
back into the action log as `kind: 'rollback'`. Vitals are opt-in and omitted by
default — the commonest snapshot to restore is a death, whose recorded health is 0.

Environment:

| Variable | Default | Effect |
|---|---|---|
| `HISTORY_ENABLED` | on | `0` disables recording entirely |
| `HISTORY_DB_FILE` | `server/.cache/history.db` | Database location |
| `HISTORY_FULL_DAYS` | `7` | Positions kept at full 5 s fidelity |
| `HISTORY_THIN_DAYS` | `90` | Beyond this, positions/actions/inventories are deleted |
| `HISTORY_RECORD_AI` | off | `1` also records AI positions (40+ entities at 5 s) |
| `ROLLBACK_TIMEOUT_MS` | `20000` | How long a rollback waits for the mod's ack |

Positions are thinned to one sample per player per minute past `HISTORY_FULL_DAYS`;
actions and inventories are never thinned, only deleted, because "he picked it up at
04:12" has no coarser version that is still true. Rows imported from admin logs are
exempt from retention entirely — an archive is almost always older than the drop
cutoff, and unlike mod rows it cannot be re-recorded.

Retention runs 15 s after start and then hourly, never inline with a request.
`node:sqlite` is synchronous, so the pass is sliced: thinning walks the band an hour
at a time from a per-server watermark (`retention_state.thinned_to`), deletes by
primary key in chunks of 1000, and yields between ~25 ms slices. A steady-state pass
touches only the hour that has just aged past `HISTORY_FULL_DAYS`. The read routes
gate on `history.status()` (no queries); only `/api/history/stats` aggregates, and it
reports the pass through `retention.running` / `retention.last`.

Requires Node 22.5+ for `node:sqlite`. On an older Node, recording reports itself as
unavailable through `/api/history/stats` and nothing else changes.

**Trust boundary.** `/ingest/*` is unauthenticated and profile-independent, as it has
always been — this adds durable storage and an inventory-rewriting command behind
it. Bind the backend where only the game server can reach it. The `srv` column on
every table is the hedge against two game servers pointing at one Lootmaster.

## Notes & caveats

- **`/api/addons/*`** (`GET .../files`, `GET|PUT .../file/:name`) is a generic per-addon JSON accessor: it lists/reads/writes top-level `.json` files in the addon's `profiles/<folder>` directory (resolved from the addon's `profile`-type probe). The endpoint is functional, but its only frontend consumer (`AddonEditorModal`) is currently not wired up — it is mounted with mismatched props and has no navigation entry, so the feature is unreachable from the UI. Deerisle diving loot uses the dedicated `/api/deerisle/diving-loot` route.
- The whole request handler is wrapped in a try/catch that returns `500 {"error":"Internal Server Error"}` on any unhandled failure.
