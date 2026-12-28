/**
 * Map-wide item finder — the pure half.
 *
 * The companion mod (ingest 1.6.0) keeps an index of every live item by classname
 * and answers two commands: `findItems` (where is every X) and `itemAction` (reset
 * the lifetime of / repair / delete / expire / set the condition of a chosen set).
 * This module is everything between the HTTP route and the command queue that can
 * be reasoned about without either: parsing the request, collapsing the mod's wire
 * format into the shape the Item finder screen consumes, and reducing an action ack to counts.
 * Ingest 1.7.0 adds what each found item carries: its attachments and its cargo.
 *
 * No I/O and no clock — `receivedAt` is passed in — so every rule here is pinned by
 * tests/server/item-finder.test.js without a server, a mod or a fake timer.
 *
 * Two rules run through all of it:
 *
 *   1. A sentinel is never a reading. The mod cannot omit a field per row (see
 *      mod-wire.js), so "no quantity", "not on a player" and "lifetime does not
 *      apply" all arrive as -1 or "". Every one collapses to null here, once.
 *   2. Missing data never becomes a claim. A row that cannot be identified or
 *      placed is dropped rather than drawn somewhere plausible, and an item the
 *      mod's ack says nothing about is reported as not done rather than assumed
 *      done — these results drive a bulk delete.
 */

import { num, modStat, modStr, normPosition } from './mod-wire.js';

/** Actions the mod implements, by their wire names. */
export const ITEM_ACTIONS = ['resetLifetime', 'repair', 'delete', 'expire', 'setHealthLevel'];

/**
 * Classes per search. Two because the map draws each searched class in its own
 * colour and the palette that does not collide with the existing layers has two.
 */
export const MAX_FIND_CLASSES = 2;

/** Targets per action — the mod's own `itemActionMax` default. */
export const MAX_ACTION_TARGETS = 500;

/** `expire`: seconds until despawn. Floor so a mis-click is still catchable. */
export const EXPIRE_DEFAULT_SECONDS = 60;
export const EXPIRE_MIN_SECONDS = 10;
export const EXPIRE_MAX_SECONDS = 86400;

/**
 * What a found item carries (ingest 1.7.0): the mod lists at most this many of its
 * direct attachments and of the items directly in its cargo, and sends the full
 * count beside each list. The same caps are applied here, so a mod that sends more
 * cannot grow a row past them.
 */
export const MAX_FOUND_ATTACHMENTS = 12;
export const MAX_FOUND_CARGO = 5;

/** healthLevel 0..4, in the engine's order. */
export const DAMAGE_STATES = ['pristine', 'worn', 'damaged', 'badly_damaged', 'ruined'];

const WHERE = new Set(['ground', 'cargo', 'attachment', 'hands']);
const ROOT_KINDS = new Set(['self', 'container', 'vehicle', 'player']);
const ACTION_STATUSES = new Set(['ok', 'missing', 'skipped', 'failed']);

/**
 * How the entity came to exist this run. 0 (created by a script: an admin tool, a
 * trader, a crafting result) is also the mod's default when neither of its other
 * hooks fired, so anything unrecognised maps there too — it is the value that
 * claims least.
 */
const ORIGINS = new Map([
    [1, 'ce'],          // spawned by the Central Economy during this run
    [2, 'storage'],     // loaded from world persistence at server startup
    [3, 'character'],   // loaded from persistence later in the run: a character's
                        // inventory arriving with its player at login
]);

/**
 * A config classname is an identifier. Enforcing that here keeps a hand-typed query
 * from reaching the mod as a search key, and — because the audit row is a `key=value;`
 * list — keeps a classname from being able to forge a field in it.
 */
const CLASSNAME_RE = /^[A-Za-z0-9_]{1,128}$/;

/** Enforce ints are 32-bit; an iid beyond that cannot have come from the mod. */
const INT32_MAX = 2147483647;

const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

const positiveInt = (v) => (Number.isInteger(v) && v > 0 && v <= INT32_MAX ? v : null);

// Enforce's JsonSerializer writes a bool as 1/0; accept a real boolean too.
const modBool = (v) => v === 1 || v === true;

/**
 * A count of things: a whole number from 0 up. The -1 sentinel, an absent member
 * (a 1.6.0 mod) and anything that is not a count at all collapse to null.
 */
const modCount = (v) => {
    const n = modStat(v);
    return n !== null && Number.isInteger(n) && n <= INT32_MAX ? n : null;
};

