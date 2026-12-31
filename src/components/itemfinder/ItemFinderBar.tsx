import { useMemo, useState } from 'react';
import { AlertCircle, AlertTriangle, Eraser, RefreshCw, Search } from 'lucide-react';
import { Button } from '../base/button/button';
import { Checkbox } from '../base/checkbox/checkbox';
import { ItemChipGrid } from '../expansion/ItemChipGrid';
import { cx } from '@/utils/cx';
import { useCatalog } from '@/contexts/CatalogContext';
import type { ItemFinderProblem } from '@/hooks/useItemFinder';
import type { FoundItem, ItemFindResult } from '@/types/items';
import {
  ITEM_PLACES, ITEM_SLOTS, isItemClassName, placeCounts, sanitizeItemClasses, slotIndex,
  type ItemPlace,
} from '@/utils/itemFinder';

/** How many classes one search may name — one slot colour each. */
const MAX_CLASSES = ITEM_SLOTS.length;

interface ItemFinderBarProps {
  result: ItemFindResult | null;
  /** The classes of the last search, in slot order. */
  searched: string[];
  loading: boolean;
  /** A bulk action is in flight; searching underneath it would move the targets. */
  busy: boolean;
  error: ItemFinderProblem | null;
  /** The found items the where-filter currently lets through. */
  visibleItems: FoundItem[];
  places: ReadonlySet<ItemPlace>;
  onTogglePlace: (place: ItemPlace) => void;
  /** Also show items that are inside something: storage, vehicle cargo, a player. */
  includeInventories: boolean;
  onIncludeInventories: (on: boolean) => void;
  onSearch: (classes: string[]) => void;
  onRefresh: () => void;
  onClear: () => void;
  /** Select every visible item of one class. */
  onSelectAll: (cls: string) => void;
  /** Classes to start with on the chips, when the screen was opened on an item. */
  initialClasses?: string[];
}

const PLACE_PHRASE: Record<ItemPlace, string> = {
  ground: 'lying on the ground',
  stored: 'inside containers and vehicles',
  carried: 'carried by players',
};

const CHIP_ON = 'bg-primary-50 text-primary-700 border-primary-200 dark:bg-primary-900/20 dark:text-primary-300 dark:border-primary-800';
const CHIP_OFF = 'bg-white text-gray-500 border-gray-200 hover:bg-gray-50 dark:bg-gray-900 dark:text-gray-400 dark:border-gray-700';

/**
 * The item finder's controls: pick one or two classes, search the whole map, and
 * narrow what came back by where it is.
 *
 * Always on screen above the map, because the answer is the map itself — the admin
 * has to keep seeing it while they pick. The where-filter is the same set the map
 * layer draws from, so "Select all" can never select something that is not on
 * screen to be checked first.
 *
 * It needs the companion mod and nothing else: `useCatalog().connected` is the
 * mod's own heartbeat, so the controls work on a server with no CF Tools binding.
 */
