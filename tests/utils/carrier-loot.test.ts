import { describe, it, expect } from 'vitest';
import {
  parseCarrierLoot, serializeCarrierLoot, validateCarrierLoot, defaultCarrierLoot,
  parseTier, parseVec3, newPoint, newEntry,
  addPoint, removePoint, movePoint, transferPoint, transferEntry, duplicateEntry, entriesPinnedTo,
  securityDoorRows, securityDoorPoints, securityDoorToCarrierLoot,
  type CarrierLootModel, type CarrierEntry,
} from '../../src/utils/carrierLoot.ts';
import example from '../fixtures/carrier-loot.example.json';
import securityDoor from '../fixtures/security-door.example.json';

const point = (tier: string, x = 0) => ({ position: [x, 15, 0], orientation: [0, 0, 0], tier });

/** A small valid config: 2 gun points, 2 item points, entries pinned and unpinned. */
function small(over: Record<string, unknown> = {}) {
  return parseCarrierLoot({
    config_version: 1,
    enabled: true,
    log_verbose: false,
    rare_fill_chance: 0.5,
    common_fill_chance: 0.75,
    gun_spawn_points: [point('guaranteed', 1), point('rare', 2), point('common', 3)],
    item_spawn_points: [point('guaranteed', 4), point('common', 5)],
    guns: [
      { type: 'M4A1', tier: 'guaranteed' },
      { type: 'AKM', spawn_index: 2 },
      { type: 'Mosin9130', tier: 'common' },
    ],
    items: [{ type: 'Rag', tier: 'guaranteed' }, { type: 'Apple' }],
    ...over,
  });
}

const messages = (model: CarrierLootModel, opts = {}) => validateCarrierLoot(model, opts).issues.map((i) => i.message);

describe('parseTier', () => {
  it('is trimmed and case-insensitive, like the mod', () => {
    expect(parseTier(' Guaranteed ')).toBe('guaranteed');
    expect(parseTier('RARE')).toBe('rare');
  });

  it('separates "not set" from "unknown"', () => {
    expect(parseTier('')).toBe('none');
    expect(parseTier(undefined)).toBe('none');
    expect(parseTier('epic')).toBe('invalid');
  });
});

describe('parseVec3', () => {
  it('reads an Enforce vector array and DeerIsle\'s "x y z" string', () => {
    expect(parseVec3([1, 2, 3])).toEqual([1, 2, 3]);
    expect(parseVec3('13222.894531 15.0 15524.569336')).toEqual([13222.894531, 15, 15524.569336]);
  });

  it('refuses anything that is not three numbers', () => {
    expect(parseVec3([1, 2])).toBeNull();
    expect(parseVec3('1 two 3')).toBeNull();
    expect(parseVec3(null)).toBeNull();
  });
});

describe('round-trip', () => {
  it("writes the mod's example file back unchanged", () => {
    expect(serializeCarrierLoot(parseCarrierLoot(example))).toEqual(example);
  });

  it('keeps boolean flags boolean and numeric flags numeric', () => {
    expect(serializeCarrierLoot(parseCarrierLoot({ ...example, enabled: true })).enabled).toBe(true);
    const numeric = serializeCarrierLoot(parseCarrierLoot({ ...example, enabled: 1, log_verbose: 0 }));
    expect(numeric.enabled).toBe(1);
    expect(numeric.log_verbose).toBe(0);
  });

  it('writes a new file the way the mod does: flags as 0/1, switched off, empty lists', () => {
    expect(serializeCarrierLoot(defaultCarrierLoot())).toEqual({
      config_version: 1, enabled: 0, log_verbose: 0, rare_fill_chance: 0.5, common_fill_chance: 0.75,
      gun_spawn_points: [], item_spawn_points: [], guns: [], items: [],
    });
  });

  it('carries through top-level keys it does not know', () => {
    const out = serializeCarrierLoot(parseCarrierLoot({ ...example, future_setting: { a: 1 } }));
    expect(out.future_setting).toEqual({ a: 1 });
  });

  it('survives a file with its lists removed', () => {
    const model = parseCarrierLoot({ enabled: 1 });
    expect(model.guns).toEqual([]);
    expect(model.itemPoints).toEqual([]);
    expect(model.rareFillChance).toBe(0.5);
  });

  it('leaves optional numbers out rather than writing the 0 that means "not set"', () => {
    const out = serializeCarrierLoot(small());
    expect(out.guns).toEqual([
      { type: 'M4A1', tier: 'guaranteed' },
      { type: 'AKM', spawn_index: 2 },
      { type: 'Mosin9130', tier: 'common' },
    ]);
  });
});

