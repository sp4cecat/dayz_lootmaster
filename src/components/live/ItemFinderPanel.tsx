import React, { useEffect, useMemo, useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import {
  ChevronDown, Gauge, Hourglass, LocateFixed, PackageSearch, TimerReset, Trash2, Wrench, X,
} from 'lucide-react';
import { Button } from '../base/button/button';
import { Dropdown } from '../base/dropdown/dropdown';
import { cx } from '@/utils/cx';
import type { FoundItem, ItemActionKind } from '@/types/items';
import { HEALTH_LEVELS, markerColor } from '@/utils/itemCondition';
import {
  ITEM_ACTION_LABEL, ITEM_PLACES, ITEM_SLOTS, conditionText, describeDespawn, describeSpawn,
  formatAge, holderLabel, itemPlace, locationText, placeCounts, quantityText, slotIndex,
  type ItemFact,
} from '@/utils/itemFinder';
import { PanelHeader, Row, fmtPos } from './LiveSidePanel';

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
  /** The roster id of an online player by steam64, or null when they are not on it. */
  rosterIdFor: (steam64: string) => string | null;
  onSelectPlayer: (rosterId: string) => void;
  /** Pan the map to an item. */
  onCentre: (item: FoundItem) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
  /** Ask for an action on the whole selection. The map owns the confirmation. */
  onAction: (action: ItemActionKind, level?: number) => void;
  /** The contextual GameLabs panel. */
  footer?: React.ReactNode;
}

/** Rows beyond this are summarised: a 2,000-item selection is a number, not a list to read. */
const LIST_LIMIT = 200;

/**
 * The present on the backend's clock, re-read once a second.
 *
 * Lives in the stat card rather than in the map so the interval exists only while
 * a single item's card is on screen — a countdown nobody is looking at should not
 * be re-rendering anything.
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

/** A labelled fact whose text may wrap — `Row` truncates to one line, which a sentence cannot survive. */
function Fact({ label, fact, testId }: { label: string; fact: ItemFact; testId: string }) {
  return (
    <div className="py-1.5 border-b border-gray-100 dark:border-gray-800 last:border-0" data-testid={testId}>
      <div className="text-xs text-gray-500 dark:text-gray-400">{label}</div>
      <div className="mt-0.5 text-xs font-medium text-gray-900 dark:text-white tabular-nums">{fact.text}</div>
      {fact.notes.map(note => (
        <div key={note} className="mt-0.5 text-[11px] leading-snug text-gray-500 dark:text-gray-400">{note}</div>
      ))}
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

/** Where the item is; a carried item names its holder as a way to jump to them. */
function Location({ item, rosterIdFor, onSelectPlayer }: {
  item: FoundItem;
  rosterIdFor: (steam64: string) => string | null;
  onSelectPlayer: (rosterId: string) => void;
}) {
  const who = holderLabel(item);
  const rosterId = item.holderId ? rosterIdFor(item.holderId) : null;
  // An AI or a body has no identity, and a player who has since logged off has no
  // marker to select — both fall back to plain text.
  if (itemPlace(item) !== 'carried' || !who || !rosterId) {
    return <span title={locationText(item)}>{locationText(item)}</span>;
  }
  return (
    <span>
      Carried by{' '}
      <button
        type="button"
        data-testid="item-holder"
        onClick={() => onSelectPlayer(rosterId)}
        className="font-medium text-primary-600 hover:underline dark:text-primary-400"
        title="Select this player on the map"
      >
        {who}
      </button>
      {item.where === 'hands' ? ' (in hands)' : ''}
    </span>
  );
}

function StatCard({ item, serverStartedAt, clockOffset, rosterIdFor, onSelectPlayer, onCentre }: {
  item: FoundItem;
  serverStartedAt: number | null;
  clockOffset: number;
  rosterIdFor: (steam64: string) => string | null;
  onSelectPlayer: (rosterId: string) => void;
  onCentre: (item: FoundItem) => void;
}) {
  const now = useServerNow(clockOffset);
  const quantity = quantityText(item);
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
      <Row label="Location">
        <Location item={item} rosterIdFor={rosterIdFor} onSelectPlayer={onSelectPlayer} />
      </Row>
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
      <ul className="mt-2 max-h-64 overflow-y-auto rounded-lg border border-gray-200 divide-y divide-gray-100 bg-white dark:border-gray-800 dark:divide-gray-800 dark:bg-gray-950/40">
        {shown.map((item) => {
          const name = item.displayName || item.cls;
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
 * The item finder's selection, in the Live map's right rail.
 *
 * One item is a stat card — what it is, what state it is in, when it appeared and
 * when it goes. Several are a list to prune. Either way the same action bar acts on
 * the whole selection, and nothing destructive fires from here: the panel only
 * asks, and the map decides whether a confirmation stands in the way.
 */
export default function ItemFinderPanel({
  items, classes, serverStartedAt, clockOffset, busy, rosterIdFor,
  onSelectPlayer, onCentre, onRemove, onClear, onAction, footer,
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
      <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-4">
        {single ? (
          <StatCard
            // A different item is a fresh card, clock and all.
            key={single.id}
            item={single}
            serverStartedAt={serverStartedAt}
            clockOffset={clockOffset}
            rosterIdFor={rosterIdFor}
            onSelectPlayer={onSelectPlayer}
            onCentre={onCentre}
          />
        ) : (
          <SelectionList items={items} classes={classes} onRemove={onRemove} onCentre={onCentre} />
        )}
        <div className="mt-3">
          <ItemActionsBar count={items.length} busy={busy} onAction={onAction} />
        </div>
        {footer && <div className="mt-3">{footer}</div>}
      </div>
    </div>
  );
}
