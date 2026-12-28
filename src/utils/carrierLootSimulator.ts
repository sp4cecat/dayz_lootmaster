/**
 * What one opening of the carrier security door spawns: a port of the mod's
 * `CarrierLootSpawner.c` (`FillPoints`, `RollFill`, `HasRoom`, `PickEntry`, `EntryWeight`
 * and the chance roll of `AddAttachments`).
 *
 * It runs on the editor's model plus its validation result, and skips exactly the rows
 * the mod would have blanked at boot. What it cannot know is whether the game accepts an
 * attachment (a slot already taken, a part that does not fit), so an attachment in a
 * result means "attempted", which is also all the mod's own log can promise before the
 * engine answers.
 */
import type { LoadoutNode } from '@/types/loadouts';
import {
  CARRIER_KINDS, CARRIER_TIERS, defaultMaxFor, entriesOf, parseTier, pointsOf,
  type CarrierEntry, type CarrierListKind, type CarrierLootModel, type CarrierTier, type CarrierValidation,
} from './carrierLoot';

export type Rng = () => number;

export interface SimAttachment {
  type: string;
  attachments: SimAttachment[];
}

export interface SimPointResult {
  kind: CarrierListKind;
  pointId: string;
  /** 1-based, as the mod numbers points in its log. */
  pointNumber: number;
  tier: CarrierTier;
  /**
   * `filled`: something spawned. `skipped`: the tier's fill roll failed. `empty`: the
   * roll passed but no entry could go there (the mod logs this one).
   */
  outcome: 'filled' | 'skipped' | 'empty';
  entryId?: string;
  type?: string;
  attachments?: SimAttachment[];
}

export interface SimOpening {
  /** In the order the mod fills them: guns then items, each guaranteed, rare, common. */
  points: SimPointResult[];
  guns: number;
  items: number;
}

function rollFill(model: CarrierLootModel, tier: CarrierTier, rng: Rng): boolean {
  if (tier === 'guaranteed') return true;
  const chance = tier === 'rare' ? model.rareFillChance : model.commonFillChance;
  if (chance >= 1) return true;
  if (chance <= 0) return false;
  return rng() < chance;
}

function hasRoom(entry: CarrierEntry, usedCount: number, defaultMax: number): boolean {
  let limit = entry.maxCount;
  if (limit <= 0) limit = defaultMax;
  // Still 0 means unlimited.
  if (limit <= 0) return true;
  return usedCount < limit;
}

const entryWeight = (entry: CarrierEntry): number => (entry.weight <= 0 ? 1 : entry.weight);

/** Index into `entries` of what goes on the point, or -1. */
function pickEntry(
  entries: CarrierEntry[],
  dead: Set<string>,
  used: number[],
  pointId: string,
  tier: CarrierTier,
  defaultMax: number,
  rng: Rng,
): number {
  const candidates: number[] = [];
  let pinnedPoint = false;

  entries.forEach((entry, i) => {
    if (dead.has(entry.id) || entry.pinPointId !== pointId) return;
    pinnedPoint = true;
    if (hasRoom(entry, used[i], defaultMax)) candidates.push(i);
  });

  // A point somebody pinned an entry to only ever takes pinned entries.
  if (!pinnedPoint) {
    entries.forEach((entry, i) => {
      if (dead.has(entry.id) || entry.pinPointId) return;
      const entryTier = parseTier(entry.tier);
      if (entryTier !== 'none' && entryTier !== tier) return;
      if (hasRoom(entry, used[i], defaultMax)) candidates.push(i);
    });
  }

  if (candidates.length === 0) return -1;

  const total = candidates.reduce((sum, c) => sum + entryWeight(entries[c]), 0);
  let roll = rng() * total;

  for (const c of candidates) {
    roll -= entryWeight(entries[c]);
    if (roll < 0) return c;
  }

  // Only reachable when the roll lands exactly on the total.
  return candidates[candidates.length - 1];
}

function rollAttachments(nodes: LoadoutNode[] | undefined, dead: Set<string>, rng: Rng): SimAttachment[] {
  const out: SimAttachment[] = [];
  for (const node of nodes || []) {
    if (dead.has(node.id)) continue;
    // 1 (and anything past it) is "always"; a part that is not rolled takes its own
    // attachments with it, because they would have had nothing to go on.
    if (node.chance > 0 && node.chance < 1 && rng() >= node.chance) continue;
    out.push({ type: (node.name || '').trim(), attachments: rollAttachments(node.attachments, dead, rng) });
  }
  return out;
}

