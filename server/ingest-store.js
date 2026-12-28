/**
 * In-memory receiver store for the DayZ companion mod's *direct* ingest.
 *
 * Previously the mod pushed to a standalone service (spacecat API on :8787) and
 * this backend proxied to it. Now the mod POSTs snapshots/catalog straight to
 * this backend's `/ingest/*` routes (see openapi-ingest.json) and this module
 * holds the live state — no external API in the loop.
 *
 * The mod is an outbound HTTP *client*: it PUSHES a full snapshot every few
 * seconds and POLLS a command queue. So there are no deltas (each snapshot
 * replaces the last) and commands flow Node -> mod via `takePendingCommands`.
 *
 * Persistence: the catalog (config-derived; only changes on a mod rebuild) is
 * written to disk so a backend restart keeps displayName/attachment data — the
 * mod latches catalog delivery after one success and won't resend just because
 * we bounced. Snapshots are live/ephemeral and are intentionally NOT persisted
 * (modConnected reflects a fresh push, not a stale cache).
 */

import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));

// How long since the last mod push before we report it as disconnected.
// eslint-disable-next-line no-undef
const MOD_STALE_MS = Number(process.env.DAYZ_MOD_STALE_MS || 15000);

// eslint-disable-next-line no-undef
const CATALOG_CACHE_FILE = process.env.DAYZ_CATALOG_CACHE
    // eslint-disable-next-line no-undef
    ? resolve(process.env.DAYZ_CATALOG_CACHE)
    : resolve(join(__dirname, '.cache', 'ingest-catalog.json'));

// Never touch the on-disk cache from a test runner: setCatalog() is called with
// fixture data in unit tests, and persisting it would clobber the real catalog the
// dev/prod backend loads at startup. Detect Vitest (VITEST / NODE_ENV=test).
// eslint-disable-next-line no-undef
const PERSIST_DISABLED = !!process.env.VITEST || process.env.NODE_ENV === 'test';

let snapshot = null;   // latest live state pushed by the mod
let snapshotAt = 0;    // ms epoch of last snapshot
let catalog = null;    // { [name]: TypeDetail } — displayName / slots / etc.
let catalogAt = 0;

let commandSeq = 0;
const commands = new Map(); // id -> { id, type, args, status, result, createdAt, sentAt, ackedAt }

const now = () => Date.now();

// ---- persistence (catalog only) ----

let saveTimer = null;
function persistCatalog() {
    // Guard: under a test runner, fixture catalogs must not overwrite the real cache.
    if (PERSIST_DISABLED) return;
    // Debounce: a burst of chunk POSTs collapses into a single disk write.
    if (saveTimer) return;
    saveTimer = setTimeout(async () => {
        saveTimer = null;
        // Atomic write (temp + rename) so a crash mid-write can't leave a truncated
        // ingest-catalog.json that loadPersistedCatalog would then fail to parse.
        // eslint-disable-next-line no-undef
        const tmp = `${CATALOG_CACHE_FILE}.tmp-${process.pid}-${crypto.randomUUID()}`;
        try {
            await mkdir(dirname(CATALOG_CACHE_FILE), { recursive: true });
            await writeFile(tmp, JSON.stringify({ at: catalogAt, catalog }), 'utf8');
            await rename(tmp, CATALOG_CACHE_FILE);
        } catch {
            try { await rm(tmp, { force: true }); } catch { /* ignore */ }
            /* best-effort cache; failures are non-fatal */
        }
    }, 500);
}

/** Load any persisted catalog into memory. Call once at startup. */
export async function loadPersistedCatalog() {
    if (catalog) return;
    try {
        const parsed = JSON.parse(await readFile(CATALOG_CACHE_FILE, 'utf8'));
        if (parsed && parsed.catalog && typeof parsed.catalog === 'object') {
            catalog = parsed.catalog;
            catalogAt = parsed.at || now();
        }
    } catch { /* nothing cached yet */ }
}

// ---- snapshot (live state) ----

export function setSnapshot(data) {
    snapshot = data || {};
    snapshotAt = now();
}

export function getSnapshot() {
    return { data: snapshot, at: snapshotAt };
}

// ---- catalog (config-derived type metadata) ----

