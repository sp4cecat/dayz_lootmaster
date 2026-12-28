import { describe, it, expect } from 'vitest';
import type { FoundItem, ItemActionResult } from '../../src/types/items';
import {
  CARGO_PREVIEW_MAX, EXPIRE_SOON_SECONDS, attachmentsNotListed, contentsCountText, contentsSummary,
  describeDespawn, describeLocation, describeSpawn, filterByPlace, findSummary, formatAge,
  formatCountdown, groupContentsSummary, isContainerItem, nameClasses, normalizeFoundItem,
  groupItems, holderLabel, isDestructiveItemAction, isItemClassName, itemActionConfirm,
  itemFinderMessage, itemPlace, sanitizeItemClasses,
  locationText, mergeItemActionResults, placeCounts, placeSentence, pruneSelection, conditionText,
  quantityText, slotIndex, summariseItemAction, toggleSelection, worstDamageState, type ItemPlace,
} from '../../src/utils/itemFinder';
import { damageColor, healthLevelLabel, markerColor } from '../../src/utils/itemCondition';

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;

/** A clock that does not depend on the machine's locale or timezone. */
const clock = (ts: number) => `T-${Math.round((NOW - ts) / MIN)}m`;

let nextIid = 1;
function item(over: Partial<FoundItem> = {}): FoundItem {
  const iid = over.iid ?? nextIid++;
  return {
    id: `s1:${iid}`,
    iid,
    cls: 'M4A1',
    displayName: 'M4-A1',
    pos: [1000, 5, 2000],
    where: 'ground',
    rootKind: 'self',
    rootCls: null,
    holderId: null,
    holderName: null,
    health01: 1,
    healthLevel: 0,
    damageState: 'pristine',
    quantity: null,
    quantityMax: null,
    lifetime: 3600,
    lifetimeMax: 14400,
    expiresAt: NOW + HOUR,
    origin: 'ce',
    bornAt: NOW - 2 * HOUR - 4 * MIN,
    lifetimeRefreshedAgo: null,
    fresh: false,
    attachments: [],
    attachmentCount: 0,
    cargo: [],
    cargoCount: null,
    ...over,
  };
}

const inBarrel = (over: Partial<FoundItem> = {}) =>
  item({ where: 'cargo', rootKind: 'container', rootCls: 'Barrel_Green', ...over });
const onPlayer = (over: Partial<FoundItem> = {}) => item({
  where: 'cargo', rootKind: 'player', rootCls: 'SurvivorM_Mirek',
  holderId: '76500000000000001', holderName: 'Alice', lifetime: null, expiresAt: null, ...over,
});

describe('where an item is', () => {
  it('is decided by the hierarchy root, not by how the item sits in its parent', () => {
    expect(itemPlace(item())).toBe('ground');
    expect(itemPlace(inBarrel())).toBe('stored');
    expect(itemPlace(item({ rootKind: 'vehicle', where: 'attachment' }))).toBe('stored');
    // An attachment on a rifle on someone's back is carried, not "attached".
    expect(itemPlace(onPlayer({ where: 'attachment' }))).toBe('carried');
  });

  it('draws an unrecognised root rather than filtering it away', () => {
    expect(itemPlace({ rootKind: 'something-new' as never })).toBe('ground');
  });

  it('filters by place, and returns the same array when nothing is filtered', () => {
    const items = [item(), inBarrel(), onPlayer()];
    const all = new Set<ItemPlace>(['ground', 'stored', 'carried']);
    expect(filterByPlace(items, all)).toBe(items);
    expect(filterByPlace(items, new Set<ItemPlace>(['carried'])).map(i => i.rootKind)).toEqual(['player']);
    expect(filterByPlace(items, new Set<ItemPlace>())).toEqual([]);
  });

  it('counts by place and words the breakdown, dropping empty parts', () => {
    const counts = placeCounts([item(), item(), inBarrel(), onPlayer()]);
    expect(counts).toEqual({ ground: 2, stored: 1, carried: 1 });
    expect(placeSentence(counts)).toBe('1 carried by players, 1 inside a container or vehicle, 2 on the ground');
    expect(placeSentence({ ground: 3, stored: 0, carried: 0 })).toBe('3 on the ground');
  });

  it('words the location', () => {
    expect(locationText(item())).toBe('On the ground');
    expect(locationText(inBarrel())).toBe('In Barrel_Green');
    expect(locationText(item({ rootKind: 'vehicle', rootCls: null }))).toBe('In a vehicle');
    expect(locationText(onPlayer())).toBe('Carried by Alice');
    expect(locationText(onPlayer({ where: 'hands' }))).toBe('Carried by Alice (in hands)');
    // A steam64 is better than nothing when the name did not resolve.
    expect(locationText(onPlayer({ holderName: null }))).toBe('Carried by 76500000000000001');
  });

  it('names a holder with no identity as an AI or a body', () => {
    const anon = onPlayer({ holderId: null, holderName: null });
    expect(holderLabel(anon)).toBeNull();
    expect(locationText(anon)).toBe('Carried by a character (AI or body)');
  });

  it('gives the stat card a holder by name with the steam64 beneath', () => {
    expect(describeLocation(onPlayer({ where: 'hands' }))).toEqual({
      text: 'Carried by Alice (in hands)', notes: ['Steam64 76500000000000001'],
    });
    // The id is already the text when the name did not resolve: not said twice.
    expect(describeLocation(onPlayer({ holderName: null }))).toEqual({
      text: 'Carried by 76500000000000001', notes: [],
    });
    expect(describeLocation(onPlayer({ holderId: null, holderName: null })).notes).toEqual([]);
    // Only a carried item has a holder worth naming.
    expect(describeLocation(inBarrel({ holderId: '76500000000000001', holderName: 'Alice' }))).toEqual({
      text: 'In Barrel_Green', notes: [],
    });
    expect(describeLocation(item())).toEqual({ text: 'On the ground', notes: [] });
  });
});

