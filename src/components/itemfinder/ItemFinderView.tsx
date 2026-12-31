import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PackageSearch } from 'lucide-react';
import { Modal } from '../base/modal/modal';
import { MapZoomControls } from '../MapZoomControls';
import MapImageLayer from '../map/MapImageLayer';
// The live map's confirmation gate, reused as-is. It is a plain modal with no CF
// Tools in it; nothing else on this screen comes from the Live Server views' data.
import ConfirmDialog from '../live/ConfirmDialog';
import { cx } from '@/utils/cx';
import { centreOnContent } from '@/utils/mapTransform';
import { useCatalog } from '@/contexts/CatalogContext';
import { useMapMetadata } from '@/hooks/useMapMetadata';
import { useMapPanZoom } from '@/hooks/useMapPanZoom';
import { useItemFinder } from '@/hooks/useItemFinder';
import { useHashRoute } from '@/hooks/useHashRoute';
import type { FoundItem, ItemActionKind } from '@/types/items';
import {
  EXPIRE_SOON_SECONDS, ITEM_PLACES, ITEM_SLOTS, filterByPlace, groupItems, isDestructiveItemAction,
  itemActionConfirm, pruneSelection, sanitizeItemClasses, summariseItemAction, toggleSelection, type ItemPlace,
} from '@/utils/itemFinder';
import ItemFinderBar from './ItemFinderBar';
import ItemFinderLayer from './ItemFinderLayer';
import ItemFinderPanel from './ItemFinderPanel';
import ItemFinderSummary, { type ItemFinderLastAction } from './ItemFinderSummary';

interface ItemFinderViewProps {
  onClose: () => void;
  missionName?: string;
  /** Accepted for parity with the other map tools; the finder's routes are profile-independent. */
  selectedProfileId?: string;
  isPanel?: boolean;
}

/**
 * A destructive action waiting on its confirmation. It holds the items themselves,
 * not their ids: what the dialog counted is exactly what the confirmation sends,
 * even if the selection or the result list moves while the dialog is open.
 */
interface PendingItemAction {
  action: ItemActionKind;
  level?: number;
  items: FoundItem[];
}

/** Stable empties, so "nothing selected" never allocates and never re-renders. */
const NO_ITEM_IDS: ReadonlySet<string> = new Set<string>();
const NO_FOUND_ITEMS: FoundItem[] = [];

/** How long an action's outcome stays over the map. The rail keeps it after that. */
const TOAST_MS = 4000;

/** The right rail's frame — the same proportions as the Live map's. */
const RAIL = 'w-80 shrink-0 min-h-0 rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50/60 dark:bg-gray-900/40';

/**
 * Map Tools → Item finder.
 *
 * Search the whole server for one or two item classes, see every instance on the
 * map, inspect any one of them, and act on a selection. The search bar is always
 * on screen; the right rail is the stat card or the selection while something is
 * selected, and a summary of the search otherwise.
 *
 * It depends on the companion mod alone (`useCatalog().connected` is the mod's
 * heartbeat) — never on CF Tools — so it works on a server with no CF Tools
 * binding. Found items are this screen's only markers: there are no players,
 * vehicles or events here, and so nothing for an item selection to compete with.
 */
/** What is drawn while "Include in Inventories" is off. */
const GROUND_ONLY: ReadonlySet<ItemPlace> = new Set<ItemPlace>(['ground']);