export function setCatalog(data) {
    // The mod pushes the catalog in chunks, so MERGE by default; a truthy
    // `reset` flag (first chunk of a fresh export) clears first. Accepts three
    // shapes: { items: [{name,...}] } (mod), { types: {name:{...}} }, or a bare
    // map keyed by type name.
    let incoming = {};
    if (data && Array.isArray(data.items)) {
        for (const item of data.items) {
            if (item && item.name) incoming[item.name] = item;
        }
    } else {
        incoming = data && data.types ? data.types : (data || {});
    }
    // Drop deprecated "$UNT$" (untranslated) markers — not available in-game.
    // The mod filters these at export; this guards against an older mod build.
    for (const k of Object.keys(incoming)) {
        const dn = incoming[k] && incoming[k].displayName;
        if (dn && String(dn).startsWith('$UNT$')) delete incoming[k];
    }
    if (!catalog || (data && data.reset)) catalog = {};
    Object.assign(catalog, incoming);
    catalogAt = now();
    persistCatalog();
}

export function getCatalog() {
    return { types: catalog || {}, at: catalogAt };
}

export function getTypeDetail(name) {
    if (!catalog) return null;
    return catalog[name] || null;
}

// Reverse index: attachment-slot name -> [items whose inventorySlot[] includes it].
// Answers "what items fit this slot". Memoized against catalogAt (the catalog
// arrives in chunks, so recomputing per-chunk would be wasteful).
let attachIndex = null;
let attachIndexAt = -1;

function buildAttachIndex() {
    if (attachIndex && attachIndexAt === catalogAt) return attachIndex;
    const idx = {};
    if (catalog) {
        for (const name of Object.keys(catalog)) {
            const item = catalog[name];
            const slots = item && item.inventorySlot;
            if (!Array.isArray(slots)) continue;
            for (const slot of slots) {
                // Slot names are case-insensitive in the engine but config casing
                // is inconsistent (an AK exposes "WeaponHandguardAK" while the
                // handguard's inventorySlot is "weaponHandguardAK"). Key on
                // lowercase so the join matches.
                const key = String(slot).toLowerCase();
                (idx[key] || (idx[key] = [])).push({ name, displayName: item.displayName || null });
            }
        }
    }
    attachIndex = idx;
    attachIndexAt = catalogAt;
    return idx;
}

// For an object, resolve "what can attach to it": for each slot the object
// exposes (its attachments[]), the items that fit that slot. Returns null if the
// object isn't in the catalog yet.
export function getCompatibleAttachments(name) {
    const item = catalog && catalog[name];
    if (!item) return null;
    const slots = Array.isArray(item.attachments) ? item.attachments : [];
    const idx = buildAttachIndex();
    const bySlot = {};
    let total = 0;
    for (const slot of slots) {
        const items = (idx[String(slot).toLowerCase()] || []).slice().sort((a, b) =>
            (a.displayName || a.name).localeCompare(b.displayName || b.name));
        bySlot[slot] = items; // keep the object's original slot casing as the key
        total += items.length;
    }
    return { slots, itemCount: total, bySlot };
}

// Items that occupy a given attachment slot (case-insensitive), sorted by label. Answers
// "what fits this slot" directly — used to restrict a slot-scoped pool (e.g. a random loot
// preset designated for weaponButtstockAK) to the items that belong in it. [] when unknown.
export function getItemsForSlot(slot) {
    if (!slot) return [];
    const idx = buildAttachIndex();
    const items = idx[String(slot).toLowerCase()] || [];
    return items.slice().sort((a, b) =>
        (a.displayName || a.name).localeCompare(b.displayName || b.name));
}