describe('attachments and contents', () => {
  /** An item as it comes off the wire, where the four fields may be anything or absent. */
  const wire = (fields: Record<string, unknown>): FoundItem => {
    const { attachments, attachmentCount, cargo, cargoCount, ...bare } = item();
    void attachments; void attachmentCount; void cargo; void cargoCount;
    return { ...bare, ...fields } as unknown as FoundItem;
  };
  const settled = (fields: Record<string, unknown>) => {
    const { attachments, attachmentCount, cargo, cargoCount } = normalizeFoundItem(wire(fields));
    return { attachments, attachmentCount, cargo, cargoCount };
  };

  it('reads an older answer as nothing attached and not a container', () => {
    expect(settled({})).toEqual({ attachments: [], attachmentCount: 0, cargo: [], cargoCount: null });
    // Not an EMPTY container — that would be a claim about the object.
    expect(isContainerItem(normalizeFoundItem(wire({})))).toBe(false);
  });

  it('keeps what a current answer says, and leaves the rest of the item alone', () => {
    const raw = wire({
      attachments: ['M4_OEBttstck', 'ACOGOptic'], attachmentCount: 3,
      cargo: ['Nail', 'Rag'], cargoCount: 23,
    });
    const out = normalizeFoundItem(raw);
    expect(out.attachments).toEqual(['M4_OEBttstck', 'ACOGOptic']);
    expect(out.attachmentCount).toBe(3);
    expect(out.cargo).toEqual(['Nail', 'Rag']);
    expect(out.cargoCount).toBe(23);
    expect(out.id).toBe(raw.id);
    expect(out.pos).toBe(raw.pos);
  });

  it('tells an empty container from something that is not one', () => {
    expect(settled({ cargo: [], cargoCount: 0 }).cargoCount).toBe(0);
    expect(settled({ cargo: [], cargoCount: null }).cargoCount).toBeNull();
    expect(isContainerItem({ cargoCount: 0 })).toBe(true);
    expect(isContainerItem({ cargoCount: null })).toBe(false);
  });

  it('never lets a count fall below its own list, and never lists more than five in cargo', () => {
    expect(settled({ attachments: ['A', 'B', 'C'], attachmentCount: 1 }).attachmentCount).toBe(3);
    expect(settled({ attachments: ['A'] }).attachmentCount).toBe(1);
    const seven = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
    expect(settled({ cargo: seven, cargoCount: 7 })).toMatchObject({
      cargo: seven.slice(0, CARGO_PREVIEW_MAX), cargoCount: 7,
    });
    // Listed but not counted: evidently a container, of at least these.
    expect(settled({ cargo: ['A', 'B'] }).cargoCount).toBe(2);
    expect(settled({ cargo: ['A', 'B'], cargoCount: 1 }).cargoCount).toBe(2);
  });

  it('survives fields of the wrong shape', () => {
    expect(settled({
      attachments: 'M4_OEBttstck', attachmentCount: '3', cargo: [null, 7, '', 'Nail'], cargoCount: -1,
    })).toEqual({ attachments: [], attachmentCount: 0, cargo: ['Nail'], cargoCount: 1 });
    expect(settled({ attachmentCount: Number.NaN, cargoCount: Number.POSITIVE_INFINITY }))
      .toEqual({ attachments: [], attachmentCount: 0, cargo: [], cargoCount: null });
  });

  it('counts the attachments the mod did not list', () => {
    expect(attachmentsNotListed({ attachments: ['A', 'B'], attachmentCount: 14 })).toBe(12);
    expect(attachmentsNotListed({ attachments: ['A', 'B'], attachmentCount: 2 })).toBe(0);
    expect(attachmentsNotListed({ attachments: [], attachmentCount: 0 })).toBe(0);
  });

  it('heads the contents with how much of it is listed', () => {
    const five = ['A', 'B', 'C', 'D', 'E'];
    expect(contentsCountText({ cargo: five, cargoCount: 23 })).toBe('5 of 23 items');
    expect(contentsCountText({ cargo: five, cargoCount: 5 })).toBe('5 items');
    expect(contentsCountText({ cargo: ['A'], cargoCount: 1 })).toBe('1 item');
    expect(contentsCountText({ cargo: [], cargoCount: 0 })).toBe('Empty');
    // A count with no list (it should not happen) is still just a count.
    expect(contentsCountText({ cargo: [], cargoCount: 9 })).toBe('9 items');
    // Not a container: no heading, and so no section.
    expect(contentsCountText({ cargo: [], cargoCount: null })).toBeNull();
  });

  it('sums an item up in one line, and says nothing when there is nothing to say', () => {
    expect(contentsSummary({ attachmentCount: 3, cargoCount: 23 })).toBe('3 attachments · 23 items inside');
    expect(contentsSummary({ attachmentCount: 1, cargoCount: null })).toBe('1 attachment');
    expect(contentsSummary({ attachmentCount: 0, cargoCount: 1 })).toBe('1 item inside');
    expect(contentsSummary({ attachmentCount: 2, cargoCount: 0 })).toBe('2 attachments · empty');
    // An empty container is a finding; a bare item is not.
    expect(contentsSummary({ attachmentCount: 0, cargoCount: 0 })).toBe('empty');
    expect(contentsSummary({ attachmentCount: 0, cargoCount: null })).toBeNull();
  });

  it('totals a grouped marker, and marks the line as a total', () => {
    const chest = { attachmentCount: 0, cargoCount: 20 };
    const rifle = { attachmentCount: 3, cargoCount: null };
    const bare = { attachmentCount: 0, cargoCount: null };
    const empty = { attachmentCount: 0, cargoCount: 0 };
    expect(groupContentsSummary([chest, { attachmentCount: 1, cargoCount: 3 }]))
      .toBe('In total: 1 attachment · 23 items inside');
    expect(groupContentsSummary([rifle, rifle, bare])).toBe('In total: 6 attachments');
    // Empty is said of the group only when every container in it is.
    expect(groupContentsSummary([empty, empty])).toBe('All empty');
    expect(groupContentsSummary([empty, chest])).toBe('In total: 20 items inside');
    expect(groupContentsSummary([{ attachmentCount: 2, cargoCount: 0 }, { attachmentCount: 1, cargoCount: 0 }]))
      .toBe('In total: 3 attachments · all empty');
    // One item reads exactly as it would on its own.
    expect(groupContentsSummary([chest])).toBe('20 items inside');
    expect(groupContentsSummary([bare, bare])).toBeNull();
    expect(groupContentsSummary([])).toBeNull();
  });

  it('names classes from the catalog, falling back to the class itself', () => {
    const catalog: Record<string, string | null> = { Nail: 'Nails', Rag: ' Rag ', Mystery: null, Blank: '' };
    const lookup = (cls: string) => catalog[cls];
    expect(nameClasses(['Nail', 'Rag', 'Mystery', 'Blank', 'Unlisted', 'Nail'], lookup)).toEqual([
      { cls: 'Nail', displayName: 'Nails' },
      // A display name that only repeats the class is not shown twice.
      { cls: 'Rag', displayName: null },
      { cls: 'Mystery', displayName: null },
      { cls: 'Blank', displayName: null },
      { cls: 'Unlisted', displayName: null },
      // Duplicates stay: two nail boxes are two things in the chest.
      { cls: 'Nail', displayName: 'Nails' },
    ]);
  });
});

