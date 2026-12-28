/**
 * Pure logic for the Live map's item finder: where an item counts as being, how
 * co-located items collapse into one marker, and the wording of the stat card.
 *
 * Nothing here touches React or the DOM, so the rules — which are the part an
 * admin acts on ("is this in someone's backpack?", "when does it despawn?") — are
 * testable without rendering a map. See tests/utils/item-finder.test.ts.
 */

import type {
  DamageState, FoundItem, ItemActionKind, ItemActionResult,
} from '@/types/items';
import { RUINED_LEVEL, damageLabel, healthLevelLabel } from '@/utils/itemCondition';

// ---------------------------------------------------------------------------
// Where an item is
// ---------------------------------------------------------------------------

/**
 * The three places the finder distinguishes. Coarser than the wire's `where` ×
 * `rootKind` on purpose: what an admin needs to know before acting is whether the
 * thing is loose, stored, or on a person — not whether it is cargo or an attachment.
 */
export type ItemPlace = 'ground' | 'stored' | 'carried';

export const ITEM_PLACES: { key: ItemPlace; label: string }[] = [
  { key: 'ground', label: 'Ground' },
  { key: 'stored', label: 'Containers & vehicles' },
  { key: 'carried', label: 'Players' },
];

/**
 * Decided by the hierarchy root, not by `where`: an attachment on a rifle in a
 * barrel is "stored", and the same attachment on a rifle on someone's back is
 * "carried". Anything unrecognised counts as ground so a new root kind is drawn
 * rather than silently filtered away.
 */
export function itemPlace(item: Pick<FoundItem, 'rootKind'>): ItemPlace {
  if (item.rootKind === 'player') return 'carried';
  if (item.rootKind === 'container' || item.rootKind === 'vehicle') return 'stored';
  return 'ground';
}

export function filterByPlace<T extends Pick<FoundItem, 'rootKind'>>(
  items: T[], places: ReadonlySet<ItemPlace>,
): T[] {
  if (places.size === ITEM_PLACES.length) return items;
  return items.filter(i => places.has(itemPlace(i)));
}

export type PlaceCounts = Record<ItemPlace, number>;

export function placeCounts(items: Pick<FoundItem, 'rootKind'>[]): PlaceCounts {
  const out: PlaceCounts = { ground: 0, stored: 0, carried: 0 };
  for (const i of items) out[itemPlace(i)] += 1;
  return out;
}

/** "2 carried by players, 1 inside a container or vehicle, 3 on the ground" — zero parts dropped. */
export function placeSentence(counts: PlaceCounts): string {
  const parts: string[] = [];
  if (counts.carried) parts.push(`${counts.carried} carried by players`);
  if (counts.stored) parts.push(`${counts.stored} inside a container or vehicle`);
  if (counts.ground) parts.push(`${counts.ground} on the ground`);
  return parts.join(', ');
}

/** Who is holding a carried item. Null for an AI or a body, which have no identity. */
export function holderLabel(item: Pick<FoundItem, 'holderName' | 'holderId'>): string | null {
  return item.holderName || item.holderId || null;
}

export function locationText(
  item: Pick<FoundItem, 'rootKind' | 'rootCls' | 'where' | 'holderName' | 'holderId'>,
): string {
  const place = itemPlace(item);
  if (place === 'carried') {
    const who = holderLabel(item);
    // No steam64 and no name: the "player" root is an AI or a corpse.
    if (!who) return 'Carried by a character (AI or body)';
    return `Carried by ${who}${item.where === 'hands' ? ' (in hands)' : ''}`;
  }
  if (place === 'stored') {
    return `In ${item.rootCls || (item.rootKind === 'vehicle' ? 'a vehicle' : 'a container')}`;
  }
  return 'On the ground';
}

// ---------------------------------------------------------------------------
// Slot colours
// ---------------------------------------------------------------------------

/**
 * One colour per searched class. Fuchsia and teal because every other hue on the
 * live map already means something: orange players, green AI, sky vehicles, rose
 * territories, amber ruler and pins.
 */
export const ITEM_SLOTS = [
  { name: 'fuchsia', text: 'text-fuchsia-400', bg: 'bg-fuchsia-400' },
  { name: 'teal', text: 'text-teal-400', bg: 'bg-teal-400' },
] as const;

