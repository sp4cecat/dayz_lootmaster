import React, { useEffect, useMemo, useState } from 'react';
import { Modal } from '@/components/base/modal/modal';
import { Button } from '@/components/base/button/button';
import { Badge } from '@/components/base/badges/badges';
import { AlertTriangle, LayersThree01, Package, RefreshCcw01, BarChart01 } from '@untitledui/icons';
import { cx } from '@/utils/cx';
import { useCatalog } from '@/contexts/CatalogContext';
import {
  CARRIER_KINDS, defaultMaxFor, entriesOf, parseTier, pointsOf,
  type CarrierEntry, type CarrierListKind, type CarrierLootModel, type CarrierValidation,
} from '@/utils/carrierLoot';
import {
  aggregateOpenings, simulateOpening,
  type OpeningStats, type SimAttachment, type SimOpening, type SimPointResult,
} from '@/utils/carrierLootSimulator';
import { KIND_LABEL, TIER_BADGE, percent } from './carrierLootUi';

interface CarrierLootSimulatorProps {
  isOpen: boolean;
  onClose: () => void;
  model: CarrierLootModel;
  validation: CarrierValidation;
}

const RUNS = 1000;

/** "Optic (Battery9V), Mag" - a nested attachment in brackets after what it sits on. */
function attachmentText(list: SimAttachment[]): string {
  return list
    .map((a) => (a.attachments.length ? `${a.type} (${attachmentText(a.attachments)})` : a.type))
    .join(', ');
}

interface Grouped {
  result: SimPointResult;
  count: number;
  points: number[];
}

/** Identical spawns folded into one "xN" row, so sixty ammo boxes stay readable. */
function groupFilled(results: SimPointResult[]): Grouped[] {
  const map = new Map<string, Grouped>();
  for (const r of results) {
    const key = `${r.tier}|${r.type}|${attachmentText(r.attachments || [])}`;
    const existing = map.get(key);
    if (existing) {
      existing.count++;
      existing.points.push(r.pointNumber);
    } else {
      map.set(key, { result: r, count: 1, points: [r.pointNumber] });
    }
  }
  return [...map.values()];
}

/** How an entry is restricted, for the odds table: its pin, else its tier, else "any". */
function placement(model: CarrierLootModel, kind: CarrierListKind, entry: CarrierEntry): string {
  if (entry.pinPointId) {
    const at = pointsOf(model, kind).findIndex((p) => p.id === entry.pinPointId);
    return at >= 0 ? `point #${at + 1}` : 'pinned';
  }
  const tier = parseTier(entry.tier);
  return tier === 'none' ? 'any tier' : tier === 'invalid' ? entry.tier : tier;
}

const SectionHeader: React.FC<{ icon: React.ElementType; title: string; hint?: React.ReactNode; children?: React.ReactNode }> = ({
  icon: Icon, title, hint, children,
}) => (
  <div className="flex items-start justify-between gap-3 mb-3">
    <div className="min-w-0">
      <span className="text-xs font-bold uppercase tracking-wider text-gray-400 flex items-center gap-1.5">
        <Icon size={14} /> {title}
      </span>
      {hint && <p className="text-xs text-gray-400 mt-0.5">{hint}</p>}
    </div>
    <div className="shrink-0">{children}</div>
  </div>
);

/**
 * What a door opening yields, rolled with the mod's own rules: one sample opening, and the
 * odds over many. Mount it fresh each time it is opened (it rolls on mount).
 */
