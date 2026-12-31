import { useMemo } from 'react';
import { AlertTriangle, PackageSearch } from 'lucide-react';
import { cx } from '@/utils/cx';
import type { FoundItem, ItemFindResult } from '@/types/items';
import {
  ITEM_PLACES, ITEM_SLOTS, findSummary, formatClock, placeCounts, slotIndex, type ItemPlace,
} from '@/utils/itemFinder';
import { Row } from '../live/LiveSidePanel';

/** The outcome of the last bulk action, kept on screen after its toast has gone. */
export interface ItemFinderLastAction {
  ok: boolean;
  text: string;
}

interface ItemFinderSummaryProps {
  /** Whether the companion mod is reporting — the one thing this screen needs. */
  connected: boolean;
  result: ItemFindResult | null;
  /** The classes of the last search, in slot order. */
  searched: string[];
  loading: boolean;
  /** The found items the where-filter currently lets through. */
  visibleItems: FoundItem[];
  /** How many markers those items collapse into. */
  markerCount: number;
  places: ReadonlySet<ItemPlace>;
  lastAction: ItemFinderLastAction | null;
}

const NOTE = 'text-[11px] leading-relaxed text-gray-500 dark:text-gray-400';

function Heading({ title }: { title: string }) {
  return (
    <div className="mb-2 flex items-center gap-2 min-w-0">
      <PackageSearch size={16} className="shrink-0 text-primary-600 dark:text-primary-400" />
      <h4 className="truncate text-sm font-bold text-gray-900 dark:text-white">{title}</h4>
    </div>
  );
}

function ModOffline({ compact = false }: { compact?: boolean }) {
  return (
    <div
      data-testid="item-finder-mod-offline"
      className="rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-900/20"
    >
      <p className="flex items-start gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300">
        <AlertTriangle size={14} className="mt-px shrink-0" />
        Companion mod not connected
      </p>
      <p className="mt-1.5 text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
        {compact
          ? 'These results are from before it dropped. A refresh or an action will not get through until it reports in again.'
          : 'The item finder reads the item index that spacecat_dayz_server_api (1.6.0 or newer) keeps on the game server, so there is nothing to search until the mod reports in. Start the server with the mod loaded and this screen picks it up within a few seconds.'}
      </p>
      {!compact && (
        <p className="mt-1.5 text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
          CF Tools is not needed here.
        </p>
      )}
    </div>
  );
}

function LastAction({ action }: { action: ItemFinderLastAction }) {
  return (
    <div
      role="status"
      data-testid="item-finder-last-action"
      className={cx(
        'mt-3 rounded-lg border px-2.5 py-2 text-[11px] leading-relaxed',
        action.ok
          ? 'border-gray-200 bg-white text-gray-600 dark:border-gray-800 dark:bg-gray-950/40 dark:text-gray-300'
          : 'border-error-200 bg-error-50 text-error-700 dark:border-error-800 dark:bg-error-900/20 dark:text-error-300',
      )}
    >
      <span className="block text-[10px] font-bold uppercase tracking-wider opacity-70">Last action</span>
      {action.text}
    </div>
  );
}

/**
 * The item finder's right rail while nothing is selected.
 *
 * Never blank: before a search it says how the screen works, with the mod down it
 * says what is missing and how to fix it, and after a search it sums the answer up —
 * how many, where they are, how many the mod left out — so the rail is worth
 * reading even before a marker is clicked.
 */
export default function ItemFinderSummary({
  connected, result, searched, loading, visibleItems, markerCount, places, lastAction,
}: ItemFinderSummaryProps) {
  const found = useMemo(() => placeCounts(result?.items ?? []), [result]);
  const visible = useMemo(() => placeCounts(visibleItems), [visibleItems]);

  if (!result) {
    if (loading) {
      return (
        <div data-testid="item-finder-searching">
          <Heading title="Searching…" />
          <p className={NOTE}>Asking the mod for every instance on the server. A common class can take a few seconds.</p>
        </div>
      );
    }
    if (!connected) {
      return (
        <div>
          <Heading title="Item finder" />
          <ModOffline />
        </div>
      );
    }
    return (
      <div data-testid="item-finder-howto">
        <Heading title="Item finder" />
        <ol className="list-decimal space-y-1.5 pl-4 text-xs text-gray-600 marker:text-gray-400 dark:text-gray-300">
          <li>Pick one or two item classes above, by name or by class.</li>
          <li>
            Search. Every instance lying on the ground is drawn on the map. Tick{' '}
            <span className="font-medium">Include in Inventories</span> to add the ones in
            storage, in vehicle cargo or on a player.
          </li>
          <li>
            Click a marker for its details. Shift-click to build a selection, then reset its
            lifetime, repair it, change its condition, expire it or delete it.
          </li>
        </ol>
        <p className={cx(NOTE, 'mt-3')}>
          Reads the companion mod’s item index, so it works with or without CF Tools.
        </p>
        {lastAction && <LastAction action={lastAction} />}
      </div>
    );
  }

  return (
    <div data-testid="item-finder-summary">
      <Heading title={result.items.length === 0 ? 'Nothing found' : 'Search results'} />
      <p className="text-xs text-gray-600 dark:text-gray-300">
        {findSummary(result.items.length, visibleItems.length, markerCount)}
      </p>

      <ul className="mt-2 space-y-1">
        {result.classes.map(c => (
          <li key={c.cls} className="flex items-center gap-2 text-xs min-w-0">
            <span
              className={cx('block size-2.5 shrink-0 rounded-full', ITEM_SLOTS[slotIndex(searched, c.cls)].bg)}
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 truncate font-mono font-medium text-gray-900 dark:text-white" title={c.cls}>
              {c.cls}
            </span>
            <span className="shrink-0 tabular-nums text-gray-500 dark:text-gray-400">
              {c.total === 0 ? 'none' : `${c.shown} of ${c.total}`}
            </span>
            {c.truncated && (
              <span className="shrink-0 font-medium text-amber-600 dark:text-amber-400">capped</span>
            )}
          </li>
        ))}
      </ul>

      {result.items.length > 0 && (
        <div className="mt-2">
          {ITEM_PLACES.map(({ key, label }) => (
            <Row key={key} label={label}>
              {places.has(key)
                ? visible[key]
                : <span className="font-normal text-gray-400 dark:text-gray-500">{found[key]} hidden</span>}
            </Row>
          ))}
          {/* The answer is a snapshot; say of when, on the backend's own clock. */}
          <Row label="Searched at">{formatClock(result.at, result.at)}</Row>
        </div>
      )}

      {!connected && <div className="mt-3"><ModOffline compact /></div>}
      {lastAction && <LastAction action={lastAction} />}

      {result.items.length > 0 && (
        <p className={cx(NOTE, 'mt-3')}>
          Click a marker for its details; shift-click to build a selection, or use Select all on
          a class above. An item inside something is drawn where its holder is. The list does
          not update on its own — Refresh re-reads it.
        </p>
      )}
    </div>
  );
}