describe('attachment chance', () => {
  const withAttachments = (attachments: unknown[]) => small({ guns: [{ type: 'M4A1', attachments }] });

  it('reads a missing or zero chance as always', () => {
    const model = withAttachments([{ type: 'A' }, { type: 'B', chance: 0 }, { type: 'C', chance: 0.25 }]);
    expect(model.guns[0].attachments.map((a) => a.chance)).toEqual([1, 1, 0.25]);
  });

  it('writes a chance only when it is strictly between 0 and 1', () => {
    const model = withAttachments([{ type: 'A' }, { type: 'C', chance: 0.25, attachments: [{ type: 'D' }] }]);
    expect(serializeCarrierLoot(model).guns).toEqual([
      { type: 'M4A1', attachments: [{ type: 'A' }, { type: 'C', chance: 0.25, attachments: [{ type: 'D' }] }] },
    ]);
  });

  // The mod reads chance 0 as "always", so writing the 0 the user set would invert it.
  it('leaves out an attachment held at chance 0, with whatever is on it', () => {
    const model = withAttachments([{ type: 'A' }, { type: 'Optic', attachments: [{ type: 'Battery9V' }] }]);
    model.guns[0].attachments[1].chance = 0;
    expect(serializeCarrierLoot(model).guns).toEqual([{ type: 'M4A1', attachments: [{ type: 'A' }] }]);
    expect(messages(model).some((m) => m.includes("'Optic'") && m.includes('left out of the saved file'))).toBe(true);
  });
});

describe('pins follow their point', () => {
  const pinnedIndex = (model: CarrierLootModel) => (serializeCarrierLoot(model).guns as any[])[1].spawn_index;

  it('resolves spawn_index (1-based) to the point it names', () => {
    const model = small();
    expect(model.guns[1].pinPointId).toBe(model.gunPoints[1].id);
    expect(pinnedIndex(model)).toBe(2);
  });

  it('renumbers the pin when a point before it is deleted', () => {
    const model = small();
    expect(pinnedIndex(removePoint(model, 'gun', model.gunPoints[0].id))).toBe(1);
  });

  it('renumbers the pin when a point is inserted before it', () => {
    const model = small();
    expect(pinnedIndex(addPoint(model, 'gun', newPoint('common'), model.gunPoints[0].id))).toBe(3);
  });

  it('renumbers the pin when its point is moved', () => {
    const model = small();
    expect(pinnedIndex(movePoint(model, 'gun', model.gunPoints[1].id, 1))).toBe(3);
  });

  it('unpins the entry, and keeps it, when its point is deleted', () => {
    const model = small();
    const next = removePoint(model, 'gun', model.gunPoints[1].id);
    expect(next.guns).toHaveLength(3);
    expect(next.guns[1].pinPointId).toBeNull();
    expect(pinnedIndex(next)).toBeUndefined();
  });

  it('drops the pin when the point moves to the other list', () => {
    const model = small();
    const id = model.gunPoints[1].id;
    const next = transferPoint(model, 'gun', id);
    expect(next.gunPoints).toHaveLength(2);
    expect(next.itemPoints[next.itemPoints.length - 1].id).toBe(id);
    expect(entriesPinnedTo(next, 'gun', id)).toEqual([]);
    expect(entriesPinnedTo(next, 'item', id)).toEqual([]);
  });

  it('drops the pin when the entry moves to the other list', () => {
    const model = small();
    const next = transferEntry(model, 'gun', model.guns[1].id);
    expect(next.guns).toHaveLength(2);
    const moved = next.items[next.items.length - 1];
    expect(moved.type).toBe('AKM');
    expect(moved.pinPointId).toBeNull();
  });

  it('keeps a spawn_index that names no point, so it is reported instead of vanishing', () => {
    const model = small({ guns: [{ type: 'M4A1', spawn_index: 9 }] });
    expect(model.guns[0].pinPointId).toBeNull();
    expect(serializeCarrierLoot(model).guns).toEqual([{ type: 'M4A1', spawn_index: 9 }]);
    const result = validateCarrierLoot(model);
    expect(result.deadEntryIds.has(model.guns[0].id)).toBe(true);
    expect(result.issues.some((i) => i.message.includes('spawn_index 9') && i.message.includes('3 gun point(s)'))).toBe(true);
  });
});