/** Which slot a class takes: its position among the searched classes, case-blind. */
export function slotIndex(classes: string[], cls: string): number {
  const want = cls.toLowerCase();
  const i = classes.findIndex(c => c.toLowerCase() === want);
  return i < 0 ? 0 : i % ITEM_SLOTS.length;
}

// ---------------------------------------------------------------------------
// Grouping
// ---------------------------------------------------------------------------

/** Items of one class at one spot: a stack on the ground, or everything in one container. */
export interface ItemGroup {
  key: string;
  cls: string;
  /** The first member's position. */
  pos: [number, number, number];
  items: FoundItem[];
}

/** Grid the grouping snaps to, in metres. */
export const GROUP_GRID = 0.5;

const snap = (v: number) => Math.round(v / GROUP_GRID) * GROUP_GRID;

/**
 * Collapse co-located items of the same class.
 *
 * Without this a crate of 40 nails is 40 markers on one pixel, of which 39 can
 * never be clicked. An item inside something reports its holder's position, so
 * "same container" and "same position" are the same test. Height is ignored: two
 * floors of one building overlap on a top-down map anyway.
 *
 * Classes never merge with each other — each keeps its own slot colour.
 */
export function groupItems(items: FoundItem[]): ItemGroup[] {
  const byKey = new Map<string, ItemGroup>();
  for (const item of items) {
    const key = `${item.cls.toLowerCase()}@${snap(item.pos[0])}:${snap(item.pos[2])}`;
    const existing = byKey.get(key);
    if (existing) existing.items.push(item);
    else byKey.set(key, { key, cls: item.cls, pos: item.pos, items: [item] });
  }
  return [...byKey.values()];
}

/** The most damaged state in a group — the one worth drawing when they differ. */
export function worstDamageState(items: Pick<FoundItem, 'healthLevel' | 'damageState'>[]): DamageState {
  let worst: DamageState = 'unknown';
  let worstLevel = -1;
  for (const i of items) {
    const level = i.healthLevel ?? -1;
    if (level > worstLevel) { worstLevel = level; worst = i.damageState; }
  }
  return worstLevel < 0 ? (items[0]?.damageState ?? 'unknown') : worst;
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

const EMPTY: ReadonlySet<string> = new Set<string>();

/**
 * Drop ids that are no longer on offer. Returns the SAME set when nothing was
 * dropped, so a state setter can bail out instead of re-rendering the map.
 */
export function pruneSelection(selected: ReadonlySet<string>, valid: ReadonlySet<string>): ReadonlySet<string> {
  if (selected.size === 0) return selected;
  let dropped = false;
  const next = new Set<string>();
  for (const id of selected) {
    if (valid.has(id)) next.add(id); else dropped = true;
  }
  if (!dropped) return selected;
  return next.size ? next : EMPTY;
}

/**
 * Shift-click: a marker that is wholly selected leaves the set, anything else
 * joins it. "Wholly" matters for a group that is only part-selected — the click
 * completes it rather than removing the part.
 */
export function toggleSelection(selected: ReadonlySet<string>, ids: string[]): ReadonlySet<string> {
  if (ids.length === 0) return selected;
  const next = new Set(selected);
  if (ids.every(id => selected.has(id))) ids.forEach(id => next.delete(id));
  else ids.forEach(id => next.add(id));
  return next;
}

// ---------------------------------------------------------------------------
// Durations and clock times
// ---------------------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, '0');

/** A coarse age: "45 s", "12 m", "2 h 4 m", "3 d 2 h". Two units at most. */
export function formatAge(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} h ${m % 60} m` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

/**
 * A countdown, to the second while a second still matters: "45 s", "12 m 05 s",
 * "2 h 04 m 05 s", "3 d 2 h 04 m". Inner units are zero-padded so the text does
 * not change width every tick.
 */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} m ${pad(s % 60)} s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ${pad(m % 60)} m ${pad(s % 60)} s`;
  return `${Math.floor(h / 24)} d ${h % 24} h ${pad(m % 60)} m`;
}

/** Wall-clock time of an instant, with the date only when it is not `now`'s day. */
export function formatClock(ts: number, now: number): string {
  const d = new Date(ts);
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === new Date(now).toDateString()) return time;
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