describe('search summary', () => {
  it('says how many were found and how many markers they make', () => {
    expect(findSummary(5, 5, 4)).toBe('5 items found, drawn as 4 markers on the map.');
    expect(findSummary(1, 1, 1)).toBe('1 item found, drawn as 1 marker on the map.');
  });

  it('says when the filter is hiding some of them', () => {
    expect(findSummary(5, 4, 3)).toBe('5 items found; the filter shows 4, drawn as 3 markers on the map.');
    expect(findSummary(5, 0, 0)).toBe('5 items found; the filter shows 0, drawn as 0 markers on the map.');
  });

  it('says plainly when there is nothing', () => {
    expect(findSummary(0, 0, 0)).toContain('Nothing found');
  });
});

describe('grouping', () => {
  it('collapses items of one class that share a position', () => {
    const groups = groupItems([
      item({ iid: 1, pos: [1000, 5, 2000] }),
      item({ iid: 2, pos: [1000.1, 5, 2000.2] }),   // same half-metre cell
      item({ iid: 3, pos: [1000, 5, 2001] }),       // a metre away
    ]);
    expect(groups.map(g => g.items.map(i => i.iid))).toEqual([[1, 2], [3]]);
  });

  it('never merges two classes, even on the same spot', () => {
    const groups = groupItems([
      item({ iid: 1, cls: 'M4A1' }),
      item({ iid: 2, cls: 'AKM' }),
      item({ iid: 3, cls: 'm4a1' }),   // the class is compared case-blind
    ]);
    expect(groups.map(g => [g.cls, g.items.length])).toEqual([['M4A1', 2], ['AKM', 1]]);
  });

  it('ignores height — two floors overlap on a top-down map anyway', () => {
    expect(groupItems([item({ pos: [10, 0, 10] }), item({ pos: [10, 12, 10] })])).toHaveLength(1);
  });

  it('gives every group a distinct, stable key', () => {
    const items = [item({ iid: 1 }), item({ iid: 2, pos: [50, 0, 50] }), item({ iid: 3, cls: 'AKM' })];
    const keys = groupItems(items).map(g => g.key);
    expect(new Set(keys).size).toBe(3);
    expect(groupItems(items).map(g => g.key)).toEqual(keys);
  });

  it('reports the worst condition in a group', () => {
    expect(worstDamageState([
      item({ healthLevel: 0, damageState: 'pristine' }),
      item({ healthLevel: 3, damageState: 'badly_damaged' }),
      item({ healthLevel: 1, damageState: 'worn' }),
    ])).toBe('badly_damaged');
    expect(worstDamageState([item({ healthLevel: null, damageState: 'unknown' })])).toBe('unknown');
  });
});