/**
 * The classnames in the first `max` entries of a list the mod sent. Anything that
 * is not a classname is dropped rather than repaired — a truncated name is a class
 * that does not exist — and the count sent beside the list still accounts for it.
 */
function classList(v, max) {
    if (!Array.isArray(v)) return [];
    const out = [];
    for (const entry of v.slice(0, max)) {
        const cls = modStr(entry);
        if (cls && CLASSNAME_RE.test(cls)) out.push(cls);
    }
    return out;
}

/**
 * De-duplicate classnames case-insensitively, keeping the first spelling seen.
 * The engine resolves class names without regard to case, so `AKM` and `akm` are
 * one search, not two.
 */
function distinctClasses(list) {
    const seen = new Set();
    const out = [];
    for (const cls of list) {
        const key = cls.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(cls);
    }
    return out;
}

/**
 * Parse `?cls=A&cls=B` into the classes to search for.
 *
 * @param {URLSearchParams} searchParams
 * @returns {{ ok: true, classes: string[] } | { ok: false, error: string }}
 */
export function parseFindQuery(searchParams) {
    const raw = searchParams && typeof searchParams.getAll === 'function'
        ? searchParams.getAll('cls')
        : [];
    const classes = distinctClasses(raw.map(v => String(v).trim()).filter(Boolean));
    if (!classes.length) {
        return { ok: false, error: 'At least one cls query parameter is required.' };
    }
    if (classes.length > MAX_FIND_CLASSES) {
        return { ok: false, error: `At most ${MAX_FIND_CLASSES} classes can be searched at once.` };
    }
    const bad = classes.find(c => !CLASSNAME_RE.test(c));
    if (bad !== undefined) {
        return { ok: false, error: `"${bad.slice(0, 64)}" is not a valid classname.` };
    }
    return { ok: true, classes };
}

/**
 * What kind of answer a `findItems` ack is, before anything is read out of it.
 *
 *   'ok'           an index answer; hand it to normalizeFindResult
 *   'unsupported'  a mod older than 1.6.0, which acks any command it does not
 *                  know with the bare string "ignored"
 *   'disabled'     the mod has the item index switched off
 *   'expired'      our own queue withdrew the command before the mod polled
 *   'bad_response' none of the above — never guessed into one of them
 */
export function classifyFindAck(raw) {
    if (typeof raw === 'string') {
        if (raw === 'ignored') return 'unsupported';
        if (raw === 'disabled') return 'disabled';
        if (raw === 'expired') return 'expired';
        return 'bad_response';
    }
    if (!isPlainObject(raw)) return 'bad_response';
    const result = modStr(raw.result);
    if (result === 'disabled') return 'disabled';
    if (result === null || result === 'ok') return 'ok';
    return 'bad_response';
}

/**
 * Collapse the mod's `find` ack into the response for GET /api/items/find.
 *
 * `receivedAt` (ms epoch) is the moment the answer arrived. Every duration on the
 * wire is relative to the mod's "now" — it has no wall clock — so this is the only
 * anchor there is: `expiresAt`, `bornAt` and `serverStartedAt` are all offsets from
 * it. Loopback latency is the error, and it is far below the one-second resolution
 * of the durations themselves.
 *
 * `requested` is the class list the caller asked for. When given, `classes` comes
 * back in that order and spelling and every item's `cls` is rewritten to match, so
 * a consumer can join item -> class -> its own request with plain string equality
 * even if the mod echoes the names lowercased. Without it the mod's echo is used.
 *
 * Returns null when the ack is unusable as a whole (no session: item ids are only
 * unique within one, and an action against a session-less id could never be
 * checked for staleness).
 *
 * @param {object} rawFind
 * @param {number} receivedAt
 * @param {(cls: string) => (string|null|undefined)} [displayNameOf]
 * @param {string[]} [requested]
 */
