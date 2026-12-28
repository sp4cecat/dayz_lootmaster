/**
 * Model, (de)serialisation and validation for the `spacecat_deerisle_carrier_loot` mod's
 * config, `<profiles>/spacecat/carrier_loot/carrier_loot.json`.
 *
 * The authoritative sources are in the mod: `CarrierLootConfig.c` (schema and boot-time
 * validation), `CarrierLootSpawner.c` (how a door opening is filled) and its README.
 *
 * Three properties of that file shape everything here:
 *
 * 1. Every optional number reads as 0 when left out, and the mod defines 0 as "not set":
 *    `spawn_index` 0 is no pin, `weight` 0 is 1, `max_count` 0 is the list's default and
 *    an attachment `chance` of 0 is ALWAYS. So "never" cannot be written as a number -
 *    an attachment the editor holds at chance 0 is left out of the saved file.
 *
 * 2. `spawn_index` is a 1-based position in the entry's own points list, and the mod never
 *    renumbers. Holding that index in the editor would let a deleted or reordered point
 *    silently repoint every pin behind it, so the model pins by point id and the index is
 *    worked out on save.
 *
 * 3. The mod never removes a bad row; it blanks it and carries on. Validation here
 *    reports the same rows as dead so the simulator can skip exactly what the mod skips.
 */
import type { LoadoutNode } from '@/types/loadouts';

export type CarrierTier = 'guaranteed' | 'rare' | 'common';
export const CARRIER_TIERS: CarrierTier[] = ['guaranteed', 'rare', 'common'];

/** Which of the two parallel halves of the config: guns on gun points, items on item points. */
export type CarrierListKind = 'gun' | 'item';
export const CARRIER_KINDS: CarrierListKind[] = ['gun', 'item'];

export type Vec3 = [number, number, number];

export interface CarrierPoint {
  id: string;
  position: Vec3;
  /** [yaw, pitch, roll] in degrees. All zero = lay the item down the way the game does. */
  orientation: Vec3;
  /** As written in the file, so an unknown tier survives to be reported. '' = missing. */
  tier: string;
}

export interface CarrierEntry {
  id: string;
  type: string;
  /** As written in the file. '' = eligible at any tier. */
  tier: string;
  /** The point this entry is pinned to, in its own list. null = not pinned. */
  pinPointId: string | null;
  /**
   * A `spawn_index` read from the file that names no existing point. Kept so the problem
   * is reported and written back unchanged rather than quietly turned into "not pinned".
   * 0 = none. Cleared whenever the entry is pinned or unpinned in the editor.
   */
  danglingSpawnIndex: number;
  /** 0 = not set (the mod uses 1). */
  weight: number;
  /** 0 = not set (1 for guns, unlimited for items). */
  maxCount: number;
  /** Attachment tree. Only item nodes and their `attachments` lists are meaningful here. */
  attachments: LoadoutNode[];
}

export interface CarrierLootModel {
  configVersion: number;
  enabled: boolean;
  logVerbose: boolean;
  rareFillChance: number;
  commonFillChance: number;
  gunPoints: CarrierPoint[];
  itemPoints: CarrierPoint[];
  guns: CarrierEntry[];
  items: CarrierEntry[];
  /**
   * How the two flags were written in the file. Enforce writes a bool as 0/1 and reads
   * either form, so the file's own style is kept to avoid a diff on lines nobody touched.
   */
  boolsAsNumbers: boolean;
  /** Top-level keys this editor does not know, written back untouched. */
  extra: Record<string, unknown>;
}

/** Guns never repeat within one opening unless an entry says otherwise; items do. */
export const GUN_DEFAULT_MAX = 1;
export const ITEM_DEFAULT_MAX = 0;

export const defaultMaxFor = (kind: CarrierListKind): number =>
  kind === 'gun' ? GUN_DEFAULT_MAX : ITEM_DEFAULT_MAX;

const KNOWN_KEYS = new Set([
  'config_version', 'enabled', 'log_verbose', 'rare_fill_chance', 'common_fill_chance',
  'gun_spawn_points', 'item_spawn_points', 'guns', 'items',
]);

const newId = (): string => crypto.randomUUID();