// The vocabulary of attachment slots that some item can occupy (union of every item's
// inventorySlot[]), each with a member count. Preserves the first-seen original casing
// (engine slot casing is inconsistent). Memoized against catalogAt. Used to populate the
// slot picker where a pool designates the slot it accepts.
let slotVocab = null;
let slotVocabAt = -1;
export function listOccupiableSlots() {
    if (slotVocab && slotVocabAt === catalogAt) return slotVocab;
    const byKey = new Map(); // lowercased slot -> { slot, count }
    if (catalog) {
        for (const name of Object.keys(catalog)) {
            const slots = catalog[name] && catalog[name].inventorySlot;
            if (!Array.isArray(slots)) continue;
            for (const slot of slots) {
                const key = String(slot).toLowerCase();
                const existing = byKey.get(key);
                if (existing) existing.count += 1;
                else byKey.set(key, { slot: String(slot), count: 1 });
            }
        }
    }
    slotVocab = Array.from(byKey.values()).sort((a, b) => a.slot.localeCompare(b.slot));
    slotVocabAt = catalogAt;
    return slotVocab;
}

// Reverse index: attachment-slot name -> [objects that EXPOSE it in attachments[]].
// The mirror of attachIndex; answers "which objects have this slot".
let exposeIndex = null;
let exposeIndexAt = -1;

function buildExposeIndex() {
    if (exposeIndex && exposeIndexAt === catalogAt) return exposeIndex;
    const idx = {};
    if (catalog) {
        for (const name of Object.keys(catalog)) {
            const item = catalog[name];
            const slots = item && item.attachments;
            if (!Array.isArray(slots)) continue;
            for (const slot of slots) {
                const key = String(slot).toLowerCase();
                (idx[key] || (idx[key] = [])).push({ name, displayName: item.displayName || null });
            }
        }
    }
    exposeIndex = idx;
    exposeIndexAt = catalogAt;
    return idx;
}

// Inverse of getCompatibleAttachments: for an ITEM, resolve "which objects accept
// it" — for each slot the item occupies (its inventorySlot[]), the objects that
// expose that slot. Returns null if the item isn't in the catalog yet.
export function getObjectsAcceptingItem(name) {
    const item = catalog && catalog[name];
    if (!item) return null;
    const slots = Array.isArray(item.inventorySlot) ? item.inventorySlot : [];
    const idx = buildExposeIndex();
    const bySlot = {};
    let total = 0;
    for (const slot of slots) {
        const objs = (idx[String(slot).toLowerCase()] || []).slice().sort((a, b) =>
            (a.displayName || a.name).localeCompare(b.displayName || b.name));
        bySlot[slot] = objs;
        total += objs.length;
    }
    return { slots, objectCount: total, bySlot };
}

export function modConnected() {
    return snapshotAt > 0 && now() - snapshotAt <= MOD_STALE_MS;
}

// ---- command queue (Node -> mod, since the mod's RestApi is outbound-only) ----

// The mod pushes commands and polls, but acked commands otherwise live forever in
// `commands`, so a long-running server leaks memory and takePendingCommands scans a
// growing map. Evict completed commands past a TTL, with a hard size cap as a backstop.
// eslint-disable-next-line no-undef
const COMMAND_TTL_MS = Number(process.env.DAYZ_COMMAND_TTL_MS || 5 * 60 * 1000);
const COMMAND_MAX = 1000;

// A command that was handed to the mod and never acknowledged. Nothing is waiting on
// it any more (the longest HTTP waiter gives up after 20 s) and nothing will ever
// complete it, so without an age limit every lost ack is a permanent entry. Generous
// on purpose: a late ack for an evicted command is answered 404, and an hour is far
// beyond any round trip the mod can still be in the middle of.
// eslint-disable-next-line no-undef
const COMMAND_ORPHAN_MS = Number(process.env.DAYZ_COMMAND_ORPHAN_MS || 60 * 60 * 1000);

/** The result an undelivered command is completed with once its time has passed. */
export const COMMAND_EXPIRED = 'expired';

// Complete a pending command whose delivery window has closed, so it can never be
// handed to the mod. Returns true when the command is (now) expired.
//
// `ackedAt` is set to the expiry instant rather than to "now": the command stopped
// being deliverable at that moment whether or not anything was looking, and eviction
// is measured from it.
function expireIfDue(cmd, at = now()) {
    if (cmd.status !== 'pending' || !cmd.expiresAt || at < cmd.expiresAt) return false;
    cmd.status = 'done';
    cmd.result = COMMAND_EXPIRED;
    cmd.ackedAt = cmd.expiresAt;
    return true;
}

