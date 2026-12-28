import { describe, it, expect } from 'vitest';
import { parseCarrierLoot, validateCarrierLoot, type CarrierLootModel } from '../../src/utils/carrierLoot.ts';
import { simulateOpening, aggregateOpenings, type Rng } from '../../src/utils/carrierLootSimulator.ts';
import example from '../fixtures/carrier-loot.example.json';

/** Deterministic PRNG (mulberry32) so a failing odds assertion reproduces. */
function seeded(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const point = (tier: string) => ({ position: [0, 15, 0], orientation: [0, 0, 0], tier });

function config(over: Record<string, unknown>): CarrierLootModel {
  return parseCarrierLoot({
    enabled: 1, rare_fill_chance: 0.5, common_fill_chance: 0.5,
    gun_spawn_points: [], item_spawn_points: [], guns: [], items: [],
    ...over,
  });
}

const open = (model: CarrierLootModel, rng: Rng = seeded(1)) => simulateOpening(model, validateCarrierLoot(model), rng);
const odds = (model: CarrierLootModel, runs = 2000) => aggregateOpenings(model, validateCarrierLoot(model), runs, seeded(7));

describe('simulateOpening', () => {
  it('always fills a guaranteed point', () => {
    const model = config({ gun_spawn_points: [point('guaranteed')], guns: [{ type: 'M4A1' }] });
    for (let seed = 0; seed < 50; seed++) {
      const result = open(model, seeded(seed));
      expect(result.guns).toBe(1);
      expect(result.points[0]).toMatchObject({ outcome: 'filled', type: 'M4A1', pointNumber: 1, tier: 'guaranteed' });
    }
  });

  it('never fills a tier whose fill chance is 0, and always one at 1', () => {
    const never = config({ rare_fill_chance: 0, item_spawn_points: [point('rare'), point('rare')], items: [{ type: 'Rag' }] });
    const always = config({ rare_fill_chance: 1, item_spawn_points: [point('rare'), point('rare')], items: [{ type: 'Rag' }] });
    for (let seed = 0; seed < 50; seed++) {
      expect(open(never, seeded(seed)).items).toBe(0);
      expect(open(always, seeded(seed)).items).toBe(2);
    }
  });

  it('fills guns before items, and each list guaranteed, rare, common', () => {
    const model = config({
      rare_fill_chance: 1, common_fill_chance: 1,
      gun_spawn_points: [point('common'), point('guaranteed')],
      item_spawn_points: [point('rare'), point('guaranteed')],
      guns: [{ type: 'M4A1', max_count: 5 }], items: [{ type: 'Rag' }],
    });
    expect(open(model).points.map((p) => `${p.kind} ${p.pointNumber} ${p.tier}`)).toEqual([
      'gun 2 guaranteed', 'gun 1 common', 'item 2 guaranteed', 'item 1 rare',
    ]);
  });

  it('gives a pinned point only its pinned entries', () => {
    const model = config({
      gun_spawn_points: [point('guaranteed'), point('guaranteed')],
      guns: [{ type: 'Pinned', spawn_index: 1 }, { type: 'Free', weight: 1000 }],
    });
    for (let seed = 0; seed < 50; seed++) {
      const result = open(model, seeded(seed));
      expect(result.points.find((p) => p.pointNumber === 1)?.type).toBe('Pinned');
      // And a pinned entry never wanders onto another point.
      expect(result.points.find((p) => p.pointNumber === 2)?.type).toBe('Free');
    }
  });

  it('picks among several entries pinned to the same point', () => {
    const model = config({ gun_spawn_points: [point('guaranteed')], guns: [{ type: 'A', spawn_index: 1 }, { type: 'B', spawn_index: 1 }] });
    const stats = odds(model);
    expect(stats.entries[0].appearRate).toBeGreaterThan(0.4);
    expect(stats.entries[1].appearRate).toBeGreaterThan(0.4);
    expect(stats.entries[0].appearRate + stats.entries[1].appearRate).toBeCloseTo(1, 5);
  });

  it('leaves a point empty when every entry that could go there is at its limit', () => {
    // Guns default to one copy, so the second guaranteed point has nothing left to take:
    // the rare gun is not eligible there, and the mod does not borrow from another tier.
    const model = config({
      gun_spawn_points: [point('guaranteed'), point('guaranteed')],
      guns: [{ type: 'Free', tier: 'rare' }, { type: 'A', tier: 'guaranteed' }],
    });
    expect(open(model).points.map((p) => p.outcome)).toEqual(['filled', 'empty']);
  });

  it('only puts an entry on points of its own tier, and a tierless entry anywhere', () => {
    const model = config({
      rare_fill_chance: 1, common_fill_chance: 1,
      item_spawn_points: [point('guaranteed'), point('rare'), point('common')],
      items: [{ type: 'G', tier: 'guaranteed', max_count: 1 }, { type: 'R', tier: 'rare', max_count: 1 }, { type: 'C', tier: 'common', max_count: 1 }],
    });
    expect(open(model).points.map((p) => p.type)).toEqual(['G', 'R', 'C']);

    const anywhere = config({
      rare_fill_chance: 1, common_fill_chance: 1,
      item_spawn_points: [point('guaranteed'), point('rare'), point('common')],
      items: [{ type: 'Any' }],
    });
    expect(open(anywhere).points.map((p) => p.type)).toEqual(['Any', 'Any', 'Any']);
  });

  it('defaults to one copy of a gun and unlimited copies of an item', () => {
    const three = [point('guaranteed'), point('guaranteed'), point('guaranteed')];
    expect(open(config({ gun_spawn_points: three, guns: [{ type: 'M4A1' }] })).guns).toBe(1);
    expect(open(config({ item_spawn_points: three, items: [{ type: 'Rag' }] })).items).toBe(3);
  });

  it('respects max_count', () => {
    const three = [point('guaranteed'), point('guaranteed'), point('guaranteed')];
    expect(open(config({ gun_spawn_points: three, guns: [{ type: 'M4A1', max_count: 2 }] })).guns).toBe(2);
    expect(open(config({ item_spawn_points: three, items: [{ type: 'Rag', max_count: 1 }] })).items).toBe(1);
  });

  it('weights the pick', () => {
    const model = config({ item_spawn_points: [point('guaranteed')], items: [{ type: 'Heavy', weight: 9 }, { type: 'Light' }] });
    const stats = odds(model, 4000);
    expect(stats.entries[0].appearRate).toBeGreaterThan(0.87);
    expect(stats.entries[0].appearRate).toBeLessThan(0.93);
  });

  it('skips the rows the mod ignores', () => {
    const model = config({
      gun_spawn_points: [point('epic'), point('guaranteed')],
      guns: [{ type: 'Bad', tier: 'epic', weight: 1000 }, { type: 'Good' }],
    });
    const result = open(model);
    expect(result.points).toHaveLength(1);
    expect(result.points[0]).toMatchObject({ pointNumber: 2, type: 'Good' });
  });

  it('rolls each attachment on its own chance and drops a missed part with what is on it', () => {
    const model = config({
      gun_spawn_points: [point('guaranteed')],
      guns: [{ type: 'M4A1', attachments: [
        { type: 'Always' },
        { type: 'Optic', chance: 0.5, attachments: [{ type: 'Battery9V' }] },
      ] }],
    });
    let withOptic = 0;
    const runs = 2000;
    const rng = seeded(3);
    for (let i = 0; i < runs; i++) {
      const attachments = open(model, rng).points[0].attachments!;
      expect(attachments[0]).toEqual({ type: 'Always', attachments: [] });
      const optic = attachments.find((a) => a.type === 'Optic');
      if (optic) {
        withOptic++;
        expect(optic.attachments).toEqual([{ type: 'Battery9V', attachments: [] }]);
      } else {
        expect(attachments).toHaveLength(1);
      }
    }
    expect(withOptic / runs).toBeGreaterThan(0.45);
    expect(withOptic / runs).toBeLessThan(0.55);
  });

  it('does not attempt an attachment held at chance 0, because it is not saved', () => {
    const model = config({ gun_spawn_points: [point('guaranteed')], guns: [{ type: 'M4A1', attachments: [{ type: 'Off' }, { type: 'On' }] }] });
    model.guns[0].attachments[0].chance = 0;
    expect(open(model).points[0].attachments).toEqual([{ type: 'On', attachments: [] }]);
  });
});

describe('aggregateOpenings', () => {
  it('matches the fill chances on the example file', () => {
    const model = parseCarrierLoot(example);
    const stats = odds(model, 3000);
    const rate = (kind: string, tier: string) => {
      const points = (kind === 'gun' ? model.gunPoints : model.itemPoints);
      const ids = new Set(points.filter((p) => p.tier === tier).map((p) => p.id));
      const rows = stats.points.filter((p) => ids.has(p.pointId));
      return rows.reduce((sum, p) => sum + p.fillRate, 0) / rows.length;
    };
    expect(rate('gun', 'guaranteed')).toBe(1);
    expect(rate('item', 'guaranteed')).toBe(1);
    expect(rate('gun', 'rare')).toBeGreaterThan(0.47);
    expect(rate('gun', 'rare')).toBeLessThan(0.53);
    expect(rate('item', 'common')).toBeGreaterThan(0.81);
    expect(rate('item', 'common')).toBeLessThan(0.85);
    // Two guaranteed guns plus half of seven rare points.
    expect(stats.meanGuns).toBeGreaterThan(5.3);
    expect(stats.meanGuns).toBeLessThan(5.7);
  });

  it('lists ignored entries at zero rather than leaving them out', () => {
    const model = config({ gun_spawn_points: [point('guaranteed')], guns: [{ type: 'Bad', tier: 'epic' }, { type: 'Good' }] });
    const stats = odds(model, 50);
    expect(stats.entries.map((e) => [e.type, e.appearRate])).toEqual([['Bad', 0], ['Good', 1]]);
  });

  it('reports the spread of the total', () => {
    const model = config({ rare_fill_chance: 0.5, item_spawn_points: [point('guaranteed'), point('rare')], items: [{ type: 'Rag' }] });
    const stats = odds(model, 500);
    expect(stats.minTotal).toBe(1);
    expect(stats.maxTotal).toBe(2);
    expect(stats.meanItems).toBeGreaterThan(1.4);
    expect(stats.meanItems).toBeLessThan(1.6);
  });
});