describe('slot colours', () => {
  it('follows the order of the searched classes, case-blind', () => {
    expect(slotIndex(['M4A1', 'AKM'], 'akm')).toBe(1);
    expect(slotIndex(['M4A1', 'AKM'], 'M4A1')).toBe(0);
    // A class the search did not name still gets a colour.
    expect(slotIndex(['M4A1'], 'Nail')).toBe(0);
  });
});

describe('selection', () => {
  it('prunes ids that are no longer on offer', () => {
    const pruned = pruneSelection(new Set(['a', 'b', 'c']), new Set(['a', 'c', 'd']));
    expect([...pruned]).toEqual(['a', 'c']);
  });

  it('returns the same set when nothing was dropped, so a setter can bail out', () => {
    const selected = new Set(['a', 'b']);
    expect(pruneSelection(selected, new Set(['a', 'b', 'c']))).toBe(selected);
    const empty = new Set<string>();
    expect(pruneSelection(empty, new Set(['a']))).toBe(empty);
  });

  it('toggles a marker in and out of the set', () => {
    const one = toggleSelection(new Set(['a']), ['b']);
    expect([...one]).toEqual(['a', 'b']);
    expect([...toggleSelection(one, ['b'])]).toEqual(['a']);
  });

  it('completes a part-selected group rather than removing the part', () => {
    const next = toggleSelection(new Set(['a']), ['a', 'b']);
    expect([...next].sort()).toEqual(['a', 'b']);
    expect(toggleSelection(next, ['a', 'b']).size).toBe(0);
  });
});