function pruneCommands() {
    const at = now();
    const cutoff = at - COMMAND_TTL_MS;
    const orphanCutoff = at - COMMAND_ORPHAN_MS;
    for (const [id, cmd] of commands) {
        // An expired command is completed here first, then ages out by the same
        // rule as any other finished one — it is NOT deleted the instant it expires,
        // because its HTTP waiter may still be polling and has to be able to read
        // "expired" rather than find nothing and report an ambiguous timeout.
        expireIfDue(cmd, at);
        if (cmd.status === 'done' && cmd.ackedAt && cmd.ackedAt < cutoff) {
            commands.delete(id);
        } else if (cmd.status === 'sent' && cmd.sentAt && cmd.sentAt < orphanCutoff) {
            commands.delete(id);
        }
    }
    if (commands.size > COMMAND_MAX) {
        // Drop the oldest completed commands first until back under the cap.
        const done = [...commands.values()]
            .filter(c => c.status === 'done')
            .sort((a, b) => a.createdAt - b.createdAt);
        for (const c of done) {
            if (commands.size <= COMMAND_MAX) break;
            commands.delete(c.id);
        }
    }
}

/**
 * Queue a command for the mod's next poll.
 *
 * `opts.ttlMs` bounds how long the command stays deliverable. Without it a command
 * waits for the mod indefinitely — which is what the original callers rely on, and
 * also means one whose HTTP waiter has long since timed out still fires when the mod
 * reconnects. That is tolerable for a broadcast and is not for a bulk delete, so any
 * command that changes the world on an operator's say-so should pass a ttl: past it
 * the command is completed as `'expired'` and never reaches the game.
 */
export function enqueueCommand(type, args, opts) {
    pruneCommands();
    const id = ++commandSeq;
    const createdAt = now();
    const ttlMs = Number(opts && opts.ttlMs);
    const cmd = {
        id,
        type,
        args: args || {},
        status: 'pending',
        result: null,
        createdAt,
        // 0 = never expires (the pre-ttl behaviour every existing caller gets).
        expiresAt: Number.isFinite(ttlMs) && ttlMs > 0 ? createdAt + ttlMs : 0,
        sentAt: 0,
        ackedAt: 0,
    };
    commands.set(id, cmd);
    return cmd;
}

// Returns pending commands and marks them sent. The mod calls this on its poll.
// A command past its expiry is completed as 'expired' instead of being returned:
// the operator who asked for it was told long ago that it did not happen.
export function takePendingCommands() {
    const pending = [];
    const at = now();
    for (const cmd of commands.values()) {
        if (cmd.status !== 'pending') continue;
        if (expireIfDue(cmd, at)) continue;
        cmd.status = 'sent';
        cmd.sentAt = at;
        pending.push({ id: cmd.id, type: cmd.type, args: cmd.args });
    }
    return pending;
}

export function ackCommand(id, result) {
    const cmd = commands.get(Number(id));
    if (!cmd) return false;
    cmd.status = 'done';
    cmd.result = result === undefined ? null : result;
    cmd.ackedAt = now();
    return true;
}

// Reading a command applies its expiry too, so a waiter polling this sees
// done/'expired' the moment the window closes instead of only after the mod's next
// poll — which, when the mod is gone, never comes.
export function getCommand(id) {
    const cmd = commands.get(Number(id));
    if (!cmd) return null;
    expireIfDue(cmd);
    return cmd;
}

/**
 * Withdraw a command that has not been handed to the mod yet. Returns true when it
 * was still pending — i.e. it is now guaranteed never to run — and false when it had
 * already been sent (or is unknown), in which case its outcome is simply not known.
 *
 * This is what lets a timed-out action route tell "the mod never saw it" from "the
 * mod has it and has not answered": the two deserve very different error messages.
 */
export function cancelCommand(id) {
    const cmd = commands.get(Number(id));
    if (!cmd || cmd.status !== 'pending') return false;
    cmd.status = 'done';
    cmd.result = COMMAND_EXPIRED;
    cmd.ackedAt = now();
    return true;
}

/** Test seam: the queue is a module singleton, so cases must be able to empty it. */
export function _resetCommandsForTest() {
    commands.clear();
    commandSeq = 0;
}

export function listCommands() {
    return [...commands.values()];
}