/** Mirrors `CarrierLootConfigData`'s constructor: the inert file the mod writes on first boot. */
export function defaultCarrierLoot(): CarrierLootModel {
  return {
    configVersion: 1,
    enabled: false,
    logVerbose: false,
    rareFillChance: 0.5,
    commonFillChance: 0.75,
    gunPoints: [],
    itemPoints: [],
    guns: [],
    items: [],
    boolsAsNumbers: true,
    extra: {},
  };
}

export const pointsOf = (model: CarrierLootModel, kind: CarrierListKind): CarrierPoint[] =>
  kind === 'gun' ? model.gunPoints : model.itemPoints;

export const entriesOf = (model: CarrierLootModel, kind: CarrierListKind): CarrierEntry[] =>
  kind === 'gun' ? model.guns : model.items;

function withPoints(model: CarrierLootModel, kind: CarrierListKind, points: CarrierPoint[]): CarrierLootModel {
  return kind === 'gun' ? { ...model, gunPoints: points } : { ...model, itemPoints: points };
}

function withEntries(model: CarrierLootModel, kind: CarrierListKind, entries: CarrierEntry[]): CarrierLootModel {
  return kind === 'gun' ? { ...model, guns: entries } : { ...model, items: entries };
}

const otherKind = (kind: CarrierListKind): CarrierListKind => (kind === 'gun' ? 'item' : 'gun');

// ---- Tiers ----------------------------------------------------------------

/** `CarrierLootTier.Parse`: trimmed, case-insensitive; '' is "not set", anything else unknown. */
export function parseTier(text: unknown): CarrierTier | 'none' | 'invalid' {
  const t = typeof text === 'string' ? text.trim().toLowerCase() : '';
  if (t === '') return 'none';
  return (CARRIER_TIERS as string[]).includes(t) ? (t as CarrierTier) : 'invalid';
}

// ---- Parse ----------------------------------------------------------------

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};

/** A vector as Enforce writes it ([x, y, z]) or as DeerIsle's own config does ("x y z"). */
export function parseVec3(v: unknown): Vec3 | null {
  const parts = Array.isArray(v) ? v : typeof v === 'string' ? v.trim().split(/[\s,]+/) : null;
  if (!parts || parts.length !== 3) return null;
  const out = parts.map((p) => (typeof p === 'number' ? p : Number(p)));
  return out.every((n) => Number.isFinite(n)) ? (out as Vec3) : null;
}

function parseAttachments(raw: unknown): LoadoutNode[] {
  if (!Array.isArray(raw)) return [];
  const out: LoadoutNode[] = [];
  for (const att of raw) {
    if (!att || typeof att !== 'object') continue;
    const a = att as Record<string, unknown>;
    const chance = num(a.chance);
    out.push({
      id: newId(),
      type: 'item',
      name: typeof a.type === 'string' ? a.type : '',
      // 0 and "left out" both mean always, which the tree shows as 100%.
      chance: chance === 0 ? 1 : chance,
      attachments: parseAttachments(a.attachments),
      cargo: [],
    });
  }
  return out;
}

function parsePoints(raw: unknown): CarrierPoint[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((p) => {
    const r = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
    return {
      id: newId(),
      position: parseVec3(r.position) ?? [0, 0, 0],
      orientation: parseVec3(r.orientation) ?? [0, 0, 0],
      tier: typeof r.tier === 'string' ? r.tier : '',
    };
  });
}

function parseEntries(raw: unknown, points: CarrierPoint[]): CarrierEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((e) => {
    const r = (e && typeof e === 'object' ? e : {}) as Record<string, unknown>;
    const index = Math.trunc(num(r.spawn_index));
    const pinned = index >= 1 && index <= points.length ? points[index - 1] : null;
    return {
      id: newId(),
      type: typeof r.type === 'string' ? r.type : '',
      tier: typeof r.tier === 'string' ? r.tier : '',
      pinPointId: pinned ? pinned.id : null,
      danglingSpawnIndex: index !== 0 && !pinned ? index : 0,
      weight: num(r.weight),
      maxCount: Math.trunc(num(r.max_count)),
      attachments: parseAttachments(r.attachments),
    };
  });
}