export default function ItemFinderBar({
  result, searched, loading, busy, error, visibleItems, places,
  onTogglePlace, includeInventories, onIncludeInventories,
  onSearch, onRefresh, onClear, onSelectAll, initialClasses,
}: ItemFinderBarProps) {
  const { connected, catalogByName } = useCatalog();
  const [picked, setPicked] = useState<string[]>(() => sanitizeItemClasses(initialClasses ?? []));
  /** A typed entry the route would 400 on, kept only to explain why it was not added. */
  const [rejected, setRejected] = useState<string | null>(null);

  // The picker takes free text, and a classname is letters, digits and underscores.
  // Filter here rather than at search time so what is on the chips is exactly what
  // gets searched.
  const onPick = (next: string[]) => {
    const bad = next.find(v => !isItemClassName(v.trim()));
    setRejected(bad ?? null);
    setPicked(sanitizeItemClasses(next));
  };

  const typeOptions = useMemo(
    () => (catalogByName ? [...catalogByName.keys()].sort() : []),
    [catalogByName],
  );

  // Counts over everything found, not just what the filter lets through: a chip
  // that reads "Players (0)" because Players is switched off would be a lie.
  const found = useMemo(() => placeCounts(result?.items ?? []), [result]);
  const visibleByClass = useMemo(() => {
    const counts = new Map<string, number>();
    for (const i of visibleItems) {
      const key = i.cls.toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [visibleItems]);

  const canSearch = connected && picked.length > 0 && !loading && !busy;
  const stale = error?.reason === 'stale_session';

  return (
    <div
      data-testid="item-finder-bar"
      className="flex flex-wrap items-start gap-x-4 gap-y-3 bg-gray-50 dark:bg-gray-900/50 p-3 rounded-xl border border-gray-200 dark:border-gray-800 shrink-0"
    >
      <div className="w-80 max-w-full">
        <ItemChipGrid
          label="Find items"
          values={picked}
          onChange={onPick}
          typeOptions={typeOptions}
          max={MAX_CLASSES}
          addOnSelect
          disabled={!connected}
          placeholder="Search by name or class…"
          emptyText={`Pick up to ${MAX_CLASSES} item classes.`}
        />
      </div>

      <div className="flex flex-col gap-2 min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            icon={Search}
            disabled={!canSearch}
            onClick={() => onSearch(picked)}
          >
            {loading ? 'Searching…' : 'Search'}
          </Button>
          <Button
            size="sm"
            variant="secondary-gray"
            icon={RefreshCw}
            disabled={!connected || searched.length === 0 || loading || busy}
            onClick={onRefresh}
            title="Run the last search again"
          >
            Refresh
          </Button>
          <Button
            size="sm"
            variant="secondary-gray"
            icon={Eraser}
            disabled={!result && !error && picked.length === 0}
            onClick={() => { setPicked([]); setRejected(null); onClear(); }}
            title="Remove the results from the map"
          >
            Clear
          </Button>

          <span
            data-testid="item-finder-inventories"
            title="Also show items that are in storage, in vehicle cargo or in a player's inventory. Off shows only what is lying on the ground."
          >
            <Checkbox
              size="sm"
              label="Include in Inventories"
              isSelected={includeInventories}
              onChange={onIncludeInventories}
            />
          </span>

          {result && includeInventories && (
            <div className="flex flex-wrap items-center gap-1 ml-auto" role="group" aria-label="Show items">
              {ITEM_PLACES.map(({ key, label }) => {
                const on = places.has(key);
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={on}
                    onClick={() => onTogglePlace(key)}
                    title={`${on ? 'Hide' : 'Show'} items ${PLACE_PHRASE[key]}`}
                    className={cx(
                      'flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors',
                      on ? CHIP_ON : CHIP_OFF,
                    )}
                  >
                    {label}
                    <span className="text-[10px] text-gray-400">({found[key]})</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {rejected && (
          <p data-testid="item-finder-rejected" className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-400">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            “{rejected}” is not a classname — letters, digits and underscores only.
          </p>
        )}

        {!connected && (
          <p data-testid="item-finder-offline" className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-400">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            The spacecat_dayz_server_api mod is not connected. The finder reads its item index, so there is nothing to search until it reports.
          </p>
        )}

        {error && (
          <div
            role="alert"
            data-testid="item-finder-error"
            className="flex flex-wrap items-center gap-2 rounded-lg border border-error-200 bg-error-50 px-2.5 py-1.5 text-xs text-error-700 dark:border-error-800 dark:bg-error-900/20 dark:text-error-300"
          >
            <AlertCircle size={14} className="shrink-0" />
            <span className="min-w-0 flex-1">{error.message}</span>
            {stale && (
              <Button size="xs" variant="error-secondary" icon={Search} onClick={onRefresh} disabled={loading}>
                Search again
              </Button>
            )}
          </div>
        )}

        {result && (
          <ul className="flex flex-wrap gap-2" aria-label="Search results">
            {result.classes.map((c) => {
              const slot = ITEM_SLOTS[slotIndex(searched, c.cls)];
              const visible = visibleByClass.get(c.cls.toLowerCase()) ?? 0;
              return (
                <li
                  key={c.cls}
                  data-testid="item-finder-class"
                  className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs dark:border-gray-700 dark:bg-gray-900"
                >
                  <span className={cx('block size-2.5 rounded-full shrink-0', slot.bg)} aria-hidden="true" />
                  <span className="font-mono font-medium text-gray-900 dark:text-white">{c.cls}</span>
                  <span className="text-gray-500 dark:text-gray-400 tabular-nums">
                    {c.total === 0 ? 'none on the server' : `${c.shown} of ${c.total}`}
                    {c.total > 0 && visible !== c.shown && ` · ${visible} after the filter`}
                  </span>
                  {c.truncated && (
                    <span
                      data-testid="item-finder-truncated"
                      className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400"
                    >
                      <AlertTriangle size={12} className="shrink-0" />
                      Capped by the mod — {c.total - c.shown} more are not listed or selectable
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={visible === 0}
                    onClick={() => onSelectAll(c.cls)}
                    className="font-medium text-primary-600 hover:underline disabled:cursor-not-allowed disabled:text-gray-400 disabled:no-underline dark:text-primary-400 dark:disabled:text-gray-600"
                  >
                    Select all
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