export default function ItemFinderView({ onClose, missionName, isPanel = false }: ItemFinderViewProps) {
  const map = useMapMetadata(missionName);
  const worldSize = map.worldSize;
  const { connected } = useCatalog();
  // Opened from an item elsewhere (the CLE editor's "Show in live map"): the classes
  // ride in the hash, so the link also survives a reload.
  const { getParam } = useHashRoute();
  const linkedClasses = useMemo(
    () => sanitizeItemClasses((getParam('cls') ?? '').split(',')).slice(0, ITEM_SLOTS.length),
    [getParam],
  );

  const finder = useItemFinder();
  const {
    result, classes: searchedClasses, search, refresh, clear, runAction,
  } = finder;

  const [places, setPlaces] = useState<ReadonlySet<ItemPlace>>(
    () => new Set(ITEM_PLACES.map(p => p.key)),
  );
  // Off by default: the usual question is "where is it lying", and the items inside
  // things are the ones an admin least wants swept up in a Select all by accident.
  const [includeInventories, setIncludeInventories] = useState(false);
  const shownPlaces = includeInventories ? places : GROUND_ONLY;
  const [selected, setSelected] = useState<ReadonlySet<string>>(NO_ITEM_IDS);
  const [pending, setPending] = useState<PendingItemAction | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [lastAction, setLastAction] = useState<ItemFinderLastAction | null>(null);

  // The where-filter decides what is drawn AND what can be selected: an item the
  // admin has hidden must not be sitting in a set that Delete is about to act on.
  const visibleItems = useMemo(
    () => filterByPlace(result?.items ?? NO_FOUND_ITEMS, shownPlaces),
    [result, shownPlaces],
  );
  const groups = useMemo(() => groupItems(visibleItems), [visibleItems]);
  // Slot colours follow the order the answer lists the classes in, so the bar's
  // swatches and the map's glyphs cannot disagree.
  const slotClasses = useMemo(
    () => (result ? result.classes.map(c => c.cls) : searchedClasses),
    [result, searchedClasses],
  );
  // Derived through visibleItems, so an id that a refresh or a filter has just
  // removed is already gone from the card on the same render — the prune below
  // only tidies the set behind it.
  const selectedItems = useMemo(
    () => (selected.size ? visibleItems.filter(i => selected.has(i.id)) : NO_FOUND_ITEMS),
    [visibleItems, selected],
  );
  useEffect(() => {
    setSelected(prev => pruneSelection(prev, new Set(visibleItems.map(i => i.id))));
  }, [visibleItems]);

  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  // The background gesture reports a world point, not the event, so the modifier
  // of the press that started it is noted on the way in (see the viewport below).
  const shiftHeld = useRef(false);

  // Keyboard zoom is on because the map is this screen's primary content and only
  // one instance is ever mounted; the hook already ignores keys typed into the
  // class picker.
  const view = useMapPanZoom({
    worldSize,
    nativeSize: map.tiles?.nativeSize,
    keyboardZoom: true,
    onBackgroundClick: () => {
      // A shift-click that misses its marker by a pixel must not throw away the
      // selection it was adding to.
      if (shiftHeld.current && selectedRef.current.size > 0) return;
      setSelected(NO_ITEM_IDS);
    },
  });

  // `view` is a fresh object every render, so centring reads it through a ref
  // rather than closing over it: centring writes a transform, and depending on the
  // transform it just wrote would loop.
  const viewRef = useRef(view);
  viewRef.current = view;
  const centreOnWorld = useCallback((x: number, z: number) => {
    const v = viewRef.current;
    if (!v.size) return;
    v.applyTransform(centreOnContent(
      v.transform,
      (x / worldSize) * v.size,
      // Screen Y is inverted relative to world Z.
      (1 - z / worldSize) * v.size,
      v.viewportBox.w,
      v.viewportBox.h,
    ));
  }, [worldSize]);
  const centreOnItem = useCallback(
    (item: FoundItem) => centreOnWorld(item.pos[0], item.pos[2]),
    [centreOnWorld],
  );

  /**
   * A marker was clicked. A plain click selects just that marker's items; shift
   * toggles them in or out of the set.
   */
  const selectItems = useCallback((ids: string[], additive: boolean) => {
    setSelected(prev => (additive ? toggleSelection(prev, ids) : new Set(ids)));
  }, []);

  /** "Select all" for a class: joins the set, so both classes can be gathered in turn. */
  const selectAllOfClass = useCallback((cls: string) => {
    const want = cls.toLowerCase();
    const ids = visibleItems.filter(i => i.cls.toLowerCase() === want).map(i => i.id);
    if (ids.length === 0) return;
    setSelected(prev => new Set([...prev, ...ids]));
  }, [visibleItems]);

  const removeSelected = useCallback((id: string) => {
    setSelected((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next.size ? next : NO_ITEM_IDS;
    });
  }, []);

  const clearSelection = useCallback(() => setSelected(NO_ITEM_IDS), []);

  const togglePlace = useCallback((place: ItemPlace) => {
    setPlaces((prev) => {
      const next = new Set(prev);
      if (next.has(place)) next.delete(place); else next.add(place);
      return next;
    });
  }, []);

  // --- Reporting --------------------------------------------------------------
  // An outcome is said twice: over the map, where the admin is looking, for a few
  // seconds; and in the rail's summary, where it stays until the next search. A
  // bulk delete deserves more than a toast that may be gone before it is read.
  const toastTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (toastTimer.current != null) window.clearTimeout(toastTimer.current);
  }, []);
  const reportOutcome = useCallback((ok: boolean, text: string) => {
    setLastAction({ ok, text });
    setToast(text);
    if (toastTimer.current != null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  /**
   * Run an action and report it. The summary names `missing` and `skipped`
   * separately from `failed`: one despawned first and the other was never eligible,
   * and neither is something the admin needs to retry. The hook re-reads the list
   * after anything that was applied.
   */
  const runItemAction = useCallback(async (action: ItemActionKind, items: FoundItem[], level?: number) => {
    const outcome = await runAction(action, items, {
      level,
      seconds: action === 'expire' ? EXPIRE_SOON_SECONDS : undefined,
    });
    if (outcome.ok) {
      reportOutcome(true, `${summariseItemAction(outcome.result, level)}.`);
      return;
    }
    // A large action goes out in batches; say what the earlier ones did before the
    // one that failed.
    reportOutcome(false, outcome.partial
      ? `${summariseItemAction(outcome.partial, level)}. Then: ${outcome.error.message}`
      : outcome.error.message);
  }, [runAction, reportOutcome]);

  /**
   * The panel asked for an action on the selection. Anything that destroys waits
   * on the confirmation; the rest (reset the lifetime, repair, a condition short of
   * ruined) is recoverable and fires straight away.
   */
  const requestItemAction = useCallback((action: ItemActionKind, level?: number) => {
    if (selectedItems.length === 0) return;
    if (isDestructiveItemAction(action, level)) {
      setPending({ action, level, items: selectedItems });
      return;
    }
    void runItemAction(action, selectedItems, level);
  }, [selectedItems, runItemAction]);

  // A new search or a clear starts a new story; a refresh continues the old one.
  const onSearch = useCallback((wanted: string[]) => {
    setLastAction(null);
    void search(wanted);
  }, [search]);
  // Run a linked search once, as soon as the mod is there to answer it.
  const linkedRan = useRef('');
  useEffect(() => {
    const key = linkedClasses.join(',');
    if (!key || !connected || linkedRan.current === key) return;
    linkedRan.current = key;
    onSearch(linkedClasses);
  }, [linkedClasses, connected, onSearch]);
  const onClear = useCallback(() => {
    setLastAction(null);
    clear();
  }, [clear]);
  const onRefresh = useCallback(() => { void refresh(); }, [refresh]);

  const confirm = pending ? itemActionConfirm(pending.action, pending.items, pending.level) : null;
  const showImage = !!map.imagePath && !view.imageFailed;

  return (
    <Modal
      isOpen={true}
      onClose={onClose}
      title={`${map.displayName} Item Finder`}
      description="Every instance of an item class on the server — on the ground, in storage or on a player — via the companion mod."
      icon={PackageSearch}
      inline={isPanel}
      className={cx(!isPanel && 'h-[90vh] max-w-none w-[90vw]')}
    >
      <div className="flex flex-col h-full gap-4" data-testid="item-finder-view">
        {/* The search: always here, never behind a toggle. */}
        <ItemFinderBar
          result={result}
          searched={slotClasses}
          loading={finder.loading}
          busy={finder.busy}
          error={finder.error}
          visibleItems={visibleItems}
          places={shownPlaces}
          onTogglePlace={togglePlace}
          includeInventories={includeInventories}
          onIncludeInventories={setIncludeInventories}
          onSearch={onSearch}
          onRefresh={onRefresh}
          onClear={onClear}
          onSelectAll={selectAllOfClass}
          initialClasses={linkedClasses}
        />

        <div className="flex-1 flex gap-4 min-h-0">
          {/* Map */}
          <div
            ref={view.viewportRef}
            {...view.viewportHandlers}
            onPointerDown={(e) => {
              shiftHeld.current = e.shiftKey;
              view.viewportHandlers.onPointerDown(e);
            }}
            data-testid="item-finder-map"
            className={cx(
              'relative flex-1 min-w-0 bg-black rounded-xl overflow-hidden border border-gray-200 dark:border-gray-800 select-none touch-none',
              view.isPanning ? 'cursor-grabbing' : 'cursor-grab',
            )}
          >
            {/* Content layer: the imagery only, carrying the pan/zoom. */}
            {showImage ? (
              <MapImageLayer view={view} map={map} />
            ) : (
              <div className="absolute inset-0 flex items-center justify-center text-xs text-gray-400 pointer-events-none">
                No map preview for "{map.displayName}"
              </div>
            )}

            {/* Overlay: carries the pan, not the zoom, so markers keep a constant
                on-screen size and a drag re-renders none of them. */}
            {view.size > 0 && groups.length > 0 && (
              <div style={view.overlayStyle} className="pointer-events-none" data-testid="item-finder-layer">
                <ItemFinderLayer
                  groups={groups}
                  classes={slotClasses}
                  view={view}
                  selected={selected}
                  onSelect={selectItems}
                />
              </div>
            )}

            {finder.loading && (
              <div className="absolute top-3 left-3 z-20 px-2.5 py-1.5 rounded-lg bg-gray-900/90 text-[11px] font-medium text-gray-100 shadow-lg pointer-events-none">
                Searching…
              </div>
            )}

            {toast && (
              <div
                role="status"
                data-testid="item-finder-toast"
                className="absolute bottom-3 left-3 z-20 max-w-[80%] px-2.5 py-1.5 rounded-lg bg-gray-900/90 text-[11px] font-medium text-gray-100 shadow-lg pointer-events-none"
              >
                {toast}
              </div>
            )}

            {view.canZoom && <MapZoomControls map={view} />}
          </div>

          {/* Right rail: the selection, or a summary of the search when there is none. */}
          {selectedItems.length > 0 ? (
            <div className={cx(RAIL, 'flex flex-col')}>
              <ItemFinderPanel
                items={selectedItems}
                classes={slotClasses}
                serverStartedAt={result?.serverStartedAt ?? null}
                clockOffset={finder.clockOffset}
                busy={finder.busy}
                onCentre={centreOnItem}
                onRemove={removeSelected}
                onClear={clearSelection}
                onAction={requestItemAction}
              />
            </div>
          ) : (
            <div className={cx(RAIL, 'overflow-y-auto p-4')} data-testid="item-finder-rail">
              <ItemFinderSummary
                connected={connected}
                result={result}
                searched={slotClasses}
                loading={finder.loading}
                visibleItems={visibleItems}
                markerCount={groups.length}
                places={shownPlaces}
                lastAction={lastAction}
              />
            </div>
          )}
        </div>

        {/* Delete, expire and ruin. The message counts what is about to be touched
            and where it is — an item in a backpack is someone's gear. */}
        <ConfirmDialog
          open={!!pending}
          title={confirm?.title ?? 'Item action'}
          destructive
          message={confirm ? (
            <div data-testid="item-action-confirm">
              <p>{confirm.question}</p>
              {confirm.breakdown && <p className="mt-1 font-medium">{confirm.breakdown}.</p>}
              {confirm.notes.map(note => (
                <p key={note} className="mt-2 text-xs text-gray-500 dark:text-gray-400">{note}</p>
              ))}
            </div>
          ) : null}
          confirmLabel={confirm?.confirmLabel}
          busy={finder.busy}
          onCancel={() => setPending(null)}
          onConfirm={async () => {
            if (!pending) return;
            const { action, level, items } = pending;
            setPending(null);
            await runItemAction(action, items, level);
          }}
        />
      </div>
    </Modal>
  );
}