/** Tolerant on purpose: whatever is wrong with a file is for validation to say, not for this to throw on. */
export function parseCarrierLoot(raw: unknown): CarrierLootModel {
  const base = defaultCarrierLoot();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const r = raw as Record<string, unknown>;

  const gunPoints = parsePoints(r.gun_spawn_points);
  const itemPoints = parsePoints(r.item_spawn_points);

  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(r)) {
    if (!KNOWN_KEYS.has(key)) extra[key] = value;
  }

  return {
    configVersion: 'config_version' in r ? Math.trunc(num(r.config_version)) : base.configVersion,
    enabled: !!r.enabled,
    logVerbose: !!r.log_verbose,
    rareFillChance: 'rare_fill_chance' in r ? num(r.rare_fill_chance) : base.rareFillChance,
    commonFillChance: 'common_fill_chance' in r ? num(r.common_fill_chance) : base.commonFillChance,
    gunPoints,
    itemPoints,
    guns: parseEntries(r.guns, gunPoints),
    items: parseEntries(r.items, itemPoints),
    boolsAsNumbers: typeof r.enabled !== 'boolean',
    extra,
  };
}

// ---- Serialise ------------------------------------------------------------

function serializeAttachments(nodes: LoadoutNode[] | undefined): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const node of nodes || []) {
    // The mod reads 0 as "always", so an attachment switched off here cannot be written
    // with its chance; leaving it out is the only way to mean "never".
    if (!(node.chance > 0)) continue;
    const att: Record<string, unknown> = { type: (node.name || '').trim() };
    if (node.chance < 1) att.chance = node.chance;
    const children = serializeAttachments(node.attachments);
    if (children.length) att.attachments = children;
    out.push(att);
  }
  return out;
}

function serializePoints(points: CarrierPoint[]): Record<string, unknown>[] {
  return points.map((p) => ({ position: [...p.position], orientation: [...p.orientation], tier: p.tier }));
}

function serializeEntries(entries: CarrierEntry[], points: CarrierPoint[]): Record<string, unknown>[] {
  return entries.map((e) => {
    const out: Record<string, unknown> = { type: e.type.trim() };
    if (e.tier.trim() !== '') out.tier = e.tier;
    const pinnedAt = e.pinPointId ? points.findIndex((p) => p.id === e.pinPointId) : -1;
    if (pinnedAt >= 0) out.spawn_index = pinnedAt + 1;
    else if (e.danglingSpawnIndex !== 0) out.spawn_index = e.danglingSpawnIndex;
    if (e.weight !== 0) out.weight = e.weight;
    if (e.maxCount !== 0) out.max_count = e.maxCount;
    const attachments = serializeAttachments(e.attachments);
    if (attachments.length) out.attachments = attachments;
    return out;
  });
}

/** The object to write. Key order follows the mod's README so a saved file reads like the documented one. */
export function serializeCarrierLoot(model: CarrierLootModel): Record<string, unknown> {
  const flag = (b: boolean): number | boolean => (model.boolsAsNumbers ? (b ? 1 : 0) : b);
  return {
    config_version: model.configVersion,
    enabled: flag(model.enabled),
    log_verbose: flag(model.logVerbose),
    rare_fill_chance: model.rareFillChance,
    common_fill_chance: model.commonFillChance,
    gun_spawn_points: serializePoints(model.gunPoints),
    item_spawn_points: serializePoints(model.itemPoints),
    guns: serializeEntries(model.guns, model.gunPoints),
    items: serializeEntries(model.items, model.itemPoints),
    ...model.extra,
  };
}

// ---- Editing helpers ------------------------------------------------------

export function newPoint(tier: CarrierTier = 'common', from?: CarrierPoint): CarrierPoint {
  return {
    id: newId(),
    position: from ? [...from.position] : [0, 0, 0],
    orientation: from ? [...from.orientation] : [0, 0, 0],
    tier: from ? from.tier : tier,
  };
}

export function newEntry(type = ''): CarrierEntry {
  return { id: newId(), type, tier: '', pinPointId: null, danglingSpawnIndex: 0, weight: 0, maxCount: 0, attachments: [] };
}