describe('durations', () => {
  it('formats a coarse age in at most two units', () => {
    expect(formatAge(45)).toBe('45 s');
    expect(formatAge(12 * 60 + 20)).toBe('12 m');
    expect(formatAge(2 * 3600 + 4 * 60)).toBe('2 h 4 m');
    expect(formatAge(2 * 3600)).toBe('2 h');
    expect(formatAge(3 * 86400 + 2 * 3600)).toBe('3 d 2 h');
    expect(formatAge(-5)).toBe('0 s');
  });

  it('formats a countdown to the second, zero-padding the inner units', () => {
    expect(formatCountdown(45)).toBe('45 s');
    expect(formatCountdown(12 * 60 + 5)).toBe('12 m 05 s');
    expect(formatCountdown(2 * 3600 + 4 * 60 + 5)).toBe('2 h 04 m 05 s');
    expect(formatCountdown(3 * 86400 + 2 * 3600 + 4 * 60)).toBe('3 d 2 h 04 m');
  });
});

describe('spawned wording', () => {
  it('says the Central Economy spawned it, with the clock time and age', () => {
    expect(describeSpawn(item({ origin: 'ce' }), NOW, null, clock)).toEqual({
      text: 'T-124m (2 h 4 m ago) by the Central Economy', notes: [],
    });
  });

  it('adds "never handled" for a fresh CE item only', () => {
    expect(describeSpawn(item({ origin: 'ce', fresh: true }), NOW, null, clock).notes).toEqual(['never handled']);
    expect(describeSpawn(item({ origin: 'script', fresh: true }), NOW, null, clock).notes).toEqual([]);
  });

  it('says a script or player action created it', () => {
    expect(describeSpawn(item({ origin: 'script', bornAt: NOW - 5 * MIN }), NOW, null, clock).text)
      .toBe('Created T-5m (5 m ago) by a script or player action');
  });

  it('gives a persisted item a lower bound from the restart, not a spawn time', () => {
    const fact = describeSpawn(
      item({ origin: 'storage', bornAt: NOW - 3 * HOUR + MIN, lifetimeRefreshedAgo: 5400 }),
      NOW, NOW - 3 * HOUR, clock,
    );
    expect(fact.text).toBe('Persisted from before the last restart (at least 3 h old)');
    expect(fact.notes).toEqual(['lifetime last refreshed about 1 h 30 m ago']);
  });

  it('falls back to the load time when the restart time is unknown', () => {
    const fact = describeSpawn(item({ origin: 'storage', bornAt: NOW - 90 * MIN }), NOW, null, clock);
    expect(fact.text).toBe('Persisted from before the last restart (at least 1 h 30 m old)');
    expect(fact.notes).toEqual([]);
    expect(describeSpawn(item({ origin: 'storage', bornAt: null }), NOW, null, clock).text)
      .toBe('Persisted from before the last restart');
  });

  it('says a character-loaded item arrived with a login and has no known age', () => {
    expect(describeSpawn(item({ origin: 'character', bornAt: NOW - 20 * MIN }), NOW, NOW - 3 * HOUR, clock).text)
      .toBe('Loaded with a character at T-20m (20 m ago); its real age is unknown');
    expect(describeSpawn(item({ origin: 'character', bornAt: null }), NOW, null, clock).text)
      .toBe('Loaded with a character; its real age is unknown');
  });

  it('survives an unknown birth time and an origin it has not heard of', () => {
    expect(describeSpawn(item({ origin: 'ce', bornAt: null }), NOW, null, clock).text)
      .toBe('By the Central Economy, time unknown');
    expect(describeSpawn(item({ origin: 'teleporter' as never, bornAt: NOW - MIN }), NOW, null, clock).text)
      .toBe('T-1m (1 m ago)');
  });
});

