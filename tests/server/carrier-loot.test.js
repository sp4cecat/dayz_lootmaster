import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkCarrierLootPayload } from '../../server/carrier-loot.js';

const example = JSON.parse(
  readFileSync(fileURLToPath(new URL('../fixtures/carrier-loot.example.json', import.meta.url)), 'utf8'),
);

const base = () => ({ gun_spawn_points: [], item_spawn_points: [], guns: [], items: [] });

describe('checkCarrierLootPayload', () => {
  it("accepts the mod's example file", () => {
    expect(checkCarrierLootPayload(example)).toBeNull();
  });

  it('accepts the inert default the mod writes on first boot', () => {
    expect(checkCarrierLootPayload({ config_version: 1, enabled: 0, log_verbose: 0, ...base() })).toBeNull();
  });

  it('refuses anything that is not an object', () => {
    expect(checkCarrierLootPayload([])).toMatch(/JSON object/);
    expect(checkCarrierLootPayload(null)).toMatch(/JSON object/);
    expect(checkCarrierLootPayload('{}')).toMatch(/JSON object/);
  });

  // A missing list would be written as-is and read back by the mod as "nothing here".
  it('requires all four lists', () => {
    const { guns: _guns, ...withoutGuns } = base();
    expect(checkCarrierLootPayload(withoutGuns)).toBe('guns must be a list');
    expect(checkCarrierLootPayload({ ...base(), items: {} })).toBe('items must be a list');
  });

  it('requires a point to have a three-number position', () => {
    const bad = (position) => checkCarrierLootPayload({ ...base(), gun_spawn_points: [{ position, tier: 'rare' }] });
    expect(bad([1, 2])).toBe('gun_spawn_points[0].position must be three numbers');
    expect(bad('1 2 3')).toBe('gun_spawn_points[0].position must be three numbers');
    expect(bad([1, 2, NaN])).toBe('gun_spawn_points[0].position must be three numbers');
    expect(bad([1, 2, 3])).toBeNull();
  });

  it('lets orientation be left out but not malformed', () => {
    const withOrientation = (orientation) =>
      checkCarrierLootPayload({ ...base(), item_spawn_points: [{ position: [1, 2, 3], orientation, tier: 'rare' }] });
    expect(withOrientation(undefined)).toBeNull();
    expect(withOrientation([90, 0])).toBe('item_spawn_points[0].orientation must be three numbers');
  });

  it('requires an entry to name a class', () => {
    expect(checkCarrierLootPayload({ ...base(), guns: [{ tier: 'rare' }] })).toBe('guns[0].type must be a string');
    expect(checkCarrierLootPayload({ ...base(), items: ['Rag'] })).toBe('items[0] must be an object');
  });

  it('checks attachments at every depth and says where', () => {
    const guns = [{ type: 'M4A1', attachments: [{ type: 'M68Optic', attachments: [{ chance: 0.5 }] }] }];
    expect(checkCarrierLootPayload({ ...base(), guns })).toBe('guns[0].attachments[0].attachments[0].type must be a string');
    expect(checkCarrierLootPayload({ ...base(), guns: [{ type: 'M4A1', attachments: 'Mag' }] })).toBe('guns[0].attachments must be a list');
  });
});