function reissueIds(nodes: LoadoutNode[]): LoadoutNode[] {
  return nodes.map((n) => ({ ...n, id: newId(), attachments: reissueIds(n.attachments || []), cargo: [] }));
}

/** Entries pinned to `pointId` in the given list. */
export function entriesPinnedTo(model: CarrierLootModel, kind: CarrierListKind, pointId: string): CarrierEntry[] {
  return entriesOf(model, kind).filter((e) => e.pinPointId === pointId);
}

const unpinFrom = (entries: CarrierEntry[], pointId: string): CarrierEntry[] =>
  entries.map((e) => (e.pinPointId === pointId ? { ...e, pinPointId: null } : e));

export function addPoint(model: CarrierLootModel, kind: CarrierListKind, point: CarrierPoint, afterId?: string): CarrierLootModel {
  const points = [...pointsOf(model, kind)];
  const at = afterId ? points.findIndex((p) => p.id === afterId) : -1;
  if (at >= 0) points.splice(at + 1, 0, point);
  else points.push(point);
  return withPoints(model, kind, points);
}

export function updatePoint(model: CarrierLootModel, kind: CarrierListKind, point: CarrierPoint): CarrierLootModel {
  return withPoints(model, kind, pointsOf(model, kind).map((p) => (p.id === point.id ? point : p)));
}

/** Removes the point and unpins whatever was pinned to it; the entries themselves stay. */
export function removePoint(model: CarrierLootModel, kind: CarrierListKind, pointId: string): CarrierLootModel {
  const next = withPoints(model, kind, pointsOf(model, kind).filter((p) => p.id !== pointId));
  return withEntries(next, kind, unpinFrom(entriesOf(next, kind), pointId));
}

function moveBy<T extends { id: string }>(list: T[], id: string, delta: number): T[] {
  const from = list.findIndex((x) => x.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= list.length) return list;
  const next = [...list];
  const [row] = next.splice(from, 1);
  next.splice(to, 0, row);
  return next;
}

/** Reorders a point. Pins follow it, because they hold its id and not its number. */
export function movePoint(model: CarrierLootModel, kind: CarrierListKind, pointId: string, delta: number): CarrierLootModel {
  return withPoints(model, kind, moveBy(pointsOf(model, kind), pointId, delta));
}

/**
 * Moves a point to the end of the other list (gun <-> item). A pin cannot cross lists -
 * `spawn_index` only ever refers to the entry's own points - so pins on it are dropped.
 */
export function transferPoint(model: CarrierLootModel, kind: CarrierListKind, pointId: string): CarrierLootModel {
  const point = pointsOf(model, kind).find((p) => p.id === pointId);
  if (!point) return model;
  const removed = removePoint(model, kind, pointId);
  return withPoints(removed, otherKind(kind), [...pointsOf(removed, otherKind(kind)), point]);
}

export function addEntry(model: CarrierLootModel, kind: CarrierListKind, entry: CarrierEntry, afterId?: string): CarrierLootModel {
  const entries = [...entriesOf(model, kind)];
  const at = afterId ? entries.findIndex((e) => e.id === afterId) : -1;
  if (at >= 0) entries.splice(at + 1, 0, entry);
  else entries.push(entry);
  return withEntries(model, kind, entries);
}

export function updateEntry(model: CarrierLootModel, kind: CarrierListKind, entry: CarrierEntry): CarrierLootModel {
  return withEntries(model, kind, entriesOf(model, kind).map((e) => (e.id === entry.id ? entry : e)));
}

export function removeEntry(model: CarrierLootModel, kind: CarrierListKind, entryId: string): CarrierLootModel {
  return withEntries(model, kind, entriesOf(model, kind).filter((e) => e.id !== entryId));
}

export function moveEntry(model: CarrierLootModel, kind: CarrierListKind, entryId: string, delta: number): CarrierLootModel {
  return withEntries(model, kind, moveBy(entriesOf(model, kind), entryId, delta));
}