describe('duplicateEntry', () => {
  it('copies the entry after the original with fresh ids all the way down', () => {
    const model = small({ guns: [{ type: 'M4A1', attachments: [{ type: 'M68Optic', attachments: [{ type: 'Battery9V' }] }] }] });
    const { model: next, id } = duplicateEntry(model, 'gun', model.guns[0].id);
    expect(next.guns).toHaveLength(2);
    expect(next.guns[1].id).toBe(id);
    expect(next.guns[1].attachments[0].id).not.toBe(next.guns[0].attachments[0].id);
    expect(next.guns[1].attachments[0].attachments[0].id).not.toBe(next.guns[0].attachments[0].attachments[0].id);
    expect(serializeCarrierLoot(next).guns).toEqual([
      { type: 'M4A1', attachments: [{ type: 'M68Optic', attachments: [{ type: 'Battery9V' }] }] },
      { type: 'M4A1', attachments: [{ type: 'M68Optic', attachments: [{ type: 'Battery9V' }] }] },
    ]);
  });
});

describe('validateCarrierLoot', () => {
  it("has nothing to say about the mod's example file", () => {
    const result = validateCarrierLoot(parseCarrierLoot(example));
    expect(result.issues).toEqual([]);
    expect(result.state).toBe('active');
  });

  it('reports "disabled" for a switched-off file but still checks it', () => {
    const model = small({ enabled: 0, gun_spawn_points: [point('epic')] });
    const result = validateCarrierLoot(model);
    expect(result.state).toBe('disabled');
    expect(result.issues.some((i) => i.message.includes("unknown tier 'epic'"))).toBe(true);
  });

  it('falls back to DeerIsle when nothing is usable', () => {
    const result = validateCarrierLoot(small({ gun_spawn_points: [], item_spawn_points: [] }));
    expect(result.state).toBe('fallback');
    expect(result.issues[0]).toMatchObject({ severity: 'error', scope: 'general' });
  });

  it('stays active when only one half is usable', () => {
    expect(validateCarrierLoot(small({ item_spawn_points: [], items: [] })).state).toBe('active');
  });

  it('marks a point with a missing or unknown tier as never used', () => {
    const model = small({ gun_spawn_points: [point(''), point('epic'), point('rare')] , guns: [{ type: 'M4A1' }] });
    const result = validateCarrierLoot(model);
    expect([...result.deadPointIds]).toEqual([model.gunPoints[0].id, model.gunPoints[1].id]);
    expect(result.issues.filter((i) => i.pointId).map((i) => i.severity)).toEqual(['error', 'error']);
  });

  it('ignores an entry with no class name or an unknown tier', () => {
    const model = small({ guns: [{ type: '  ' }, { type: 'M4A1', tier: 'epic' }, { type: 'AKM' }] });
    const result = validateCarrierLoot(model);
    expect([...result.deadEntryIds]).toEqual([model.guns[0].id, model.guns[1].id]);
  });

  it('ignores an entry pinned to an unusable point', () => {
    const model = small({ gun_spawn_points: [point('')], guns: [{ type: 'M4A1', spawn_index: 1 }] });
    const result = validateCarrierLoot(model);
    expect(result.deadEntryIds.has(model.guns[0].id)).toBe(true);
    expect(result.issues.some((i) => i.message.includes('pinned to gun point #1, which is unusable'))).toBe(true);
  });

  it('warns when a pinned entry names a different tier from its point, without ignoring it', () => {
    const model = small({ guns: [{ type: 'M4A1', tier: 'guaranteed', spawn_index: 2 }] });
    const result = validateCarrierLoot(model);
    expect(result.deadEntryIds.size).toBe(0);
    expect(result.issues.some((i) => i.severity === 'warn' && i.message.includes("says tier 'guaranteed' but is pinned to a 'rare' point"))).toBe(true);
  });

  it('warns about a tier that has entries but no points', () => {
    const model = small({ gun_spawn_points: [point('guaranteed')], guns: [{ type: 'M4A1', tier: 'rare' }, { type: 'AKM', tier: 'guaranteed' }] });
    expect(messages(model)).toContain("1 gun entry has tier 'rare' but there is no rare gun point. They will never spawn.");
  });

  it('warns about free points nothing can go on', () => {
    const model = small({ gun_spawn_points: [point('guaranteed'), point('common')], guns: [{ type: 'M4A1', tier: 'guaranteed' }] });
    expect(messages(model)).toContain('1 common gun point(s) have no entry that can go there. They will stay empty.');
  });

  it('does not count a pinned point as free', () => {
    const model = small({ gun_spawn_points: [point('guaranteed'), point('common')], guns: [{ type: 'M4A1', tier: 'guaranteed' }, { type: 'AKM', spawn_index: 2 }] });
    expect(messages(model)).toEqual([]);
  });

  it('warns when guaranteed entries outnumber the free guaranteed points', () => {
    const model = small({ gun_spawn_points: [point('guaranteed')], guns: [{ type: 'M4A1', tier: 'guaranteed' }, { type: 'AKM', tier: 'guaranteed' }] });
    expect(messages(model)).toContain('2 guaranteed gun entries share 1 free guaranteed point(s). Not all of them can spawn in one opening.');
  });

  it('warns about a fill chance outside 0 to 1', () => {
    const result = validateCarrierLoot(small({ rare_fill_chance: 1.5, common_fill_chance: -0.1 }));
    expect(result.issues.filter((i) => i.scope === 'general')).toHaveLength(2);
  });

  it('warns about negative weight and max count', () => {
    const texts = messages(small({ guns: [{ type: 'M4A1', weight: -1, max_count: -2 }] }));
    expect(texts.some((m) => m.includes('negative weight'))).toBe(true);
    expect(texts.some((m) => m.includes('negative max count'))).toBe(true);
  });

  it('reports a nested attachment with the path to it', () => {
    const model = small({ guns: [{ type: 'M4A1', attachments: [{ type: 'M68Optic', attachments: [{ type: '' }] }] }] });
    const result = validateCarrierLoot(model);
    expect(result.issues.some((i) => i.message === "An attachment of gun entry #1 'M4A1' > 'M68Optic' has no class name. It is ignored.")).toBe(true);
    expect(result.deadAttachmentIds.has(model.guns[0].attachments[0].attachments[0].id)).toBe(true);
  });

  describe('class names against the catalog', () => {
    const known = new Set(['M4A1', 'AKM', 'Mosin9130', 'Rag', 'Apple']);
    const classKnown = (name: string) => known.has(name);

    it('warns about a class the catalog does not have, without ignoring the entry', () => {
      const model = small({ guns: [{ type: 'M4A11', attachments: [{ type: 'Nope' }] }] });
      const result = validateCarrierLoot(model, { classKnown });
      expect(result.deadEntryIds.size).toBe(0);
      expect(result.issues.filter((i) => i.message.includes('not in the item catalog or types.xml')).map((i) => i.severity)).toEqual(['warn', 'warn']);
    });

    it('stays quiet when there is no catalog to ask', () => {
      const model = small({ guns: [{ type: 'M4A11' }] });
      expect(messages(model, { classKnown: () => undefined }).filter((m) => m.includes('catalog'))).toEqual([]);
    });
  });
});