describe('despawn wording', () => {
  it('counts down from expiresAt', () => {
    expect(describeDespawn(item({ expiresAt: NOW + 125_000 }), NOW)).toEqual({ text: '2 m 05 s', notes: [] });
    // One second later the text has moved — this is what the card's ticker drives.
    expect(describeDespawn(item({ expiresAt: NOW + 125_000 }), NOW + 1000).text).toBe('2 m 04 s');
  });

  it('says an item on a player does not despawn while carried', () => {
    expect(describeDespawn(onPlayer(), NOW)).toEqual({ text: 'Not while carried', notes: [] });
  });

  it('says a stored item goes when its container does', () => {
    const fact = describeDespawn(inBarrel({ expiresAt: NOW + HOUR }), NOW);
    expect(fact.text).toBe('1 h 00 m 00 s');
    expect(fact.notes[0]).toContain('lifetime of the Barrel_Green it is inside');
  });

  it('reports an overdue item as due, and explains why it may still be there', () => {
    const fact = describeDespawn(item({ expiresAt: NOW - 5000 }), NOW);
    expect(fact.text).toBe('Due now');
    expect(fact.notes.join(' ')).toContain('not while players are nearby');
  });

  it('admits when there is no countdown to give', () => {
    expect(describeDespawn(item({ expiresAt: null }), NOW).text).toBe('Unknown');
    expect(describeDespawn(inBarrel({ expiresAt: null }), NOW).notes[0]).toContain('Barrel_Green');
  });
});

describe('condition and quantity', () => {
  it('shows the level name and the percentage', () => {
    expect(conditionText(item({ healthLevel: 1, damageState: 'worn', health01: 0.823 }))).toBe('Worn · 82%');
    expect(conditionText(item({ healthLevel: 3, damageState: 'badly_damaged', health01: null }))).toBe('Badly damaged');
    expect(conditionText(item({ healthLevel: null, damageState: 'unknown', health01: null }))).toBe('Unknown');
  });

  it('shows a quantity only when there is one', () => {
    expect(quantityText(item())).toBeNull();
    expect(quantityText(item({ quantity: 12, quantityMax: 30 }))).toBe('12 / 30');
    expect(quantityText(item({ quantity: 0.5, quantityMax: null }))).toBe('0.5');
  });

  it('keeps the shared condition palette the Item Scanner had', () => {
    expect(damageColor('badly_damaged')).toBe('orange');
    expect(damageColor(undefined)).toBe('gray');
    expect(markerColor('ruined')).toBe('#ef4444');
    expect(markerColor('unknown')).toBe('#9ca3af');
    expect(healthLevelLabel(4)).toBe('Ruined');
    expect(healthLevelLabel(9)).toBeNull();
  });
});

describe('actions', () => {
  it('treats delete, expire and ruin as destructive, and nothing else', () => {
    expect(isDestructiveItemAction('delete')).toBe(true);
    expect(isDestructiveItemAction('expire')).toBe(true);
    expect(isDestructiveItemAction('setHealthLevel', 4)).toBe(true);
    expect(isDestructiveItemAction('setHealthLevel', 3)).toBe(false);
    expect(isDestructiveItemAction('repair')).toBe(false);
    expect(isDestructiveItemAction('resetLifetime')).toBe(false);
  });

  it('states the count and where the targets are before a delete', () => {
    const confirm = itemActionConfirm('delete', [item(), inBarrel(), onPlayer(), onPlayer()]);
    expect(confirm.question).toBe('Delete 4 items?');
    expect(confirm.confirmLabel).toBe('Delete 4 items');
    expect(confirm.breakdown).toBe('2 carried by players, 1 inside a container or vehicle, 1 on the ground');
    expect(confirm.notes[0]).toContain("2 items will vanish from a player's inventory");
  });

  it('warns that expire skips anything not lying in the world', () => {
    const confirm = itemActionConfirm('expire', [item(), inBarrel(), onPlayer()]);
    expect(confirm.question).toBe(`Set 3 items to despawn in ${formatAge(EXPIRE_SOON_SECONDS)}?`);
    expect(confirm.notes[0]).toContain('2 items inside a container, vehicle or inventory will be skipped');
    expect(confirm.notes[1]).toContain('while players are nearby');
    // Nothing to skip, nothing to warn about.
    expect(itemActionConfirm('expire', [item()]).notes).toHaveLength(1);
  });

  it('uses the singular for one item', () => {
    expect(itemActionConfirm('setHealthLevel', [item()], 4).question).toBe('Set 1 item to Ruined?');
  });

  const result = (over: Partial<ItemActionResult> = {}): ItemActionResult => ({
    ok: true, action: 'delete', requested: 5, done: 5, missing: 0, skipped: 0, failed: 0, results: [], ...over,
  });

  it('summarises an outcome as "X of Y succeeded"', () => {
    expect(summariseItemAction(result())).toBe('Delete — 5 of 5 succeeded');
  });

  it('names missing and skipped apart from failed', () => {
    expect(summariseItemAction(result({ done: 2, missing: 1, skipped: 1, failed: 1 })))
      .toBe('Delete — 2 of 5 succeeded, 1 already gone, 1 skipped, 1 failed');
    expect(summariseItemAction(result({ action: 'expire', done: 3, skipped: 2 })))
      .toBe('Expire soon — 3 of 5 succeeded, 2 skipped (not lying in the world)');
  });

  it('says which condition was set, and flags items the mod never answered for', () => {
    expect(summariseItemAction(result({ action: 'setHealthLevel' }), 1))
      .toBe('Set condition to Worn — 5 of 5 succeeded');
    expect(summariseItemAction(result({ done: 3, failed: 2, unreported: 2 })))
      .toContain('2 failed (2 unconfirmed');
  });

  it('folds batched results into one', () => {
    const merged = mergeItemActionResults(
      result({ requested: 500, done: 498, missing: 2, results: [{ iid: 1, status: 'ok' }] }),
      result({ requested: 20, done: 19, failed: 1, ok: false, results: [{ iid: 2, status: 'failed' }] }),
    );
    expect(merged).toMatchObject({ ok: false, requested: 520, done: 517, missing: 2, failed: 1 });
    expect(merged.results).toHaveLength(2);
    const only = result();
    expect(mergeItemActionResults(null, only)).toBe(only);
  });
});

