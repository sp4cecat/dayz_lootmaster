import type { DamageState } from '@/types/items';

/**
 * Presentation for an item's damage state, shared by the Item Scanner and the Live
 * map's item finder so the two can never disagree on what colour "worn" is.
 */

/** Badge palette name per damage state. */
export const DAMAGE_COLOR: Record<DamageState, 'success' | 'sky' | 'warning' | 'orange' | 'error' | 'gray'> = {
  pristine: 'success',
  worn: 'sky',
  damaged: 'warning',
  badly_damaged: 'orange',
  ruined: 'error',
  unknown: 'gray',
};

export function damageColor(state?: DamageState | null) {
  return (state && DAMAGE_COLOR[state]) || 'gray';
}

/** Raw CSS colour for map dots (the Badge palette isn't reachable inline). */
export function markerColor(state?: DamageState | null): string {
  switch (state) {
    case 'pristine': return '#22c55e';
    case 'worn': return '#0ea5e9';
    case 'damaged': return '#eab308';
    case 'badly_damaged': return '#f97316';
    case 'ruined': return '#ef4444';
    default: return '#9ca3af';
  }
}

/**
 * The engine's health levels, 0 = pristine .. 4 = ruined, in order. The index IS the
 * level `setHealthLevel` takes, so this doubles as the "Set condition" menu.
 */
export const HEALTH_LEVELS: { level: number; state: DamageState; label: string }[] = [
  { level: 0, state: 'pristine', label: 'Pristine' },
  { level: 1, state: 'worn', label: 'Worn' },
  { level: 2, state: 'damaged', label: 'Damaged' },
  { level: 3, state: 'badly_damaged', label: 'Badly damaged' },
  { level: 4, state: 'ruined', label: 'Ruined' },
];

export const RUINED_LEVEL = 4;

/** Display name for a damage state. */
export function damageLabel(state?: DamageState | null): string {
  return HEALTH_LEVELS.find(h => h.state === state)?.label ?? 'Unknown';
}

/** Display name for a numeric health level; null when it is not one the engine has. */
export function healthLevelLabel(level: number | null | undefined): string | null {
  return HEALTH_LEVELS.find(h => h.level === level)?.label ?? null;
}
