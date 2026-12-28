import { useEffect, useMemo, useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import {
  ChevronDown, Gauge, Hourglass, LocateFixed, PackageSearch, TimerReset, Trash2, Wrench, X,
} from 'lucide-react';
import { Button } from '../base/button/button';
import { Dropdown } from '../base/dropdown/dropdown';
import { cx } from '@/utils/cx';
import { useCatalog } from '@/contexts/CatalogContext';
import type { FoundItem, ItemActionKind } from '@/types/items';
import { HEALTH_LEVELS, markerColor } from '@/utils/itemCondition';
import {
  ITEM_ACTION_LABEL, ITEM_PLACES, ITEM_SLOTS, attachmentsNotListed, conditionText,
  contentsCountText, contentsSummary, describeDespawn, describeLocation, describeSpawn,
  formatAge, locationText, nameClasses, placeCounts, quantityText, slotIndex,
  type ItemFact, type NamedClass,
} from '@/utils/itemFinder';
// Presentational pieces only — the rail's row and header — so the two screens read
// alike. Nothing here reaches CF Tools.
import { PanelHeader, Row, fmtPos } from '../live/LiveSidePanel';

interface ItemFinderPanelProps {
  /** The selected items, resolved against the current results. Never empty. */
  items: FoundItem[];
  /** The searched classes, in slot order. */
  classes: string[];
  serverStartedAt: number | null;
  /** Backend clock minus browser clock, ms — see `useItemFinder`. */
  clockOffset: number;
  /** An action is in flight. */
  busy: boolean;
  /** Pan the map to an item. */
  onCentre: (item: FoundItem) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
  /** Ask for an action on the whole selection. The screen owns the confirmation. */
  onAction: (action: ItemActionKind, level?: number) => void;
}

/** Rows beyond this are summarised: a 2,000-item selection is a number, not a list to read. */
const LIST_LIMIT = 200;

/**
 * The present on the backend's clock, re-read once a second.
 *
 * Lives in the stat card rather than in the screen so the interval exists only
 * while a single item's card is on screen — a countdown nobody is looking at should
 * not be re-rendering anything.
 */
function useServerNow(clockOffset: number): number {
  const [now, setNow] = useState(() => Date.now() + clockOffset);
  useEffect(() => {
    const tick = () => setNow(Date.now() + clockOffset);
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [clockOffset]);
  return now;
}

const SECTION = 'py-1.5 border-b border-gray-100 dark:border-gray-800 last:border-0';

/** A labelled fact whose text may wrap — `Row` truncates to one line, which a sentence cannot survive. */
function Fact({ label, fact, testId }: { label: string; fact: ItemFact; testId: string }) {
  return (
    <div className={SECTION} data-testid={testId}>
      <div className="text-xs text-gray-500 dark:text-gray-400">{label}</div>
      <div className="mt-0.5 text-xs font-medium text-gray-900 dark:text-white tabular-nums">{fact.text}</div>
      {fact.notes.map(note => (
        <div key={note} className="mt-0.5 text-[11px] leading-snug text-gray-500 dark:text-gray-400">{note}</div>
      ))}
    </div>
  );
}

/**
 * A titled list of classes — what is attached to the item, or what is in it. Each
 * row leads with the catalog's display name and keeps the class beside it, since
 * the class is what an admin searches for next.
 */
function ClassList({ label, summary, rows, more, testId }: {
  label: string;
  /** Right-aligned beside the label: a count, "5 of 23 items", "Empty". */
  summary: string;
  rows: NamedClass[];
  /** How many more exist than are listed. */
  more?: number;
  testId: string;
}) {
  return (
    <div className={SECTION} data-testid={testId}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs text-gray-500 dark:text-gray-400">{label}</span>
        <span className="text-xs font-medium text-gray-900 dark:text-white tabular-nums">{summary}</span>
      </div>
      {rows.length > 0 && (
        <ul className="mt-1 space-y-0.5">
          {rows.map((row, i) => (
            // Index keys: the same class can be listed twice, and the list never
            // reorders within one card.
            <li key={`${row.cls}:${i}`} className="flex items-baseline justify-between gap-2 min-w-0">
              {row.displayName ? (
                <>
                  <span className="min-w-0 truncate text-xs font-medium text-gray-900 dark:text-white">
                    {row.displayName}
                  </span>
                  <span className="max-w-[50%] shrink-0 truncate font-mono text-[10px] text-gray-500 dark:text-gray-400" title={row.cls}>
                    {row.cls}
                  </span>
                </>
              ) : (
                <span className="min-w-0 truncate font-mono text-xs font-medium text-gray-900 dark:text-white" title={row.cls}>
                  {row.cls}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {!!more && more > 0 && (
        <p className="mt-0.5 text-[11px] text-gray-500 dark:text-gray-400">+{more} more</p>
      )}
    </div>
  );
}

function ConditionDot({ item }: { item: FoundItem }) {
  return (
    <span
      className="inline-block size-2 rounded-full shrink-0"
      style={{ backgroundColor: markerColor(item.damageState) }}
      aria-hidden="true"
    />
  );
}

function StatCard({ item, serverStartedAt, clockOffset, onCentre }: {
  item: FoundItem;
  serverStartedAt: number | null;
  clockOffset: number;
  onCentre: (item: FoundItem) => void;
}) {
  const now = useServerNow(clockOffset);
  const { displayNameFor } = useCatalog();
  const quantity = quantityText(item);
  const attachments = useMemo(
    () => nameClasses(item.attachments, displayNameFor),
    [item.attachments, displayNameFor],
  );
  const cargo = useMemo(() => nameClasses(item.cargo, displayNameFor), [item.cargo, displayNameFor]);
  // Null for anything that is not a container — which then has no Contents at all,
  // as opposed to a container that is empty.
  const contents = contentsCountText(item);
  return (
    <div data-testid="item-stat-card">
      <Row label="Class"><span className="font-mono">{item.cls}</span></Row>
      <Row label="Condition">
        <span className="inline-flex items-center gap-1.5">
          <ConditionDot item={item} />
          {conditionText(item)}
        </span>
      </Row>
      {quantity && <Row label="Quantity">{quantity}</Row>}
      {/* Plain text: there are no player markers on this map to jump to. */}
      <Fact label="Location" testId="item-location" fact={describeLocation(item)} />
      <Row label="Position">
        <button
          type="button"
          onClick={() => onCentre(item)}
          className="inline-flex items-center gap-1 hover:text-primary-600 dark:hover:text-primary-400"
          title="Centre the map here"
        >
          <LocateFixed size={11} />
          {fmtPos(item.pos)}
        </button>
      </Row>
      {item.attachmentCount > 0 && (
        <ClassList
          label="Attachments"
          testId="item-attachments"
          summary={String(item.attachmentCount)}
          rows={attachments}
          more={attachmentsNotListed(item)}
        />
      )}
      {contents && (
        <ClassList label="Contents" testId="item-contents" summary={contents} rows={cargo} />
      )}
      <Fact label="Spawned" testId="item-spawned" fact={describeSpawn(item, now, serverStartedAt)} />
      <Fact label="Despawns in" testId="item-despawn" fact={describeDespawn(item, now)} />
      <Row label="Configured lifetime">
        {item.lifetimeMax != null && item.lifetimeMax > 0 ? formatAge(item.lifetimeMax) : '—'}
      </Row>
    </div>
  );
}

function SelectionList({ items, classes, onRemove, onCentre }: {
  items: FoundItem[];
  classes: string[];
  onRemove: (id: string) => void;
  onCentre: (item: FoundItem) => void;
}) {
  const counts = useMemo(() => placeCounts(items), [items]);
  const shown = items.length > LIST_LIMIT ? items.slice(0, LIST_LIMIT) : items;
  return (
    <div data-testid="item-selection">
      {ITEM_PLACES.map(({ key, label }) => (
        <Row key={key} label={label}>{counts[key]}</Row>
      ))}
      {/* No height cap or scroll of its own: the panel body is the one scroller, so
          the list uses whatever the rail has rather than a window inside it. */}
      <ul className="mt-2 rounded-lg border border-gray-200 divide-y divide-gray-100 bg-white dark:border-gray-800 dark:divide-gray-800 dark:bg-gray-950/40">
        {shown.map((item) => {
          const name = item.displayName || item.cls;
          // A count, never the lists: the row is one of up to two hundred.
          const holds = contentsSummary(item);
          return (
            <li key={item.id} data-testid="item-selection-row" className="flex items-center gap-2 px-2 py-1.5">
              <span
                className={cx('block size-2 rounded-full shrink-0', ITEM_SLOTS[slotIndex(classes, item.cls)].bg)}
                aria-hidden="true"
              />
              <button
                type="button"
                onClick={() => onCentre(item)}
                className="min-w-0 flex-1 text-left"
                title="Centre the map here"
              >
                <span className="block truncate text-xs font-medium text-gray-900 dark:text-white">{name}</span>
                <span className="block truncate text-[11px] text-gray-500 dark:text-gray-400">
                  {locationText(item)} · {conditionText(item)}
                </span>
                {holds && (
                  <span
                    data-testid="item-selection-contents"
                    className="block truncate text-[11px] text-gray-500 dark:text-gray-400"
                  >
                    {holds}
                  </span>
                )}
              </button>
              <ConditionDot item={item} />
              <button
                type="button"
                onClick={() => onRemove(item.id)}
                aria-label={`Remove ${name} from the selection`}
                title="Remove from the selection"
                className="shrink-0 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
              >
                <X size={13} />
              </button>
            </li>
          );
        })}
      </ul>
      {items.length > shown.length && (
        <p className="mt-1.5 text-[11px] text-gray-400 dark:text-gray-500">
          and {items.length - shown.length} more — every one of them is included in an action.
        </p>
      )}
    </div>
  );
}

// The trigger is a react-aria button (MenuTrigger needs a pressable child), dressed
// to match Button size="xs" variant="secondary-gray" beside it.
const MENU_TRIGGER = 'inline-flex items-center justify-start rounded-lg font-semibold transition-all outline-none focus:ring-4 focus:ring-primary-100 bg-white text-gray-700 hover:bg-gray-50 border border-gray-300 shadow-sm dark:bg-gray-800 dark:text-gray-300 dark:border-gray-700 dark:hover:bg-gray-700 px-2 py-1.5 text-xs gap-1.5';

function ItemActionsBar({ count, busy, onAction }: {
  count: number;
  busy: boolean;
  onAction: (action: ItemActionKind, level?: number) => void;
}) {
  return (
    <div className="space-y-2" data-testid="item-actions">
      <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
        Item actions · {count} selected
      </p>
      <div className="grid grid-cols-2 gap-1.5">
        <Button
          size="xs" variant="secondary-gray" icon={TimerReset} className="justify-start"
          disabled={busy}
          onClick={() => onAction('resetLifetime')}
          title="Top the lifetime back up to its configured maximum"
        >
          {ITEM_ACTION_LABEL.resetLifetime}
        </Button>
        <Button
          size="xs" variant="secondary-gray" icon={Wrench} className="justify-start"
          disabled={busy}
          onClick={() => onAction('repair')}
          title="Restore to pristine"
        >
          {ITEM_ACTION_LABEL.repair}
        </Button>
        <Dropdown.Root>
          <AriaButton
            isDisabled={busy}
            className={({ isDisabled }) => cx(MENU_TRIGGER, isDisabled && 'opacity-50 cursor-not-allowed')}
          >
            <Gauge size={14} className="shrink-0" />
            {ITEM_ACTION_LABEL.setHealthLevel}
            <ChevronDown size={12} className="ml-auto shrink-0" />
          </AriaButton>
          <Dropdown.Popover placement="top start" className="w-44">
            <Dropdown.Menu
              aria-label="Set condition"
              onAction={(key) => onAction('setHealthLevel', Number(key))}
            >
              {HEALTH_LEVELS.map(h => (
                <Dropdown.Item key={h.level} id={String(h.level)} label={h.label} textValue={h.label} />
              ))}
            </Dropdown.Menu>
          </Dropdown.Popover>
        </Dropdown.Root>
        <Button
          size="xs" variant="error-secondary" icon={Hourglass} className="justify-start"
          disabled={busy}
          onClick={() => onAction('expire')}
          title="Cut the remaining lifetime short so the Central Economy cleans it up"
        >
          {ITEM_ACTION_LABEL.expire}
        </Button>
        <Button
          size="xs" variant="error-secondary" icon={Trash2} className="justify-start"
          disabled={busy}
          onClick={() => onAction('delete')}
        >
          {ITEM_ACTION_LABEL.delete}
        </Button>
      </div>
      {busy && <p className="text-[11px] text-gray-500 dark:text-gray-400">Working…</p>}
    </div>
  );
}

/**
 * The item finder's selection, in the screen's right rail.
 *
 * One item is a stat card — what it is, what state it is in, what is on and in it,
 * when it appeared and when it goes. Several are a list to prune. Either way the
 * same action bar acts on the whole selection, and nothing destructive fires from
 * here: the panel only asks, and the screen decides whether a confirmation stands
 * in the way.
 */
export default function ItemFinderPanel({
  items, classes, serverStartedAt, clockOffset, busy,
  onCentre, onRemove, onClear, onAction,
}: ItemFinderPanelProps) {
  const single = items.length === 1 ? items[0] : null;
  const title = single
    ? (single.displayName || single.cls)
    : `${items.length} items selected`;

  return (
    <div data-testid="item-finder-panel" className="flex flex-col min-h-0 flex-1">
      <div className="px-4 pt-4 shrink-0">
        <PanelHeader icon={PackageSearch} title={title} onClear={onClear} />
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-3">
        {single ? (
          <StatCard
            // A different item is a fresh card, clock and all.
            key={single.id}
            item={single}
            serverStartedAt={serverStartedAt}
            clockOffset={clockOffset}
            onCentre={onCentre}
          />
        ) : (
          <SelectionList items={items} classes={classes} onRemove={onRemove} onCentre={onCentre} />
        )}
      </div>
      {/* Pinned under the scroll, so a long card — a rifle's attachments, a crate's
          contents — never pushes the actions out of reach. */}
      <div className="shrink-0 border-t border-gray-200 px-4 py-3 dark:border-gray-800">
        <ItemActionsBar count={items.length} busy={busy} onAction={onAction} />
      </div>
    </div>
  );
}
