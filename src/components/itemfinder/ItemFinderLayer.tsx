import { memo, useCallback, useState } from 'react';
import { Archive, Backpack, Box, Hand, type LucideIcon } from 'lucide-react';
import { cx } from '@/utils/cx';
import type { MapPanZoom } from '@/hooks/useMapPanZoom';
import { useVisibleWindow } from '@/hooks/useVisibleWindow';
import type { FoundItem } from '@/types/items';
import { damageLabel, markerColor } from '@/utils/itemCondition';
import {
  ITEM_SLOTS, groupContentsSummary, itemPlace, locationText, placeCounts, placeSentence, slotIndex,
  worstDamageState, type ItemGroup,
} from '@/utils/itemFinder';

interface ItemFinderLayerProps {
  /** Already filtered and grouped — see `groupItems`. */
  groups: ItemGroup[];
  /** The searched classes, in slot order. */
  classes: string[];
  view: MapPanZoom;
  selected: ReadonlySet<string>;
  /** A marker was clicked. `additive` is the shift key: toggle rather than replace. */
  onSelect: (ids: string[], additive: boolean) => void;
}

/**
 * The item finder's results as markers on the map overlay.
 *
 * Built like the history ActionsLayer, and for the same reason — a common class
 * returns a thousand rows per search:
 *
 *   1. markers outside the viewport (plus a margin) are not rendered at all;
 *   2. the marker is memoised and `view.project()` excludes the pan, so dragging
 *      the map re-renders none of them;
 *   3. only the marker under the cursor mounts a tooltip.
 *
 * The tooltip stays a summary — where, what condition, how much is on and in it.
 * The lists themselves belong to the stat card, one click away.
 */

const GLYPH_SHADOW = '[filter:drop-shadow(0_1px_1.5px_rgba(0,0,0,0.85))]';

/** Glyph by where the item is; in hands is worth telling apart from in a backpack. */
function glyphFor(item: FoundItem): LucideIcon {
  const place = itemPlace(item);
  if (place === 'carried') return item.where === 'hands' ? Hand : Backpack;
  if (place === 'stored') return Archive;
  return Box;
}

interface MarkerProps {
  group: ItemGroup;
  px: number;
  py: number;
  slot: number;
  /** How many of the group's items are in the selection. */
  selectedCount: number;
  /** Only true for the marker under the cursor, so exactly one tooltip exists. */
  showTooltip: boolean;
  onSelect: (group: ItemGroup, additive: boolean) => void;
  onHover: (key: string | null) => void;
}

const ItemMarker = memo(function ItemMarker({
  group, px, py, slot, selectedCount, showTooltip, onSelect, onHover,
}: MarkerProps) {
  const first = group.items[0];
  const count = group.items.length;
  const selected = selectedCount > 0;
  const Icon = glyphFor(first);
  const condition = worstDamageState(group.items);
  const name = first.displayName || first.cls;
  // Only worked out for the one marker that is showing its tooltip.
  const holds = showTooltip ? groupContentsSummary(group.items) : null;

  return (
    <button
      type="button"
      data-testid="item-marker"
      data-item-cls={group.cls}
      data-item-count={count}
      aria-label={count > 1 ? `${count} × ${name}` : name}
      aria-pressed={selected}
      // Stop the press here, or it also arms the viewport's background gesture:
      // the release would then read as a click on empty map and clear the set.
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => { e.stopPropagation(); onSelect(group, e.shiftKey); }}
      onMouseEnter={() => onHover(group.key)}
      onMouseLeave={() => onHover(null)}
      className={cx(
        'absolute -translate-x-1/2 -translate-y-1/2 pointer-events-auto cursor-pointer p-1 transition-transform hover:scale-125',
        selected && 'scale-125 z-10',
        showTooltip && 'z-20',
      )}
      style={{ left: px, top: py }}
    >
      <span className="relative block">
        <Icon
          size={15}
          strokeWidth={2.25}
          className={cx(GLYPH_SHADOW, selected ? 'text-primary-400' : ITEM_SLOTS[slot].text)}
        />
        {/* Condition, as a dot rather than a tint: the glyph's colour is already
            spoken for by the class. */}
        <span
          data-testid="item-condition"
          className="absolute -bottom-0.5 -right-0.5 block size-[6px] rounded-full border border-black/70"
          style={{ backgroundColor: markerColor(condition) }}
        />
        {count > 1 && (
          <span
            data-testid="item-count"
            className={cx(
              'absolute -top-2 -right-2.5 min-w-[14px] px-[3px] rounded-full text-[9px] font-bold leading-[14px] text-center shadow',
              selected ? 'bg-primary-500 text-white' : 'bg-gray-900/90 text-white',
            )}
          >
            {selected && selectedCount < count ? `${selectedCount}/${count}` : count}
          </span>
        )}
      </span>
      {showTooltip && (
        <span
          role="tooltip"
          className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1 px-2 py-1 rounded-md bg-gray-900/95 text-left whitespace-nowrap pointer-events-none shadow-lg"
        >
          <span className="block text-[10px] font-semibold text-white leading-tight">
            {count > 1 ? `${count} × ${name}` : name}
          </span>
          <span className="block text-[9px] text-gray-300 leading-tight">
            {count > 1 ? placeSentence(placeCounts(group.items)) : locationText(first)}
          </span>
          <span className="block text-[9px] text-gray-300 leading-tight">
            {count > 1 ? `Worst condition: ${damageLabel(condition)}` : damageLabel(condition)}
          </span>
          {holds && (
            <span data-testid="item-tooltip-contents" className="block text-[9px] text-gray-300 leading-tight">
              {holds}
            </span>
          )}
          <span className="block text-[9px] text-gray-400 leading-tight">
            Shift-click to add to the selection
          </span>
        </span>
      )}
    </button>
  );
});

export default function ItemFinderLayer({
  groups, classes, view, selected, onSelect,
}: ItemFinderLayerProps) {
  const [tooltipKey, setTooltipKey] = useState<string | null>(null);
  const window = useVisibleWindow(view);
  const { project } = view;

  // One callback for the whole layer; the marker hands its group back.
  const select = useCallback(
    (group: ItemGroup, additive: boolean) => onSelect(group.items.map(i => i.id), additive),
    [onSelect],
  );

  if (!view.size || !window) return null;

  return (
    <>
      {groups.map((g) => {
        const p = project(g.pos[0], g.pos[2]);
        if (p.px < window.x0 || p.px > window.x1 || p.py < window.y0 || p.py > window.y1) {
          return null;
        }
        let selectedCount = 0;
        if (selected.size) {
          for (const i of g.items) if (selected.has(i.id)) selectedCount += 1;
        }
        return (
          <ItemMarker
            key={g.key}
            group={g}
            px={p.px}
            py={p.py}
            slot={slotIndex(classes, g.cls)}
            selectedCount={selectedCount}
            showTooltip={tooltipKey === g.key}
            onSelect={select}
            onHover={setTooltipKey}
          />
        );
      })}
    </>
  );
}
