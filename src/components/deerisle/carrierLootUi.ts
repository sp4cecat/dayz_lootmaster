// Shared look-up tables for the Carrier Loot editor's views, so a tier is the same colour
// in the tables, the room plot and the simulator.
import type { BadgeColors } from '@/components/base/badges/badge-types';
import type { CarrierListKind, CarrierTier } from '@/utils/carrierLoot';

export const TIER_LABEL: Record<CarrierTier, string> = {
  guaranteed: 'Guaranteed',
  rare: 'Rare',
  common: 'Common',
};

export const TIER_BADGE: Record<CarrierTier, BadgeColors> = {
  guaranteed: 'success',
  rare: 'purple',
  common: 'blue',
};

/** SVG fill / stroke classes for the room plot. */
export const TIER_FILL: Record<CarrierTier, string> = {
  guaranteed: 'fill-emerald-500 stroke-emerald-700 dark:stroke-emerald-300',
  rare: 'fill-purple-500 stroke-purple-700 dark:stroke-purple-300',
  common: 'fill-sky-500 stroke-sky-700 dark:stroke-sky-300',
};

export const TIER_SWATCH: Record<CarrierTier, string> = {
  guaranteed: 'bg-emerald-500',
  rare: 'bg-purple-500',
  common: 'bg-sky-500',
};

export const KIND_LABEL: Record<CarrierListKind, { one: string; many: string; title: string; single: string }> = {
  gun: { one: 'gun', many: 'guns', title: 'Guns', single: 'Gun' },
  item: { one: 'item', many: 'items', title: 'Items', single: 'Item' },
};

/** Which point or entry the editor is focused on; drives row highlight and the plot ring. */
export interface CarrierSelection {
  kind: CarrierListKind;
  pointId?: string;
  entryId?: string;
}

const trim = (n: number): string => String(Math.round(n * 1000) / 1000);

export const formatVec = (v: [number, number, number]): string => v.map(trim).join(', ');

export const percent = (p: number): string => `${(p * 100).toFixed(p > 0 && p < 0.1 ? 1 : 0)}%`;