export function normalizeFindResult(rawFind, receivedAt, displayNameOf, requested) {
    if (!isPlainObject(rawFind)) return null;
    const session = modStr(rawFind.session);
    const at = num(receivedAt);
    if (!session || at === null) return null;

    const uptime = modStat(rawFind.uptime);
    const echoed = (Array.isArray(rawFind.classes) ? rawFind.classes : []).map(modStr);
    const totals = Array.isArray(rawFind.totals) ? rawFind.totals : [];

    // totals[] is parallel to the mod's echo of classes[], not to our request, so
    // key it by name before re-ordering anything.
    const totalByClass = new Map();
    echoed.forEach((cls, i) => {
        if (cls && !totalByClass.has(cls.toLowerCase())) {
            totalByClass.set(cls.toLowerCase(), modStat(totals[i]));
        }
    });

    const wanted = Array.isArray(requested) && requested.length
        ? requested.map(modStr).filter(Boolean)
        : echoed.filter(Boolean);

    const lookup = (cls) => {
        if (typeof displayNameOf !== 'function') return null;
        return modStr(displayNameOf(cls));
    };

    const slots = new Map(); // lowercased class -> running tally for that class
    for (const cls of distinctClasses(wanted)) {
        slots.set(cls.toLowerCase(), {
            cls,
            total: totalByClass.get(cls.toLowerCase()) ?? null,
            shown: 0,
            displayName: lookup(cls),
        });
    }

    const items = [];
    const seen = new Set();
    for (const raw of Array.isArray(rawFind.items) ? rawFind.items : []) {
        if (!isPlainObject(raw)) continue;

        // No iid: nothing an action could address, and no stable key to select by.
        const iid = positiveInt(raw.iid);
        if (iid === null || seen.has(iid)) continue;

        // A class nobody asked for has no colour, no count and no legend entry.
        const rawCls = modStr(raw.cls);
        const slot = rawCls ? slots.get(rawCls.toLowerCase()) : null;
        if (!slot) continue;

        // No position: it cannot be placed, and "somewhere" is not a marker.
        const pos = normPosition(raw.pos);
        if (!pos) continue;

        // `where` and `rootKind` decide what the operator is told they are about to
        // delete ("on the ground" vs "in a player's backpack"). A value this build
        // does not know is not safely describable as any of the ones it does.
        const where = modStr(raw.where);
        const rootKind = modStr(raw.rootKind);
        if (!WHERE.has(where) || !ROOT_KINDS.has(rootKind)) continue;

        seen.add(iid);
        slot.shown += 1;
        // The catalog is keyed by exact config spelling; if the request's spelling
        // missed, the game's own is the one that will hit.
        if (slot.displayName === null && rawCls !== slot.cls) slot.displayName = lookup(rawCls);

        const health01 = modStat(raw.health01);
        const healthLevel = Number.isInteger(raw.healthLevel) && raw.healthLevel >= 0 && raw.healthLevel <= 4
            ? raw.healthLevel
            : null;

        // `life` is the hierarchy ROOT's remaining CE lifetime — the thing that
        // actually governs despawn — and is -1 where the CE does not own the clock
        // (an item carried by a player does not tick down at all).
        const lifetime = modStat(raw.life);
        const lifetimeMax = modStat(raw.lifeMax);
        const bornAge = modStat(raw.bornAge);
        const refreshedAgo = lifetime !== null && lifetimeMax !== null ? lifetimeMax - lifetime : null;

        // What the item itself carries (1.7.0; a 1.6.0 mod sends none of this). The
        // lists are capped samples and the counts are the totals, so a count is
        // never allowed below the list it sits beside.
        const attachments = classList(raw.att, MAX_FOUND_ATTACHMENTS);
        const attachmentCount = Math.max(modCount(raw.attCount) ?? 0, attachments.length);

        // `cargoCount` is also the only word on whether the item is a container at
        // all: -1 is "no cargo space", 0 an empty container. Without a count there
        // is no container to describe, so a list that arrives beside a -1 (or
        // beside nothing) is not reported as the contents of one.
        const cargoTotal = modCount(raw.cargoCount);
        const cargo = cargoTotal === null ? [] : classList(raw.cargo, MAX_FOUND_CARGO);
        const cargoCount = cargoTotal === null ? null : Math.max(cargoTotal, cargo.length);

        items.push({
            id: `${session}:${iid}`,
            iid,
            cls: slot.cls,
            displayName: null, // filled in below, once every spelling has been tried
            pos,
            where,
            rootKind,
            rootCls: rootKind === 'self' ? null : modStr(raw.rootCls),
            // Both stay null for a holder with no identity — an AI or a body is
            // still rootKind 'player', it just has nobody to name.
            holderId: modStr(raw.holderId),
            holderName: modStr(raw.holderName),
            health01: health01 === null ? null : Math.min(1, health01),
            healthLevel,
            damageState: healthLevel === null ? 'unknown' : DAMAGE_STATES[healthLevel],
            quantity: modStat(raw.quantity),
            quantityMax: modStat(raw.quantityMax),
            lifetime,
            lifetimeMax,
            expiresAt: lifetime === null ? null : at + Math.round(lifetime * 1000),
            origin: ORIGINS.get(raw.origin) || 'script',
            // "Instantiated this run", for every origin: for 'storage' that is about
            // when the server started, for 'character' when the player logged in.
            // Neither is when the item first entered the world — nothing records that
            // across a restart — which is why lifetimeRefreshedAgo exists.
            bornAt: bornAge === null ? null : at - Math.round(bornAge * 1000),
            // How long ago the lifetime was last at its maximum. Negative means the
            // remaining lifetime exceeds the configured one (a flag-refreshed base
            // item), where "refreshed N ago" has no meaning.
            lifetimeRefreshedAgo: refreshedAgo !== null && refreshedAgo >= 0 ? refreshedAgo : null,
            fresh: modBool(raw.fresh),
            // Classnames as the game spells them, direct children only: an
            // attachment's own attachments and a nested bag's contents are not here.
            attachments,
            attachmentCount,
            cargo,
            // null: not a container, or a mod too old to say. Never a zero.
            cargoCount,
        });
    }

    // A name resolved from a later row's spelling belongs on the earlier rows too.
    for (const it of items) it.displayName = slots.get(it.cls.toLowerCase()).displayName;

    const classes = [...slots.values()].map(({ cls, total, shown }) => {
        // A total below what was shown, or none at all, is not a count we can
        // report; `shown` is the floor we can vouch for.
        const known = total === null ? shown : Math.max(total, shown);
        return { cls, total: known, shown, truncated: known > shown };
    });

    return {
        session,
        at,
        serverStartedAt: uptime === null ? null : at - Math.round(uptime * 1000),
        classes,
        items,
    };
}