describe('classnames', () => {
  it('accepts only what the find route accepts', () => {
    expect(isItemClassName('M4A1')).toBe(true);
    expect(isItemClassName('Land_jmc_ce_oven')).toBe(true);
    expect(isItemClassName('M4A1 M4-A1')).toBe(false);
    expect(isItemClassName('')).toBe(false);
    expect(isItemClassName('a'.repeat(129))).toBe(false);
  });

  it('trims, drops the invalid and merges spellings that differ only by case', () => {
    expect(sanitizeItemClasses([' M4A1 ', 'm4a1', 'AK-M', '', 'AKM'])).toEqual(['M4A1', 'AKM']);
  });
});

describe('error messages', () => {
  it('tells a stale session to search again', () => {
    expect(itemFinderMessage('action', 409, 'stale_session', 'whatever the server said'))
      .toContain('Search again');
  });

  it('distinguishes "nothing changed" from "may have been applied"', () => {
    expect(itemFinderMessage('action', 409, 'expired', null)).toContain('Nothing was changed');
    expect(itemFinderMessage('action', 504, 'timeout', null)).toContain('may or may not have been applied');
    expect(itemFinderMessage('find', 504, 'timeout', null)).not.toContain('applied');
  });

  it('promises nothing ran when the command was never collected, on either route', () => {
    expect(itemFinderMessage('find', 409, 'expired', null)).toContain('never collected the search');
    expect(itemFinderMessage('action', 409, 'expired', null)).toContain('safe to retry');
  });

  it('says an unintelligible answer to an action leaves the outcome unknown', () => {
    expect(itemFinderMessage('action', 502, 'bad_response', 'x')).toContain('may or may not have been applied');
    expect(itemFinderMessage('find', 502, 'bad_response', 'x')).not.toContain('applied');
  });

  it('explains an old mod and a disabled index', () => {
    expect(itemFinderMessage('find', 409, 'unsupported', null)).toContain('1.6.0');
    expect(itemFinderMessage('find', 409, 'disabled', null)).toContain('itemIndex');
  });

  it('falls back to the server text, then to the status', () => {
    expect(itemFinderMessage('find', 400, null, 'Unknown class "Nope".')).toBe('Unknown class "Nope".');
    expect(itemFinderMessage('find', 503, null, null)).toContain('not connected');
    expect(itemFinderMessage('action', 418, 'teapot', 'The mod answered oddly.')).toBe('The mod answered oddly.');
    expect(itemFinderMessage('action', 500, null, null)).toBe('Action failed (HTTP 500).');
  });
});