export function duplicateEntry(model: CarrierLootModel, kind: CarrierListKind, entryId: string): { model: CarrierLootModel; id: string | null } {
  const source = entriesOf(model, kind).find((e) => e.id === entryId);
  if (!source) return { model, id: null };
  const copy: CarrierEntry = { ...source, id: newId(), attachments: reissueIds(source.attachments) };
  return { model: addEntry(model, kind, copy, entryId), id: copy.id };
}

/** Moves an entry to the end of the other list (gun <-> item); its pin cannot follow. */
export function transferEntry(model: CarrierLootModel, kind: CarrierListKind, entryId: string): CarrierLootModel {
  const entry = entriesOf(model, kind).find((e) => e.id === entryId);
  if (!entry) return model;
  const removed = removeEntry(model, kind, entryId);
  const moved: CarrierEntry = { ...entry, pinPointId: null, danglingSpawnIndex: 0 };
  return withEntries(removed, otherKind(kind), [...entriesOf(removed, otherKind(kind)), moved]);
}

// ---- Validation -----------------------------------------------------------

export interface CarrierIssue {
  severity: 'error' | 'warn';
  /** Which tab the problem belongs to. */
  scope: 'general' | CarrierListKind;
  message: string;
  pointId?: string;
  entryId?: string;
}

export interface CarrierValidation {
  issues: CarrierIssue[];
  /**
   * What the mod does with this file at boot: `disabled` and `fallback` both leave
   * DeerIsle's own carrier loot in charge; only `active` replaces it.
   */
  state: 'disabled' | 'fallback' | 'active';
  /** Points the mod will never use (no tier, or an unknown one). */
  deadPointIds: Set<string>;
  /** Entries the mod ignores (it blanks their type). */
  deadEntryIds: Set<string>;
  /** Attachment nodes that are not attempted: blank type, or held at chance 0 and so not saved. */
  deadAttachmentIds: Set<string>;
}

export interface ValidateOptions {
  /**
   * Whether a class exists on the server. `undefined` = cannot tell (no catalog). The mod
   * ignores an entry whose class does not exist, but the catalog here can be stale or come
   * from a different mod set, so a miss is a warning and never makes a row dead.
   */
  classKnown?: (name: string) => boolean | undefined;
}

const TIER_INDEX: Record<CarrierTier | 'none', number> = { none: 0, guaranteed: 1, rare: 2, common: 3 };

function validateAttachments(
  roots: LoadoutNode[],
  rootOwner: string,
  scope: CarrierListKind,
  entryId: string,
  out: CarrierValidation,
  classKnown: ValidateOptions['classKnown'],
) {
  const pending: { node: LoadoutNode; owner: string }[] = (roots || []).map((node) => ({ node, owner: rootOwner }));
  // The same work-list walk as the mod's, so the order of the messages matches its log.
  for (let next = 0; next < pending.length; next++) {
    const { node, owner } = pending[next];
    const type = (node.name || '').trim();

    if (type === '') {
      out.issues.push({ severity: 'error', scope, entryId, message: `An attachment of ${owner} has no class name. It is ignored.` });
      out.deadAttachmentIds.add(node.id);
      continue;
    }

    if (!(node.chance > 0)) {
      out.issues.push({
        severity: 'warn', scope, entryId,
        message: `Attachment '${type}' of ${owner} has chance 0. The mod reads 0 as "always", so it is left out of the saved file. Delete it, or give it a chance.`,
      });
      out.deadAttachmentIds.add(node.id);
      continue;
    }

    if (node.chance > 1) {
      out.issues.push({ severity: 'warn', scope, entryId, message: `Attachment '${type}' of ${owner} has chance ${node.chance}. Expected 0 to 1; the mod treats it as always.` });
    }

    if (classKnown?.(type) === false) {
      out.issues.push({ severity: 'warn', scope, entryId, message: `Attachment '${type}' of ${owner} is not in the item catalog or types.xml. If the class does not exist on the server it is ignored.` });
    }

    for (const child of node.attachments || []) pending.push({ node: child, owner: `${owner} > '${type}'` });
  }
}