// ---------------------------------------------------------------------------
// Stat-card wording
// ---------------------------------------------------------------------------

export function conditionText(item: Pick<FoundItem, 'healthLevel' | 'damageState' | 'health01'>): string {
  const label = healthLevelLabel(item.healthLevel) ?? damageLabel(item.damageState);
  return item.health01 != null ? `${label} · ${Math.round(item.health01 * 100)}%` : label;
}

export function quantityText(item: Pick<FoundItem, 'quantity' | 'quantityMax'>): string | null {
  if (item.quantity == null) return null;
  const n = Math.round(item.quantity * 100) / 100;
  return item.quantityMax != null && item.quantityMax > 0 ? `${n} / ${item.quantityMax}` : String(n);
}

export interface ItemFact {
  text: string;
  /** Qualifications, each on its own line under the main text. */
  notes: string[];
}

type Clock = (ts: number, now: number) => string;

/**
 * When and how the item came to exist.
 *
 * The engine keeps no "spawned at", so `bornAt` is when the entity was
 * instantiated in THIS server run — which is the spawn time for the Central
 * Economy and for scripts, but only a load time for anything that was persisted or
 * arrived with a character. The wording says which, rather than dressing a load
 * time up as an age.
 *
 * `now` is on the backend's clock (see `useItemFinder`'s `clockOffset`).
 */
export function describeSpawn(
  item: Pick<FoundItem, 'origin' | 'bornAt' | 'fresh' | 'lifetimeRefreshedAgo'>,
  now: number,
  serverStartedAt: number | null,
  clock: Clock = formatClock,
): ItemFact {
  const born = item.bornAt;
  const when = born != null ? clock(born, now) : null;
  const ago = born != null ? `${formatAge((now - born) / 1000)} ago` : null;

  switch (item.origin) {
    case 'ce':
      return {
        text: when ? `${when} (${ago}) by the Central Economy` : 'By the Central Economy, time unknown',
        notes: item.fresh ? ['never handled'] : [],
      };
    case 'script':
      return {
        text: when
          ? `Created ${when} (${ago}) by a script or player action`
          : 'Created by a script or player action, time unknown',
        notes: [],
      };
    case 'storage': {
      // The restart is the better lower bound; the entity's own load time is the
      // fallback when the backend does not know when the server came up.
      const since = serverStartedAt ?? born;
      return {
        text: since != null
          ? `Persisted from before the last restart (at least ${formatAge((now - since) / 1000)} old)`
          : 'Persisted from before the last restart',
        notes: item.lifetimeRefreshedAgo != null
          ? [`lifetime last refreshed about ${formatAge(item.lifetimeRefreshedAgo)} ago`]
          : [],
      };
    }
    case 'character':
      return {
        text: when
          ? `Loaded with a character at ${when} (${ago}); its real age is unknown`
          : 'Loaded with a character; its real age is unknown',
        notes: [],
      };
    default:
      // A newer mod may name an origin this build has not heard of.
      return { text: when ? `${when} (${ago})` : 'Unknown', notes: [] };
  }
}

/** Seconds until the item's root despawns, or null when it has no countdown. */
export function remainingSeconds(
  item: Pick<FoundItem, 'expiresAt'>, now: number,
): number | null {
  if (item.expiresAt == null) return null;
  return Math.max(0, Math.round((item.expiresAt - now) / 1000));
}

/**
 * Time to despawn.
 *
 * The lifetime that counts is the hierarchy root's: an item in a barrel goes when
 * the barrel goes, and an item on a living player does not go at all.
 */
