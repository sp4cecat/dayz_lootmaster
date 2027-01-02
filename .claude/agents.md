# Lootmaster Project Agents

Project-specific sub-agents for the Lootmaster DayZ server management dashboard.
Agent definitions live in `.claude/agents/`. Invoke via the Agent tool with the name below.

## lootmaster-frontend
**File**: `.claude/agents/lootmaster-frontend.md`
**Use for**: React component authoring, Untitled UI patterns, Tailwind styling, Hierarchical Editor (dnd-kit), TypeScript prop interfaces, dark-mode correctness, Live Server views (`src/components/live/*` — lucide map markers, contextual GameLabs action panel, live-data hooks), Player History tool (`src/components/history/*` — action feed, loadouts, loot-cycle flags rail, policy modal).
**Skip when**: the task is about server-side logic, XML parsing utilities, or DayZ economy domain rules.

## lootmaster-backend
**File**: `.claude/agents/lootmaster-backend.md`
**Use for**: `server/index.js` changes, profile/mission file I/O, IndexedDB schema (`src/utils/idb.js`), XML serialisation (`src/utils/xml.ts`), API endpoint design, change-log audit trail, CF Tools Cloud proxy (`server/cftools-{config,client,service}.js`, `/api/cftools/*` routes, TTL caching, degradation reasons), companion-mod ingest + `node:sqlite` history store (`server/history-store.js`, `/ingest/*`, `/api/history/*`), loot-cycle detector and ladder (`server/loot-cycle{,-runner,-config,-webhook}.js`, `server/be-guid.js`), server-to-server sync (`server/sync-{rules,scan,export,pull,config}.js`, `/api/sync/*`, `tools/sync-from-live.mjs`).
**Skip when**: the task is about React rendering or DayZ config semantics.

## lootmaster-dayz
**File**: `.claude/agents/lootmaster-dayz.md`
**Use for**: DayZ CLE domain questions — types.xml schema, cfgeconomycore.xml structure, spawnable types resolution hierarchy, Expansion Mod integration (market, airdrops, traders), cfglimitsdefinition.xml validation rules, vanilla override protection logic, CF Tools/GameLabs wire semantics (what the mods report, MapIcons.json renaming, covered vehicles, wreck taxonomy, action contexts), the spacecat mod's action log (zone classification, item identity `iid`/`fresh`/`held`), what loot cycling looks like and its false positives.
**Skip when**: you need implementation code — this agent analyses and specifies; it routes coding tasks to the other two.

## lootmaster-expansion-airdrops
**File**: `.claude/agents/lootmaster-expansion-airdrops.md`
**Use for**: how DayZ-Expansion airdrops actually spawn loot — the `ExpansionLootSpawner` algorithm (`SpawnLoot`/`AddItem`/`Spawn`), **Variants (weighted select-one substitution) vs Attachments (independent additive rolls)**, the authoritative settings v8 / mission v3 / container schema, and how Lootmaster's `LoadoutNode` tree maps to Expansion loot on export (`loadoutToExpansionAirdrop`). Deep specialisation of the airdrop slice of `lootmaster-dayz`.
**Skip when**: the question is general CLE (use `lootmaster-dayz`) or you need the code written (routes to the coder agents).

---

## Decision guide

| I need to… | Use |
|------------|-----|
| Build or fix a React component | `lootmaster-frontend` |
| Add or change a UI interaction / layout | `lootmaster-frontend` |
| Work on the dnd-kit hierarchical tree | `lootmaster-frontend` |
| Modify the Node.js server or its routes | `lootmaster-backend` |
| Change XML parsing or generation logic | `lootmaster-backend` |
| Work with IndexedDB or persistence | `lootmaster-backend` |
| Understand how a DayZ config field works | `lootmaster-dayz` |
| Debug why a types.xml value behaves unexpectedly | `lootmaster-dayz` |
| Understand how airdrop Variants / Attachments spawn, or the airdrop JSON schema | `lootmaster-expansion-airdrops` |
| Spec how `LoadoutNode` should map to Expansion airdrop loot | `lootmaster-expansion-airdrops` (spec) → then a coder |
| Add support for a new DayZ map or add-on | `lootmaster-dayz` (spec) → then appropriate coder |
| Change the CF Tools proxy, caching, or add a Data API endpoint | `lootmaster-backend` |
| Live map markers, icon mappings, contextual action panel, live hooks | `lootmaster-frontend` |
| What GameLabs/CF Tools actually report, or why a live-map classname looks odd | `lootmaster-dayz` |
| Tune loot-cycle scoring, the ladder, flags/enforcement storage, or the runner | `lootmaster-backend` |
| Flags rail, policy modal, history hooks/types, live-map flag badges | `lootmaster-frontend` |
| Whether a behaviour is loot cycling, why a flag is a false positive, what the mod can/cannot see | `lootmaster-dayz` |
| Change what "Sync from live" copies, skips or treats as persistence (`server/sync-rules.js`), or how an apply is made safe | `lootmaster-backend` |
| The Sync from live screen (`src/components/SyncFromLiveView.tsx`) | `lootmaster-frontend` |