/** One points list against its entries list: a port of `CarrierLootConfig.ValidateList`. */
function validateList(model: CarrierLootModel, kind: CarrierListKind, out: CarrierValidation, opts: ValidateOptions): boolean {
  const points = pointsOf(model, kind);
  const entries = entriesOf(model, kind);

  // All indexed by tier (none..common), as in the mod.
  const pointCount = [0, 0, 0, 0];
  const pinnedPointCount = [0, 0, 0, 0];
  const entryCount = [0, 0, 0, 0];

  const pointTier = new Map<string, CarrierTier | 'none'>();
  const pointPinned = new Set<string>();
  const pointNumber = new Map<string, number>();
  let usablePoints = 0;

  points.forEach((point, p) => {
    pointNumber.set(point.id, p + 1);
    let tier = parseTier(point.tier);

    if (tier === 'invalid') {
      out.issues.push({ severity: 'error', scope: kind, pointId: point.id, message: `${kind} point #${p + 1} has unknown tier '${point.tier}' (use guaranteed, rare or common). It will never be used.` });
      tier = 'none';
    } else if (tier === 'none') {
      out.issues.push({ severity: 'error', scope: kind, pointId: point.id, message: `${kind} point #${p + 1} has no tier. It will never be used.` });
    }

    pointTier.set(point.id, tier);
    if (tier === 'none') {
      out.deadPointIds.add(point.id);
    } else {
      pointCount[TIER_INDEX[tier]]++;
      usablePoints++;
    }
  });

  let usableEntries = 0;

  entries.forEach((entry, e) => {
    const type = entry.type.trim();
    const who = `${kind} entry #${e + 1} '${type}'`;
    const dead = (message: string) => {
      out.issues.push({ severity: 'error', scope: kind, entryId: entry.id, message });
      out.deadEntryIds.add(entry.id);
    };

    if (type === '') return dead(`${kind} entry #${e + 1} has no class name. It is ignored.`);

    if (opts.classKnown?.(type) === false) {
      out.issues.push({ severity: 'warn', scope: kind, entryId: entry.id, message: `${who} is not in the item catalog or types.xml. If the class does not exist on the server (a typo, or its mod is not loaded) the entry is ignored.` });
    }

    const tier = parseTier(entry.tier);
    if (tier === 'invalid') return dead(`${who} has unknown tier '${entry.tier}' (use guaranteed, rare or common). It is ignored.`);

    if (entry.danglingSpawnIndex !== 0) {
      return dead(`${who} has spawn_index ${entry.danglingSpawnIndex} but there are ${points.length} ${kind} point(s) (the index counts from 1). It is ignored.`);
    }

    if (entry.pinPointId) {
      const pinnedTier = pointTier.get(entry.pinPointId);
      const number = pointNumber.get(entry.pinPointId);

      if (pinnedTier === undefined) return dead(`${who} is pinned to a ${kind} point that no longer exists. It is ignored.`);
      if (pinnedTier === 'none') return dead(`${who} is pinned to ${kind} point #${number}, which is unusable. It is ignored.`);

      if (tier !== 'none' && tier !== pinnedTier) {
        out.issues.push({ severity: 'warn', scope: kind, entryId: entry.id, message: `${who} says tier '${tier}' but is pinned to a '${pinnedTier}' point. The point's tier decides how often it appears.` });
      }

      if (!pointPinned.has(entry.pinPointId)) {
        pointPinned.add(entry.pinPointId);
        pinnedPointCount[TIER_INDEX[pinnedTier]]++;
      }
    } else {
      entryCount[TIER_INDEX[tier]]++;
    }

    if (entry.weight < 0) out.issues.push({ severity: 'warn', scope: kind, entryId: entry.id, message: `${who} has a negative weight. It is treated as 1.` });
    if (entry.maxCount < 0) out.issues.push({ severity: 'warn', scope: kind, entryId: entry.id, message: `${who} has a negative max count. It is treated as not set.` });

    validateAttachments(entry.attachments, who, kind, entry.id, out, opts.classKnown);
    usableEntries++;
  });

  // Cross-checks. None of these stop the mod; they explain a room that will look wrong
  // before anybody has to open the door to find out.
  for (const tier of CARRIER_TIERS) {
    const t = TIER_INDEX[tier];
    const freePoints = pointCount[t] - pinnedPointCount[t];
    const eligible = entryCount[t] + entryCount[TIER_INDEX.none];

    if (entryCount[t] > 0 && pointCount[t] === 0) {
      out.issues.push({ severity: 'warn', scope: kind, message: `${entryCount[t]} ${kind} entr${entryCount[t] === 1 ? 'y has' : 'ies have'} tier '${tier}' but there is no ${tier} ${kind} point. They will never spawn.` });
    }

    if (freePoints > 0 && eligible === 0) {
      out.issues.push({ severity: 'warn', scope: kind, message: `${freePoints} ${tier} ${kind} point(s) have no entry that can go there. They will stay empty.` });
    }
  }

  const g = TIER_INDEX.guaranteed;
  const freeGuaranteed = pointCount[g] - pinnedPointCount[g];
  if (freeGuaranteed > 0 && entryCount[g] > freeGuaranteed) {
    out.issues.push({ severity: 'warn', scope: kind, message: `${entryCount[g]} guaranteed ${kind} entries share ${freeGuaranteed} free guaranteed point(s). Not all of them can spawn in one opening.` });
  }

  return usablePoints > 0 && usableEntries > 0;
}