function fillPoints(
  model: CarrierLootModel,
  validation: CarrierValidation,
  kind: CarrierListKind,
  rng: Rng,
  out: SimPointResult[],
): number {
  const points = pointsOf(model, kind);
  const entries = entriesOf(model, kind);
  const defaultMax = defaultMaxFor(kind);
  // How often each entry has been used in THIS opening, parallel to `entries`.
  const used = entries.map(() => 0);
  let spawned = 0;

  for (const tier of CARRIER_TIERS) {
    points.forEach((point, p) => {
      if (validation.deadPointIds.has(point.id) || parseTier(point.tier) !== tier) return;

      const base = { kind, pointId: point.id, pointNumber: p + 1, tier };

      if (!rollFill(model, tier, rng)) {
        out.push({ ...base, outcome: 'skipped' });
        return;
      }

      const picked = pickEntry(entries, validation.deadEntryIds, used, point.id, tier, defaultMax, rng);

      if (picked < 0) {
        out.push({ ...base, outcome: 'empty' });
        return;
      }

      used[picked]++;
      const entry = entries[picked];
      out.push({
        ...base,
        outcome: 'filled',
        entryId: entry.id,
        type: entry.type.trim(),
        attachments: rollAttachments(entry.attachments, validation.deadAttachmentIds, rng),
      });
      spawned++;
    });
  }

  return spawned;
}

/** One door opening. Says nothing about whether the mod is active; see `validation.state`. */
export function simulateOpening(model: CarrierLootModel, validation: CarrierValidation, rng: Rng = Math.random): SimOpening {
  const points: SimPointResult[] = [];
  const guns = fillPoints(model, validation, 'gun', rng, points);
  const items = fillPoints(model, validation, 'item', rng, points);
  return { points, guns, items };
}

export interface EntryOdds {
  kind: CarrierListKind;
  entryId: string;
  type: string;
  /** Share of openings in which at least one copy spawned. */
  appearRate: number;
  /** Mean copies per opening. */
  meanCopies: number;
  /** Most copies seen in a single opening. */
  maxCopies: number;
}

export interface PointOdds {
  kind: CarrierListKind;
  pointId: string;
  pointNumber: number;
  /** Share of openings in which the point held something. */
  fillRate: number;
}

export interface OpeningStats {
  runs: number;
  entries: EntryOdds[];
  points: PointOdds[];
  meanGuns: number;
  meanItems: number;
  minTotal: number;
  maxTotal: number;
}

/** Odds over many openings. Entries and points the mod ignores are listed at zero. */
export function aggregateOpenings(
  model: CarrierLootModel,
  validation: CarrierValidation,
  runs = 1000,
  rng: Rng = Math.random,
): OpeningStats {
  const appear = new Map<string, number>();
  const copies = new Map<string, number>();
  const most = new Map<string, number>();
  const filled = new Map<string, number>();
  let guns = 0;
  let items = 0;
  let minTotal = Infinity;
  let maxTotal = 0;

  for (let run = 0; run < runs; run++) {
    const opening = simulateOpening(model, validation, rng);
    const thisRun = new Map<string, number>();

    for (const point of opening.points) {
      if (point.outcome !== 'filled' || !point.entryId) continue;
      filled.set(point.pointId, (filled.get(point.pointId) ?? 0) + 1);
      thisRun.set(point.entryId, (thisRun.get(point.entryId) ?? 0) + 1);
    }

    for (const [entryId, count] of thisRun) {
      appear.set(entryId, (appear.get(entryId) ?? 0) + 1);
      copies.set(entryId, (copies.get(entryId) ?? 0) + count);
      most.set(entryId, Math.max(most.get(entryId) ?? 0, count));
    }

    guns += opening.guns;
    items += opening.items;
    minTotal = Math.min(minTotal, opening.guns + opening.items);
    maxTotal = Math.max(maxTotal, opening.guns + opening.items);
  }

  const n = Math.max(1, runs);

  return {
    runs,
    entries: CARRIER_KINDS.flatMap((kind) =>
      entriesOf(model, kind).map((entry) => ({
        kind,
        entryId: entry.id,
        type: entry.type.trim(),
        appearRate: (appear.get(entry.id) ?? 0) / n,
        meanCopies: (copies.get(entry.id) ?? 0) / n,
        maxCopies: most.get(entry.id) ?? 0,
      })),
    ),
    points: CARRIER_KINDS.flatMap((kind) =>
      pointsOf(model, kind).map((point, p) => ({
        kind,
        pointId: point.id,
        pointNumber: p + 1,
        fillRate: (filled.get(point.id) ?? 0) / n,
      })),
    ),
    meanGuns: guns / n,
    meanItems: items / n,
    minTotal: runs > 0 ? minTotal : 0,
    maxTotal,
  };
}