/**
 * Validate a POST /api/items/action body and flatten it into the mod's argument
 * shape. The mod reads flat fields and primitive arrays only (Enforce's
 * JsonSerializer silently drops nested objects on read), so `targets: [{cls, iid}]`
 * becomes `classes[]` + `iids[]`: the classes say which index buckets to look in,
 * the iids which objects.
 *
 * Every argument is always present in the result, relevant or not, for the same
 * reason — an absent member reads as the type's default on the Enforce side, and a
 * `level` that silently became 0 (pristine) is not a default anyone chose.
 *
 * @returns {{ ok: false, error: string }
 *   | { ok: true, args: { action: string, session: string, classes: string[], iids: number[], level: number, seconds: number } }}
 */
export function validateActionRequest(body) {
    const fail = (error) => ({ ok: false, error });
    if (!isPlainObject(body)) return fail('A JSON object body is required.');

    const { action } = body;
    if (typeof action !== 'string' || !ITEM_ACTIONS.includes(action)) {
        return fail(`action must be one of: ${ITEM_ACTIONS.join(', ')}.`);
    }

    // The session is what makes an iid mean anything: iids restart at 1 every
    // mission, so without it a selection made before a restart would resolve to
    // whatever object happens to hold that number now.
    const session = typeof body.session === 'string' ? body.session.trim() : '';
    if (!session) return fail('session is required (the one returned by the search).');
    if (session.length > 128) return fail('session is not valid.');

    const { targets } = body;
    if (!Array.isArray(targets) || !targets.length) {
        return fail('targets must be a non-empty array of { cls, iid }.');
    }
    if (targets.length > MAX_ACTION_TARGETS) {
        return fail(`At most ${MAX_ACTION_TARGETS} items can be changed in one action.`);
    }

    const classes = [];
    const iids = [];
    const seenIids = new Set();
    for (let i = 0; i < targets.length; i += 1) {
        const t = targets[i];
        if (!isPlainObject(t)) return fail(`targets[${i}] must be an object of { cls, iid }.`);
        const cls = typeof t.cls === 'string' ? t.cls.trim() : '';
        if (!CLASSNAME_RE.test(cls)) return fail(`targets[${i}].cls is not a valid classname.`);
        const iid = positiveInt(t.iid);
        if (iid === null) return fail(`targets[${i}].iid must be a positive integer.`);
        classes.push(cls);
        // The same object listed twice is one object; acting on it twice would
        // report the second pass as "missing" after a delete.
        if (!seenIids.has(iid)) {
            seenIids.add(iid);
            iids.push(iid);
        }
    }
    const distinct = distinctClasses(classes);
    if (distinct.length > MAX_FIND_CLASSES) {
        return fail(`targets may span at most ${MAX_FIND_CLASSES} classes.`);
    }

    // `level` and `seconds` are only examined for the action that uses them, so a
    // client that always sends both is not refused over a field that is ignored.
    let level = 0;
    if (action === 'setHealthLevel') {
        if (!Number.isInteger(body.level) || body.level < 0 || body.level > 4) {
            return fail('level is required for setHealthLevel and must be an integer 0 (pristine) to 4 (ruined).');
        }
        ({ level } = body);
    }

    let seconds = 0;
    if (action === 'expire') {
        if (body.seconds === undefined || body.seconds === null) {
            seconds = EXPIRE_DEFAULT_SECONDS;
        } else if (num(body.seconds) === null) {
            // Not defaulted: a despawn time is not something to infer from garbage.
            return fail('seconds must be a number.');
        } else {
            seconds = Math.min(EXPIRE_MAX_SECONDS, Math.max(EXPIRE_MIN_SECONDS, body.seconds));
        }
    }

    return { ok: true, args: { action, session, classes: distinct, iids, level, seconds } };
}