/**
 * Everything the mod reports at boot, plus what only the editor can know (an attachment
 * held at chance 0, a class missing from the catalog). The mod only validates an enabled
 * file; this always does, so a config can be got right before it is switched on.
 */
export function validateCarrierLoot(model: CarrierLootModel, opts: ValidateOptions = {}): CarrierValidation {
  const out: CarrierValidation = {
    issues: [],
    state: 'active',
    deadPointIds: new Set(),
    deadEntryIds: new Set(),
    deadAttachmentIds: new Set(),
  };

  if (model.rareFillChance < 0 || model.rareFillChance > 1) {
    out.issues.push({ severity: 'warn', scope: 'general', message: `Rare fill chance is ${model.rareFillChance}. Expected 0 to 1.` });
  }
  if (model.commonFillChance < 0 || model.commonFillChance > 1) {
    out.issues.push({ severity: 'warn', scope: 'general', message: `Common fill chance is ${model.commonFillChance}. Expected 0 to 1.` });
  }

  const gunsUsable = validateList(model, 'gun', out, opts);
  const itemsUsable = validateList(model, 'item', out, opts);

  if (!model.enabled) {
    out.state = 'disabled';
  } else if (!gunsUsable && !itemsUsable) {
    out.state = 'fallback';
    out.issues.unshift({ severity: 'error', scope: 'general', message: "Nothing usable in the config: it needs at least one usable point with one usable entry. DeerIsle's own carrier loot will be used." });
  }

  return out;
}

// ---- Import from DeerIsle's SecurityDoorConfig.json -----------------------

export type SecurityDoorSource = 'guaranteed' | 'semi' | 'random';

export interface SecurityDoorRow {
  type: string;
  source: SecurityDoorSource;
  /** How many times the class is listed in that source. */
  copies: number;
}

const SOURCE_KEYS: [SecurityDoorSource, string][] = [
  ['guaranteed', 'guaranteed_loot'],
  ['semi', 'semi_guaranteed_options'],
  ['random', 'carrier_loot_options'],
];

const SOURCE_TIER: Record<SecurityDoorSource, CarrierTier> = { guaranteed: 'guaranteed', semi: 'rare', random: 'common' };

/** The distinct classes of each of DeerIsle's three loot lists, in first-seen order. */
export function securityDoorRows(sdc: unknown): SecurityDoorRow[] {
  const r = (sdc && typeof sdc === 'object' ? sdc : {}) as Record<string, unknown>;
  const rows: SecurityDoorRow[] = [];
  for (const [source, key] of SOURCE_KEYS) {
    const seen = new Map<string, SecurityDoorRow>();
    for (const raw of Array.isArray(r[key]) ? (r[key] as unknown[]) : []) {
      const type = typeof raw === 'string' ? raw.trim() : '';
      if (!type) continue;
      const row = seen.get(type);
      if (row) row.copies++;
      else {
        const fresh: SecurityDoorRow = { type, source, copies: 1 };
        seen.set(type, fresh);
        rows.push(fresh);
      }
    }
  }
  return rows;
}