export const CarrierLootSimulator: React.FC<CarrierLootSimulatorProps> = ({ isOpen, onClose, model, validation }) => {
  const { displayNameFor } = useCatalog();
  const [opening, setOpening] = useState<SimOpening | null>(null);
  const [stats, setStats] = useState<OpeningStats | null>(null);

  const roll = () => setOpening(simulateOpening(model, validation));

  useEffect(() => {
    roll();
    setStats(aggregateOpenings(model, validation, RUNS));
    // The modal is remounted per opening, so the model cannot change underneath it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const byKind = useMemo(() => {
    const out: Record<CarrierListKind, { filled: Grouped[]; skipped: number; empty: number[] }> = {
      gun: { filled: [], skipped: 0, empty: [] },
      item: { filled: [], skipped: 0, empty: [] },
    };
    if (!opening) return out;
    for (const kind of CARRIER_KINDS) {
      const results = opening.points.filter((p) => p.kind === kind);
      out[kind].filled = groupFilled(results.filter((p) => p.outcome === 'filled'));
      out[kind].skipped = results.filter((p) => p.outcome === 'skipped').length;
      out[kind].empty = results.filter((p) => p.outcome === 'empty').map((p) => p.pointNumber);
    }
    return out;
  }, [opening]);

  const oddsById = useMemo(() => new Map((stats?.entries ?? []).map((e) => [e.entryId, e])), [stats]);
  const nothingToRoll = model.gunPoints.length + model.itemPoints.length === 0;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Door Opening Simulator" icon={Package} maxWidth="max-w-5xl"
      className="max-h-[calc(100vh-2rem)]"
      description="What the carrier security room is filled with when the door opens, rolled the way the mod does it.">
      <div className="space-y-8">
        {validation.state !== 'active' && (
          <div className="flex items-start gap-2.5 rounded-lg border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-500/10 p-3">
            <AlertTriangle size={18} className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="text-amber-800 dark:text-amber-200 text-xs">
              {validation.state === 'disabled'
                ? "The config is switched off, so on the server the room is still filled by DeerIsle's own loot. This is what it would spawn once enabled."
                : "Nothing in the config is usable, so the mod falls back to DeerIsle's own loot and spawns none of this."}
            </div>
          </div>
        )}

        <section>
          <SectionHeader icon={LayersThree01} title="One opening"
            hint={opening && !nothingToRoll
              ? <><span className="font-medium">{opening.guns} gun{opening.guns === 1 ? '' : 's'}</span> and <span className="font-medium">{opening.items} item{opening.items === 1 ? '' : 's'}</span> spawned.</>
              : 'There are no spawn points to fill.'}>
            <Button size="sm" variant="secondary-gray" icon={RefreshCcw01} onClick={roll} disabled={nothingToRoll}>Re-roll</Button>
          </SectionHeader>

          <div className="grid grid-cols-2 gap-4">
            {CARRIER_KINDS.map((kind) => {
              const data = byKind[kind];
              return (
                <div key={kind}>
                  <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 mb-2">{KIND_LABEL[kind].title}</p>
                  <div className="rounded-lg border border-gray-200 dark:border-gray-800 divide-y divide-gray-100 dark:divide-gray-800 max-h-80 overflow-auto">
                    {data.filled.length === 0 && (
                      <p className="px-3 py-3 text-sm text-gray-400">Nothing spawned.</p>
                    )}
                    {data.filled.map((g, i) => {
                      const attachments = g.result.attachments || [];
                      const name = displayNameFor(g.result.type);
                      return (
                        <div key={i} className="px-3 py-1.5">
                          <div className="flex items-center gap-2 text-sm">
                            {g.count > 1 && <Badge size="sm" color="gray">×{g.count}</Badge>}
                            <span className="font-mono text-gray-800 dark:text-gray-200 truncate" title={name}>{g.result.type}</span>
                            <Badge size="sm" color={TIER_BADGE[g.result.tier]}>{g.result.tier}</Badge>
                            <span className="ml-auto shrink-0 text-[11px] tabular-nums text-gray-400" title="Spawn point number(s)">
                              {g.points.length <= 4 ? g.points.map((n) => `#${n}`).join(' ') : `${g.points.length} points`}
                            </span>
                          </div>
                          {attachments.length > 0 && (
                            <p className="mt-0.5 pl-1 text-xs text-gray-500 dark:text-gray-400">with {attachmentText(attachments)}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <p className="text-[11px] text-gray-400 mt-1.5">
                    {data.skipped} point{data.skipped === 1 ? '' : 's'} not filled this time
                    {data.empty.length > 0 && (
                      <span className="text-amber-600 dark:text-amber-400">
                        {' · '}{data.empty.length} left empty because no entry could go there ({data.empty.map((n) => `#${n}`).join(', ')})
                      </span>
                    )}
                  </p>
                </div>
              );
            })}
          </div>
        </section>

        <section>
          <SectionHeader icon={BarChart01} title={`Odds over ${RUNS.toLocaleString()} openings`}
            hint={stats && !nothingToRoll
              ? <>On average <span className="font-medium">{stats.meanGuns.toFixed(1)} guns</span> and <span className="font-medium">{stats.meanItems.toFixed(1)} items</span> per opening, between {stats.minTotal} and {stats.maxTotal} things in total.</>
              : undefined}>
            <Button size="sm" variant="secondary-gray" icon={RefreshCcw01} disabled={nothingToRoll}
              onClick={() => setStats(aggregateOpenings(model, validation, RUNS))}>Run again</Button>
          </SectionHeader>

          <div className="grid grid-cols-2 gap-4">
            {CARRIER_KINDS.map((kind) => {
              const entries = entriesOf(model, kind);
              const limit = defaultMaxFor(kind);
              return (
                <div key={kind}>
                  <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 mb-2">{KIND_LABEL[kind].title}</p>
                  <div className="rounded-lg border border-gray-200 dark:border-gray-800 max-h-80 overflow-auto">
                    <div className="flex items-center gap-2 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-gray-400 border-b border-gray-100 dark:border-gray-800 sticky top-0 bg-white dark:bg-gray-900">
                      <span className="flex-1">Entry</span>
                      <span className="w-20">Goes on</span>
                      <span className="w-14 text-right">Appears</span>
                      <span className="w-10 text-right">Avg</span>
                      <span className="w-10 text-right">Most</span>
                    </div>
                    {entries.length === 0 && <p className="px-3 py-3 text-sm text-gray-400">No entries.</p>}
                    {entries.map((entry) => {
                      const odds = oddsById.get(entry.id);
                      const ignored = validation.deadEntryIds.has(entry.id);
                      const never = !!odds && odds.appearRate === 0;
                      const cap = entry.maxCount > 0 ? entry.maxCount : limit;
                      return (
                        <div key={entry.id} className="flex items-center gap-2 px-3 py-1.5 text-sm border-b border-gray-50 dark:border-gray-800/50 last:border-0">
                          <span className={cx('flex-1 truncate font-mono', ignored ? 'text-gray-400 line-through' : 'text-gray-700 dark:text-gray-300')}>
                            {entry.type || '(no class)'}
                          </span>
                          <span className="w-20 truncate text-xs text-gray-400">{ignored ? 'ignored' : placement(model, kind, entry)}</span>
                          <span className={cx('w-14 text-right tabular-nums', never ? 'font-semibold text-amber-600 dark:text-amber-400' : 'text-gray-600 dark:text-gray-300')}>
                            {odds ? (never ? 'never' : percent(odds.appearRate)) : '—'}
                          </span>
                          <span className="w-10 text-right tabular-nums text-gray-500 dark:text-gray-400">{odds ? odds.meanCopies.toFixed(2) : '—'}</span>
                          <span className="w-10 text-right tabular-nums text-gray-500 dark:text-gray-400" title={cap > 0 ? `Limit ${cap}` : 'No limit'}>
                            {odds ? odds.maxCopies : '—'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          <p className="text-[11px] text-gray-400 mt-3 leading-relaxed">
            <span className="font-medium">Appears</span> = share of openings with at least one copy · <span className="font-medium">Avg</span> = mean copies per opening ·{' '}
            <span className="font-medium">Most</span> = most copies seen in one opening. Attachments listed above are what the mod tries to attach;
            whether each one fits is decided by the game, and anything refused is reported in the server log.
          </p>
        </section>
      </div>
    </Modal>
  );
};