/**
 * Reduce an `itemAction` ack to counts and one status per requested item.
 *
 * The counts are DERIVED from the per-item statuses, not read from the mod's own
 * counters, so `done + missing + skipped + failed === requested` holds for every
 * response and the totals can never disagree with the rows beneath them.
 *
 * An item the ack does not mention — arrays of different lengths, a job cut short,
 * a status word this build does not know — is reported `failed` and counted in
 * `unreported`. It may in fact have been changed; what it is not is confirmed, and
 * every action here is safe to repeat (a second delete answers `missing`).
 *
 * `result` is the mod's verdict on the job as a whole, or the bare string an older
 * mod ("ignored") or our own queue ("expired") answered with. See actionAckOutcome.
 *
 * @param {object|string|null} rawAck
 * @param {number[]} requestedIids
 */
export function summariseActionAck(rawAck, requestedIids) {
    const ack = isPlainObject(rawAck) ? rawAck : {};
    const result = typeof rawAck === 'string' ? modStr(rawAck) : modStr(ack.result);

    const iids = Array.isArray(ack.iids) ? ack.iids : [];
    const status = Array.isArray(ack.status) ? ack.status : [];
    const reported = new Map();
    const paired = Math.min(iids.length, status.length);
    for (let i = 0; i < paired; i += 1) {
        const iid = positiveInt(iids[i]);
        if (iid === null || reported.has(iid)) continue;
        if (ACTION_STATUSES.has(status[i])) reported.set(iid, status[i]);
    }

    const counts = { ok: 0, missing: 0, skipped: 0, failed: 0 };
    let unreported = 0;
    const results = [];
    for (const iid of Array.isArray(requestedIids) ? requestedIids : []) {
        let s = reported.get(iid);
        if (s === undefined) {
            s = 'failed';
            unreported += 1;
        }
        counts[s] += 1;
        results.push({ iid, status: s });
    }

    return {
        result,
        ok: result === 'ok' && counts.failed === 0,
        action: modStr(ack.action),
        requested: results.length,
        done: counts.ok,
        missing: counts.missing,
        skipped: counts.skipped,
        failed: counts.failed,
        unreported,
        results,
    };
}

/**
 * What an `itemAction` verdict means for the HTTP response.
 *
 *   'ok'            the job ran; report its counts (also for the mod's own "error",
 *                   which can follow a partly-applied job whose counts still matter)
 *   'stale_session' the game server restarted since the search
 *   'unsupported'   mod older than 1.6.0 ("ignored"), or one that does not know
 *                   this particular action ("bad_action")
 *   'disabled'      the item index is switched off
 *   'expired'       withdrawn by our queue before the mod polled: nothing ran
 *   'bad_response'  anything else
 */
export function actionAckOutcome(result) {
    switch (result) {
        case 'ok':
        case 'error':
            return 'ok';
        case 'stale_session':
            return 'stale_session';
        case 'ignored':
        case 'bad_action':
            return 'unsupported';
        case 'disabled':
            return 'disabled';
        case 'expired':
            return 'expired';
        default:
            return 'bad_response';
    }
}

/**
 * The audit row's `detail` for an applied action: the stable `key=value;` list the
 * action log already uses for combat rows, so one splitter reads both. `level` and
 * `seconds` are appended only for the action they belong to — "set condition" with
 * no record of WHICH condition is not much of an audit trail.
 */
export function actionAuditDetail(args, summary) {
    const parts = [
        `action=${args.action}`,
        `done=${summary.done}`,
        `missing=${summary.missing}`,
        `skipped=${summary.skipped}`,
        `failed=${summary.failed}`,
        `classes=${args.classes.join(',')}`,
    ];
    if (args.action === 'setHealthLevel') parts.push(`level=${args.level}`);
    if (args.action === 'expire') parts.push(`seconds=${args.seconds}`);
    return parts.join(';');
}