export function securityDoorPoints(sdc: unknown): Vec3[] {
  const r = (sdc && typeof sdc === 'object' ? sdc : {}) as Record<string, unknown>;
  const raw = Array.isArray(r.carrier_loot_spawnpoints) ? (r.carrier_loot_spawnpoints as unknown[]) : [];
  return raw.map(parseVec3).filter((v): v is Vec3 => v !== null);
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));

/**
 * Turns DeerIsle's `SecurityDoorConfig.json` into a carrier loot config that behaves
 * about the same, as a starting point to edit.
 *
 * DeerIsle has one list of points and three loot lists; this mod has two of each and
 * tiers. The mapping:
 *
 * - `guaranteed_loot` -> tier guaranteed, `semi_guaranteed_options` -> rare,
 *   `carrier_loot_options` -> common. `isGun` decides which half an entry lands in.
 * - A class listed several times: for guaranteed loot that is a number of copies
 *   (`max_count`); in the two random lists it is how DeerIsle expresses odds (`weight`).
 * - DeerIsle's points are not typed, so the first N become gun points (N = the guns to
 *   place), and the rest item points: one guaranteed point per guaranteed copy, one rare
 *   point per rare entry, the remainder common.
 * - DeerIsle picks `semi_guaranteed_count` of its semi options and `random_loot_count`
 *   random items; here that becomes the chance that each rare / common point is filled.
 *
 * `base` supplies what the DeerIsle file has no opinion on (enabled, verbose, extras).
 */
export function securityDoorToCarrierLoot(
  sdc: unknown,
  isGun: (type: string) => boolean,
  base: CarrierLootModel = defaultCarrierLoot(),
): CarrierLootModel {
  const r = (sdc && typeof sdc === 'object' ? sdc : {}) as Record<string, unknown>;
  const rows = securityDoorRows(sdc);
  const positions = securityDoorPoints(sdc);

  const guns: CarrierEntry[] = [];
  const items: CarrierEntry[] = [];
  // How many points of each tier each half needs: [guaranteed, rare, common].
  const gunNeed: Record<CarrierTier, number> = { guaranteed: 0, rare: 0, common: 0 };
  const itemNeed: Record<CarrierTier, number> = { guaranteed: 0, rare: 0, common: 0 };

  for (const row of rows) {
    const gun = isGun(row.type);
    const tier = SOURCE_TIER[row.source];
    const entry = { ...newEntry(row.type), tier };

    if (row.source === 'guaranteed') {
      // Items repeat freely by default, so the copy count is always pinned down; a gun's
      // default is already 1.
      if (!gun || row.copies > 1) entry.maxCount = row.copies;
      (gun ? gunNeed : itemNeed).guaranteed += row.copies;
    } else {
      if (row.copies > 1) entry.weight = row.copies;
      (gun ? gunNeed : itemNeed)[tier] += 1;
    }

    (gun ? guns : items).push(entry);
  }

  const queue = [...positions];
  const take = (count: number, tier: CarrierTier): CarrierPoint[] =>
    queue.splice(0, count).map((position) => ({ id: newId(), position, orientation: [0, 0, 0], tier }));

  const gunPoints = [...take(gunNeed.guaranteed, 'guaranteed'), ...take(gunNeed.rare, 'rare'), ...take(gunNeed.common, 'common')];
  const itemPoints = [...take(itemNeed.guaranteed, 'guaranteed'), ...take(itemNeed.rare, 'rare')];
  itemPoints.push(...take(queue.length, 'common'));

  const rareOptions = rows.filter((row) => row.source === 'semi').length;
  const commonPoints = [...gunPoints, ...itemPoints].filter((p) => p.tier === 'common').length;
  const semiCount = num(r.semi_guaranteed_count);
  const randomCount = num(r.random_loot_count);

  return {
    ...base,
    rareFillChance: rareOptions > 0 ? round2(clamp01(semiCount / rareOptions)) : base.rareFillChance,
    commonFillChance: commonPoints > 0 ? round2(clamp01(randomCount / commonPoints)) : base.commonFillChance,
    gunPoints,
    itemPoints,
    guns,
    items,
  };
}