describe('import from SecurityDoorConfig.json', () => {
  const guns = new Set(['jmc_SnowOwl', 'jmc_Prototype_White', 'ddu_SA58', 'ddu_M249', 'ddu_DVL', 'ddu_HK417', 'ddu_SVT40', 'ddu_M110', 'ddu_M200']);
  const isGun = (type: string) => guns.has(type);
  const find = (list: CarrierEntry[], type: string, tier?: string) => list.find((e) => e.type === type && (tier === undefined || e.tier === tier));

  it('lists each class once per source with its copy count', () => {
    const rows = securityDoorRows(securityDoor);
    expect(rows.find((r) => r.type === 'jmc_SnowOwl_Ammo')).toEqual({ type: 'jmc_SnowOwl_Ammo', source: 'guaranteed', copies: 4 });
    // The same class in two of DeerIsle's lists is two rows, because they mean different things.
    expect(rows.filter((r) => r.type === 'HDSN_BreachingChargeHeavy').map((r) => [r.source, r.copies])).toEqual([['semi', 1], ['random', 2]]);
  });

  it('reads the "x y z" spawn points', () => {
    const points = securityDoorPoints(securityDoor);
    expect(points).toHaveLength(76);
    expect(points[0]).toEqual([13222.894531, 15, 15524.569336]);
  });

  it('sorts loot into guns and items with tiers from the source list', () => {
    const model = securityDoorToCarrierLoot(securityDoor, isGun);
    expect(model.guns.map((g) => [g.type, g.tier])).toEqual([
      ['jmc_SnowOwl', 'guaranteed'], ['jmc_Prototype_White', 'guaranteed'],
      ['ddu_SA58', 'rare'], ['ddu_M249', 'rare'], ['ddu_DVL', 'rare'], ['ddu_HK417', 'rare'],
      ['ddu_SVT40', 'rare'], ['ddu_M110', 'rare'], ['ddu_M200', 'rare'],
    ]);
    expect(find(model.items, 'HDSN_BreachingChargeHeavy', 'rare')).toBeTruthy();
    expect(find(model.items, 'HDSN_BreachingChargeHeavy', 'common')?.weight).toBe(2);
  });

  it('turns repeats into copies for guaranteed loot and into weight for random loot', () => {
    const model = securityDoorToCarrierLoot(securityDoor, isGun);
    expect(find(model.items, 'jmc_SnowOwl_Ammo')).toMatchObject({ tier: 'guaranteed', maxCount: 4, weight: 0 });
    expect(find(model.items, 'jmc_SnowOwl_Optic')).toMatchObject({ tier: 'guaranteed', maxCount: 1 });
    expect(find(model.items, 'Mag_SVD_10Rnd')).toMatchObject({ tier: 'common', weight: 4, maxCount: 0 });
    expect(find(model.items, 'Mag_FAL_20Rnd')).toMatchObject({ tier: 'common', weight: 0 });
    expect(find(model.guns, 'jmc_SnowOwl')?.maxCount).toBe(0);
  });

  it('hands out the points: guns first, then one guaranteed point per guaranteed copy', () => {
    const model = securityDoorToCarrierLoot(securityDoor, isGun);
    const tiers = (list: { tier: string }[]) => ['guaranteed', 'rare', 'common'].map((t) => list.filter((p) => p.tier === t).length);
    expect(tiers(model.gunPoints)).toEqual([2, 7, 0]);
    // 10 guaranteed copies (2 optics, 2 + 2 magazines, 4 ammo), 1 rare entry, the other 56 common.
    expect(tiers(model.itemPoints)).toEqual([10, 1, 56]);
    expect(model.gunPoints.length + model.itemPoints.length).toBe(76);
    expect(model.gunPoints[0].position).toEqual([13222.894531, 15, 15524.569336]);
  });

  it('derives the fill chances from DeerIsle\'s counts', () => {
    const model = securityDoorToCarrierLoot(securityDoor, isGun);
    expect(model.rareFillChance).toBe(0.5); // 4 of 8 semi-guaranteed options
    expect(model.commonFillChance).toBe(0.89); // 50 random items over 56 common points
  });

  it('produces a config the mod would accept', () => {
    const model = { ...securityDoorToCarrierLoot(securityDoor, isGun), enabled: true };
    const result = validateCarrierLoot(model);
    expect(result.issues).toEqual([]);
    expect(result.state).toBe('active');
  });

  it('leaves the switch and unknown keys of the current config alone', () => {
    const base = { ...defaultCarrierLoot(), enabled: true, logVerbose: true, extra: { keep: 1 } };
    const model = securityDoorToCarrierLoot(securityDoor, isGun, base);
    expect(model).toMatchObject({ enabled: true, logVerbose: true, extra: { keep: 1 } });
  });

  it('keeps the current fill chances when DeerIsle\'s file gives nothing to derive them from', () => {
    const model = securityDoorToCarrierLoot({ carrier_loot_spawnpoints: [] }, isGun);
    expect(model.rareFillChance).toBe(0.5);
    expect(model.commonFillChance).toBe(0.75);
    expect(newEntry().weight).toBe(0);
  });
});