export function describeDespawn(
  item: Pick<FoundItem, 'expiresAt' | 'rootKind' | 'rootCls'>, now: number,
): ItemFact {
  const place = itemPlace(item);
  const holder = item.rootCls || (item.rootKind === 'vehicle' ? 'vehicle' : 'container');
  const remaining = remainingSeconds(item, now);

  if (remaining == null) {
    if (place === 'carried') return { text: 'Not while carried', notes: [] };
    if (place === 'stored') {
      return { text: 'Unknown', notes: [`It follows the lifetime of the ${holder} it is inside.`] };
    }
    return { text: 'Unknown', notes: [] };
  }

  const notes: string[] = [];
  if (place === 'stored') {
    notes.push(`This is the lifetime of the ${holder} it is inside — the item goes when that does.`);
  }
  if (remaining === 0) {
    notes.push('The Central Economy removes it on its next cleanup pass, and not while players are nearby.');
  }
  return { text: remaining === 0 ? 'Due now' : formatCountdown(remaining), notes };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export const ITEM_ACTION_LABEL: Record<ItemActionKind, string> = {
  resetLifetime: 'Reset TTL',
  repair: 'Repair',
  setHealthLevel: 'Set condition',
  expire: 'Expire soon',
  delete: 'Delete',
};

/** What "Expire soon" sets the remaining lifetime to, in seconds. */
export const EXPIRE_SOON_SECONDS = 60;

/** The backend's per-request ceiling on targets; a larger selection is sent in batches. */
export const ITEM_ACTION_MAX_TARGETS = 500;

/** Actions that destroy something and so go through the confirmation dialog. */
export function isDestructiveItemAction(action: ItemActionKind, level?: number | null): boolean {
  return action === 'delete' || action === 'expire'
    || (action === 'setHealthLevel' && level === RUINED_LEVEL);
}

/** "Set condition to Worn" for the one action whose name is incomplete without its argument. */
export function itemActionLabel(action: ItemActionKind, level?: number | null): string {
  if (action === 'setHealthLevel') {
    const name = healthLevelLabel(level);
    return name ? `Set condition to ${name}` : ITEM_ACTION_LABEL[action];
  }
  return ITEM_ACTION_LABEL[action];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export interface ItemActionConfirm {
  title: string;
  confirmLabel: string;
  /** "Delete 5 items?" */
  question: string;
  /** Where the targets are, e.g. "2 carried by players, 3 on the ground". */
  breakdown: string;
  /** Consequences worth reading before confirming. */
  notes: string[];
}

/** The copy for a destructive action's confirmation. */
export function itemActionConfirm(
  action: ItemActionKind, items: Pick<FoundItem, 'rootKind'>[], level?: number | null,
): ItemActionConfirm {
  const n = items.length;
  const counts = placeCounts(items);
  const things = plural(n, 'item');
  const breakdown = placeSentence(counts);
  const inside = counts.carried + counts.stored;

  if (action === 'delete') {
    const notes = ['This cannot be undone.'];
    if (counts.carried) {
      notes.unshift(`${plural(counts.carried, 'item')} will vanish from a player's inventory.`);
    }
    return { title: 'Delete items', confirmLabel: `Delete ${things}`, question: `Delete ${things}?`, breakdown, notes };
  }
  if (action === 'expire') {
    const notes: string[] = [];
    if (inside) {
      notes.push(`${plural(inside, 'item')} inside a container, vehicle or inventory will be skipped — only an item lying in the world can be expired.`);
    }
    notes.push('The Central Economy will not clean an expired item up while players are nearby.');
    return {
      title: 'Expire items',
      confirmLabel: `Expire ${things}`,
      question: `Set ${things} to despawn in ${formatAge(EXPIRE_SOON_SECONDS)}?`,
      breakdown,
      notes,
    };
  }
  if (action === 'setHealthLevel' && level === RUINED_LEVEL) {
    return {
      title: 'Ruin items',
      confirmLabel: `Ruin ${things}`,
      question: `Set ${things} to Ruined?`,
      breakdown,
      notes: ['A ruined item is useless until an admin repairs it, and ruined containers drop their contents.'],
    };
  }
  return {
    title: itemActionLabel(action, level),
    confirmLabel: itemActionLabel(action, level),
    question: `${itemActionLabel(action, level)} on ${things}?`,
    breakdown,
    notes: [],
  };
}

/**
 * One line for the map's feedback toast: "Delete — 3 of 5 succeeded, 1 already
 * gone, 1 skipped". `missing` and `skipped` are named rather than lumped into
 * "failed" because neither is an error — one despawned first, the other was never
 * eligible.
 */
export function summariseItemAction(
  result: Pick<ItemActionResult, 'action' | 'requested' | 'done' | 'missing' | 'skipped' | 'failed' | 'unreported'>,
  level?: number | null,
): string {
  const parts = [`${result.done} of ${result.requested} succeeded`];
  if (result.missing) parts.push(`${result.missing} already gone`);
  if (result.skipped) {
    parts.push(result.action === 'expire'
      ? `${result.skipped} skipped (not lying in the world)`
      : `${result.skipped} skipped`);
  }
  if (result.failed) {
    // Unreported is the one count that may be better than it sounds: the mod never
    // answered for those items, so they are unconfirmed rather than known-untouched.
    parts.push(result.unreported
      ? `${result.failed} failed (${result.unreported} unconfirmed — refresh to check)`
      : `${result.failed} failed`);
  }
  return `${itemActionLabel(result.action, level)} — ${parts.join(', ')}`;
}

/** Fold the per-batch answers of one large action into a single result. */
export function mergeItemActionResults(a: ItemActionResult | null, b: ItemActionResult): ItemActionResult {
  if (!a) return b;
  return {
    ok: a.ok && b.ok,
    action: b.action,
    requested: a.requested + b.requested,
    done: a.done + b.done,
    missing: a.missing + b.missing,
    skipped: a.skipped + b.skipped,
    failed: a.failed + b.failed,
    unreported: (a.unreported ?? 0) + (b.unreported ?? 0),
    results: [...a.results, ...b.results],
  };
}

// ---------------------------------------------------------------------------
// Classnames
// ---------------------------------------------------------------------------

/** What the find route accepts as a classname; anything else is a 400. */
const ITEM_CLASS_RE = /^[A-Za-z0-9_]{1,128}$/;

export function isItemClassName(value: string): boolean {
  return ITEM_CLASS_RE.test(value);
}

/**
 * The classes a search will actually send: trimmed, valid, and distinct without
 * regard to case (the mod's index is keyed on the lowercased type, so `M4A1` and
 * `m4a1` are one search, not two).
 */
export function sanitizeItemClasses(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const cls = raw.trim();
    const key = cls.toLowerCase();
    if (!isItemClassName(cls) || seen.has(key)) continue;
    seen.add(key);
    out.push(cls);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Reasons the two routes answer with, in `{ error, reason }`. */
export type ItemFinderReason =
  | 'mod_offline' | 'timeout' | 'unsupported' | 'disabled' | 'stale_session' | 'expired'
  | 'bad_response';

/**
 * A friendly message for a non-2xx answer. Keyed on the reason first — it is the
 * stable part of the contract — then the server's own text, then the bare status.
 */
export function itemFinderMessage(
  op: 'find' | 'action', status: number, reason: string | null, serverMsg: string | null,
): string {
  switch (reason) {
    case 'mod_offline':
      return op === 'find'
        ? 'Companion mod not connected; the item finder reads its item index.'
        : 'Companion mod not connected; nothing was changed.';
    case 'timeout':
      // On the action route a timeout means the mod HAS the command and has not
      // answered, which is the one case where the outcome is genuinely unknown.
      return op === 'find'
        ? 'The mod did not answer in time. Try again.'
        : 'The mod took the action but did not answer in time — it may or may not have been applied. Refresh to check.';
    case 'unsupported':
      return 'This server runs a companion mod older than 1.6.0, which has no item index. Rebuild and redeploy spacecat_dayz_server_api.';
    case 'disabled':
      return 'The item index is switched off in the mod config — set "itemIndex": true in $profile:spacecat/spacecat_api.json.';
    case 'stale_session':
      return 'The game server has restarted since this search, so these items can no longer be identified. Search again.';
    case 'expired':
      // The command was never collected (the mod has stopped polling), so unlike a
      // timeout this is a promise: nothing ran.
      return op === 'find'
        ? 'The mod never collected the search — it has stopped polling. Try again.'
        : 'The mod never collected the action, so it was withdrawn. Nothing was changed — it is safe to retry.';
    case 'bad_response':
      return op === 'find'
        ? 'The mod answered in a form this build does not understand.'
        : 'The mod answered in a form this build does not understand — the action may or may not have been applied. Refresh to check.';
    default:
      break;
  }
  if (serverMsg) return serverMsg;
  if (status === 503) return itemFinderMessage(op, status, 'mod_offline', null);
  if (status === 504) return itemFinderMessage(op, status, 'timeout', null);
  if (status === 400) return op === 'find' ? 'Pick one or two item classes to search for.' : 'The server rejected that action.';
  return op === 'find' ? `Search failed (HTTP ${status}).` : `Action failed (HTTP ${status}).`;
}
