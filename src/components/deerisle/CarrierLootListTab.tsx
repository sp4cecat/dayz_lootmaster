import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown, ArrowUp, ArrowLeftRight, ChevronDown, ChevronRight, Copy, Plus, Settings2, Trash2,
} from 'lucide-react';
import { Button } from '@/components/base/button/button';
import { Badge } from '@/components/base/badges/badges';
import { ComboBox, ComboBoxItem } from '@/components/base/combobox/combobox';
import { HierarchicalTree } from '@/components/hierarchical/HierarchicalTree';
import { HierarchicalProperties } from '@/components/hierarchical/HierarchicalProperties';
import type { ChildListConfig } from '@/components/hierarchical/HierarchicalNodeItem';
import { useCatalog, useCompatibleAttachments, useMagazines } from '@/contexts/CatalogContext';
import { buildNodeIndex, findNode, findParent, materializeLinkedClones, updateNodeInList } from '@/utils/tree';
import { cx } from '@/utils/cx';
import type { LoadoutNode } from '@/types/loadouts';
import {
  CARRIER_TIERS, addEntry, addPoint, defaultMaxFor, duplicateEntry, entriesOf, entriesPinnedTo, movePoint,
  newEntry, newPoint, parseTier, parseVec3, pointsOf, removeEntry, removePoint, transferEntry, transferPoint,
  updateEntry, updatePoint,
  type CarrierEntry, type CarrierIssue, type CarrierListKind, type CarrierLootModel, type CarrierPoint,
  type CarrierValidation, type Vec3,
} from '@/utils/carrierLoot';
import { CarrierRoomPlot } from './CarrierRoomPlot';
import { NumCell } from './NumCell';
import { KIND_LABEL, TIER_BADGE, TIER_LABEL, type CarrierSelection } from './carrierLootUi';

interface CarrierLootListTabProps {
  kind: CarrierListKind;
  model: CarrierLootModel;
  onChange: (next: CarrierLootModel) => void;
  validation: CarrierValidation;
  selection: CarrierSelection | null;
  onSelect: (selection: CarrierSelection | null) => void;
  /** Selecting a point on the plot may belong to the other tab. */
  onSelectPoint: (kind: CarrierListKind, pointId: string) => void;
  typeOptions: string[];
}

// The mod's attachments nest (an optic carries its battery) but have no cargo and no
// select-one group, so the tree offers the one list.
const ATTACHMENT_LISTS: ChildListConfig[] = [{ key: 'attachments', label: 'Attachments', icon: Settings2 }];

const selectClass = cx(
  'w-full rounded-md border border-gray-300 bg-white px-1.5 py-1 text-xs text-gray-900 shadow-sm',
  'focus:border-primary-400 focus:outline-none focus:ring-2 focus:ring-primary-100',
  'dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100 dark:focus:border-primary-500 dark:focus:ring-primary-900/40',
);

const iconButton = 'p-1.5 rounded text-gray-400 hover:bg-gray-100 hover:text-gray-700 disabled:opacity-30 disabled:hover:bg-transparent dark:hover:bg-gray-800 dark:hover:text-gray-200';

const th = 'px-2 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-400';

/** A dot in a row's first cell saying the row has a problem; the text is in the tooltip. */
const IssueDot: React.FC<{ issues?: CarrierIssue[] }> = ({ issues }) => {
  if (!issues?.length) return <span className="inline-block size-2" />;
  const error = issues.some((i) => i.severity === 'error');
  return (
    <span
      data-testid="carrier-issue-dot"
      title={issues.map((i) => i.message).join('\n')}
      className={cx('inline-block size-2 rounded-full', error ? 'bg-error-500' : 'bg-amber-500')}
    />
  );
};

function groupIssues(issues: CarrierIssue[], kind: CarrierListKind, key: 'pointId' | 'entryId'): Map<string, CarrierIssue[]> {
  const map = new Map<string, CarrierIssue[]>();
  for (const issue of issues) {
    const id = issue[key];
    if (issue.scope !== kind || !id) continue;
    const list = map.get(id);
    if (list) list.push(issue);
    else map.set(id, [issue]);
  }
  return map;
}

const countNodes = (nodes: LoadoutNode[]): number =>
  (nodes || []).reduce((sum, n) => sum + 1 + countNodes(n.attachments || []), 0);

/**
 * One half of the config: a list of spawn points, the entries that may appear on them, and
 * the room plan beside both. Rendered once for guns and once for items.
 */
export const CarrierLootListTab: React.FC<CarrierLootListTabProps> = ({
  kind, model, onChange, validation, selection, onSelect, onSelectPoint, typeOptions,
}) => {
  const { displayNameFor } = useCatalog();
  const points = pointsOf(model, kind);
  const entries = entriesOf(model, kind);
  const label = KIND_LABEL[kind];
  const other = KIND_LABEL[kind === 'gun' ? 'item' : 'gun'];

  const selectedPointId = selection?.kind === kind ? selection.pointId : undefined;
  const openEntryId = selection?.kind === kind ? selection.entryId : undefined;
  const openEntry = entries.find((e) => e.id === openEntryId);

  // The attachment being edited in the drawer, and the entry just added (to focus its class box).
  const [attachmentId, setAttachmentId] = useState<string | null>(null);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [freshEntryId, setFreshEntryId] = useState<string | null>(null);

  useEffect(() => { setAttachmentId(null); }, [openEntryId, kind]);

  const pointIssues = useMemo(() => groupIssues(validation.issues, kind, 'pointId'), [validation.issues, kind]);
  const entryIssues = useMemo(() => groupIssues(validation.issues, kind, 'entryId'), [validation.issues, kind]);
  const listIssues = validation.issues.filter((i) => i.scope === kind && !i.pointId && !i.entryId);

  const pinCount = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of entries) if (e.pinPointId) map.set(e.pinPointId, (map.get(e.pinPointId) ?? 0) + 1);
    return map;
  }, [entries]);

  // Bring a row picked on the plot (or from the issue list) into view.
  useEffect(() => {
    const id = selectedPointId ?? openEntryId;
    if (!id) return;
    document.querySelector(`[data-carrier-row="${id}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selectedPointId, openEntryId]);

  // ---- Points ----

  const setPoint = (point: CarrierPoint) => onChange(updatePoint(model, kind, point));

  const setAxis = (point: CarrierPoint, field: 'position' | 'orientation', axis: number, value: number) => {
    const next = [...point[field]] as Vec3;
    next[axis] = value;
    setPoint({ ...point, [field]: next });
  };

  const handleAddPoint = () => {
    // Start where the selected (or last) point is, never at the world origin: a point 20 km
    // from the ship would shrink the whole room plan to one dot.
    const from = points.find((p) => p.id === selectedPointId) ?? points[points.length - 1];
    const point = newPoint('common', from);
    onChange(addPoint(model, kind, point, from?.id));
    onSelect({ kind, pointId: point.id });
  };

  const handleDeletePoint = (point: CarrierPoint, number: number) => {
    const pinned = entriesPinnedTo(model, kind, point.id);
    if (pinned.length > 0) {
      const names = pinned.map((e) => e.type || '(no class)').join(', ');
      const ok = window.confirm(
        `${label.one} point #${number} has ${pinned.length} pinned entr${pinned.length === 1 ? 'y' : 'ies'} (${names}).\n\n` +
        'Deleting the point unpins them: they stay in the list and can then appear on any point of their tier.',
      );
      if (!ok) return;
    }
    onChange(removePoint(model, kind, point.id));
    if (selectedPointId === point.id) onSelect(null);
  };

  const handleTransferPoint = (point: CarrierPoint) => {
    onChange(transferPoint(model, kind, point.id));
    if (selectedPointId === point.id) onSelect(null);
  };

  // ---- Entries ----

  const setEntry = (entry: CarrierEntry) => onChange(updateEntry(model, kind, entry));

  const handleAddEntry = () => {
    const entry = newEntry();
    onChange(addEntry(model, kind, entry));
    setFreshEntryId(entry.id);
    onSelect({ kind, entryId: entry.id });
  };

  const handleDuplicateEntry = (entry: CarrierEntry) => {
    const { model: next, id } = duplicateEntry(model, kind, entry.id);
    onChange(next);
    if (id) onSelect({ kind, entryId: id });
  };

  const handleDeleteEntry = (entry: CarrierEntry) => {
    onChange(removeEntry(model, kind, entry.id));
    if (openEntryId === entry.id) onSelect(null);
  };

  const handleTransferEntry = (entry: CarrierEntry) => {
    onChange(transferEntry(model, kind, entry.id));
    if (openEntryId === entry.id) onSelect(null);
  };

  const toggleEntry = (entry: CarrierEntry) =>
    onSelect(openEntryId === entry.id ? null : { kind, entryId: entry.id });

  /** Linked clones are a loadout-library idea this file cannot hold, so they never stay linked. */
  const commitAttachments = (entry: CarrierEntry, nodes: LoadoutNode[]) =>
    setEntry({ ...entry, attachments: materializeLinkedClones(nodes, buildNodeIndex(nodes)) });

  const addAttachment = (entry: CarrierEntry) => {
    const node: LoadoutNode = { id: crypto.randomUUID(), type: 'item', name: '', chance: 1, attachments: [], cargo: [] };
    commitAttachments(entry, [...entry.attachments, node]);
    setAttachmentId(node.id);
    setFocusNodeId(node.id);
  };

  // ---- Attachment drawer ----

  const attachmentNode = openEntry && attachmentId ? findNode(openEntry.attachments, attachmentId) : null;
  // What the selected attachment sits on: another attachment, or the entry itself.
  const attachmentParentName = useMemo(() => {
    if (!openEntry || !attachmentId) return undefined;
    const found = findParent(openEntry.attachments, attachmentId);
    if (!found) return undefined;
    return ((found.parent ? found.parent.name : openEntry.type) || '').trim() || undefined;
  }, [openEntry, attachmentId]);

  const compatibleAttachments = useCompatibleAttachments(attachmentParentName, !!attachmentParentName);
  const compatibleMagazines = useMagazines(attachmentParentName, !!attachmentParentName);
  // A magazine is listed with the attachments in this file, so offer both. Loose ammunition
  // for an internal magazine is in neither list; the class box still takes it typed by hand.
  const compatibleClasses = useMemo(() => {
    const all = [...(compatibleAttachments ?? []), ...(compatibleMagazines ?? [])];
    return all.length ? [...new Set(all)] : null;
  }, [compatibleAttachments, compatibleMagazines]);

  const classOptions = useMemo(
    () => typeOptions.map((n) => ({ id: n, name: n, displayName: displayNameFor(n) || '' })),
    [typeOptions, displayNameFor],
  );

  const defaultMax = defaultMaxFor(kind);

  return (
    <div className="flex-1 flex min-h-0">
      <div className="flex-1 min-w-0 overflow-auto p-6 space-y-6">
        {listIssues.length > 0 && (
          <div className="rounded-lg border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 space-y-1">
            {listIssues.map((issue, i) => <p key={i}>{issue.message}</p>)}
          </div>
        )}

        {/* ---------------- Spawn points ---------------- */}
        <section>
          <div className="flex items-end justify-between gap-4 mb-2">
            <div>
              <h3 className="text-sm font-bold text-gray-900 dark:text-white">
                {label.single} spawn points <span className="font-normal text-gray-400">({points.length})</span>
              </h3>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Where {label.many} may appear. Y is the height of the surface the item rests on. Leave the facing at 0 to lay
                an item down the way the game does. Paste “x y z” into X to fill all three.
              </p>
            </div>
            <Button size="xs" variant="secondary-gray" icon={Plus} onClick={handleAddPoint}>Add point</Button>
          </div>

          {points.length === 0 ? (
            <div className="rounded-lg border border-dashed border-gray-300 dark:border-gray-700 p-6 text-center text-sm text-gray-400">
              No {label.one} spawn points. Without one, no {label.one} can spawn.
            </div>
          ) : (
            <div className="rounded-lg border border-gray-200 dark:border-gray-800 overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-gray-50 dark:bg-gray-900/60">
                  <tr>
                    <th className={cx(th, 'w-12')}>#</th>
                    <th className={cx(th, 'w-32')}>Tier</th>
                    <th className={th}>X</th>
                    <th className={th}>Y (height)</th>
                    <th className={th}>Z</th>
                    <th className={cx(th, 'w-16')}>Yaw</th>
                    <th className={cx(th, 'w-16')}>Pitch</th>
                    <th className={cx(th, 'w-16')}>Roll</th>
                    <th className={cx(th, 'w-16')}>Pinned</th>
                    <th className={cx(th, 'w-36')} />
                  </tr>
                </thead>
                <tbody>
                  {points.map((point, index) => {
                    const tier = parseTier(point.tier);
                    const selected = selectedPointId === point.id;
                    return (
                      <tr
                        key={point.id}
                        data-carrier-row={point.id}
                        onClick={() => onSelect({ kind, pointId: point.id })}
                        className={cx(
                          'border-t border-gray-100 dark:border-gray-800 cursor-pointer',
                          selected ? 'bg-primary-50 dark:bg-primary-900/20' : 'hover:bg-gray-50 dark:hover:bg-gray-800/40',
                        )}
                      >
                        <td className="px-2 py-1 whitespace-nowrap tabular-nums text-gray-500">
                          <IssueDot issues={pointIssues.get(point.id)} /> <span className="ml-1">{index + 1}</span>
                        </td>
                        <td className="px-2 py-1">
                          <select
                            aria-label={`Tier of ${label.one} point ${index + 1}`}
                            className={selectClass}
                            value={tier === 'none' ? '' : point.tier.trim().toLowerCase()}
                            onChange={(e) => setPoint({ ...point, tier: e.target.value })}
                          >
                            {tier === 'none' && <option value="">Choose a tier</option>}
                            {tier === 'invalid' && <option value={point.tier.trim().toLowerCase()}>{point.tier} (unknown)</option>}
                            {CARRIER_TIERS.map((t) => <option key={t} value={t}>{TIER_LABEL[t]}</option>)}
                          </select>
                        </td>
                        {[0, 1, 2].map((axis) => (
                          <td key={axis} className="px-1 py-1 min-w-[6.5rem]">
                            <NumCell
                              aria-label={`${'XYZ'[axis]} of ${label.one} point ${index + 1}`}
                              value={point.position[axis]}
                              onCommit={(v) => setAxis(point, 'position', axis, v)}
                              onPaste={axis !== 0 ? undefined : (e) => {
                                // "13219.56 15.0 15514.35", "<x, y, z>" and "[x, y, z]" all fill the row.
                                const pasted = parseVec3(e.clipboardData.getData('text').replace(/[<>[\]()]/g, ' '));
                                if (!pasted) return;
                                e.preventDefault();
                                e.currentTarget.blur();
                                setPoint({ ...point, position: pasted });
                              }}
                            />
                          </td>
                        ))}
                        {[0, 1, 2].map((axis) => (
                          <td key={axis} className="px-1 py-1">
                            <NumCell
                              aria-label={`${['Yaw', 'Pitch', 'Roll'][axis]} of ${label.one} point ${index + 1}`}
                              value={point.orientation[axis]}
                              onCommit={(v) => setAxis(point, 'orientation', axis, v)}
                            />
                          </td>
                        ))}
                        <td className="px-2 py-1">
                          {(pinCount.get(point.id) ?? 0) > 0 && (
                            <span title={entriesPinnedTo(model, kind, point.id).map((e) => e.type || '(no class)').join('\n')}>
                              <Badge size="sm" color="gray">{pinCount.get(point.id)}</Badge>
                            </span>
                          )}
                        </td>
                        <td className="px-1 py-1" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-end">
                            <button type="button" className={iconButton} title="Move up" aria-label="Move up" disabled={index === 0}
                              onClick={() => onChange(movePoint(model, kind, point.id, -1))}><ArrowUp size={14} /></button>
                            <button type="button" className={iconButton} title="Move down" aria-label="Move down" disabled={index === points.length - 1}
                              onClick={() => onChange(movePoint(model, kind, point.id, 1))}><ArrowDown size={14} /></button>
                            <button type="button" className={iconButton} title="Duplicate" aria-label="Duplicate point"
                              onClick={() => { const copy = newPoint('common', point); onChange(addPoint(model, kind, copy, point.id)); onSelect({ kind, pointId: copy.id }); }}><Copy size={14} /></button>
                            <button type="button" className={iconButton} title={`Move to the ${other.one} points`} aria-label={`Move to the ${other.one} points`}
                              onClick={() => handleTransferPoint(point)}><ArrowLeftRight size={14} /></button>
                            <button type="button" className={cx(iconButton, 'hover:text-error-600 dark:hover:text-error-400')} title="Delete" aria-label="Delete point"
                              onClick={() => handleDeletePoint(point, index + 1)}><Trash2 size={14} /></button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* ---------------- Entries ---------------- */}
        <section>
          <div className="flex items-end justify-between gap-4 mb-2">
            <div>
              <h3 className="text-sm font-bold text-gray-900 dark:text-white">
                {label.title} <span className="font-normal text-gray-400">({entries.length})</span>
              </h3>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                What may appear on those points. An entry with a tier only goes on points of that tier; pinned to a point, it goes
                there and nowhere else. {kind === 'gun' ? 'A gun spawns once per opening unless Max says otherwise.' : 'An item may repeat without limit unless Max says otherwise.'}
              </p>
            </div>
            <Button size="xs" variant="secondary-gray" icon={Plus} onClick={handleAddEntry}>Add {label.one}</Button>
          </div>

          {entries.length === 0 ? (
            <div className="rounded-lg border border-dashed border-gray-300 dark:border-gray-700 p-6 text-center text-sm text-gray-400">
              No {label.many} configured.
            </div>
          ) : (
            <div className="rounded-lg border border-gray-200 dark:border-gray-800 overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-gray-50 dark:bg-gray-900/60">
                  <tr>
                    <th className={cx(th, 'w-12')}>#</th>
                    <th className={th}>Class</th>
                    <th className={cx(th, 'w-28')}>Tier</th>
                    <th className={cx(th, 'w-36')}>Pinned to</th>
                    <th className={cx(th, 'w-20')}>Weight</th>
                    <th className={cx(th, 'w-20')}>Max</th>
                    <th className={cx(th, 'w-28')}>Attachments</th>
                    <th className={cx(th, 'w-28')} />
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry, index) => {
                    const tier = parseTier(entry.tier);
                    const open = openEntryId === entry.id;
                    const ignored = validation.deadEntryIds.has(entry.id);
                    const displayName = displayNameFor(entry.type);
                    const attachmentCount = countNodes(entry.attachments);
                    return (
                      <React.Fragment key={entry.id}>
                        <tr
                          data-carrier-row={entry.id}
                          onClick={() => toggleEntry(entry)}
                          className={cx(
                            'border-t border-gray-100 dark:border-gray-800 cursor-pointer',
                            open ? 'bg-primary-50 dark:bg-primary-900/20' : 'hover:bg-gray-50 dark:hover:bg-gray-800/40',
                          )}
                        >
                          <td className="px-2 py-1 whitespace-nowrap tabular-nums text-gray-500">
                            <IssueDot issues={entryIssues.get(entry.id)} /> <span className="ml-1">{index + 1}</span>
                          </td>
                          <td className="px-2 py-1 max-w-0">
                            <span className={cx('block truncate font-mono text-sm', ignored ? 'text-gray-400 line-through' : 'text-gray-900 dark:text-gray-100')}>
                              {entry.type || <span className="font-sans italic text-gray-400">no class yet</span>}
                            </span>
                            {displayName && displayName !== entry.type && (
                              <span className="block truncate text-[11px] text-gray-400">{displayName}</span>
                            )}
                          </td>
                          <td className="px-2 py-1" onClick={(e) => e.stopPropagation()}>
                            <select
                              aria-label={`Tier of ${label.one} entry ${index + 1}`}
                              className={selectClass}
                              value={tier === 'none' ? '' : entry.tier.trim().toLowerCase()}
                              onChange={(e) => setEntry({ ...entry, tier: e.target.value })}
                            >
                              <option value="">Any tier</option>
                              {tier === 'invalid' && <option value={entry.tier.trim().toLowerCase()}>{entry.tier} (unknown)</option>}
                              {CARRIER_TIERS.map((t) => <option key={t} value={t}>{TIER_LABEL[t]}</option>)}
                            </select>
                          </td>
                          <td className="px-2 py-1" onClick={(e) => e.stopPropagation()}>
                            <select
                              aria-label={`Pin of ${label.one} entry ${index + 1}`}
                              className={selectClass}
                              value={entry.pinPointId ?? (entry.danglingSpawnIndex ? '__dangling__' : '')}
                              onChange={(e) => setEntry({ ...entry, pinPointId: e.target.value || null, danglingSpawnIndex: 0 })}
                            >
                              <option value="">Not pinned</option>
                              {entry.danglingSpawnIndex !== 0 && <option value="__dangling__">#{entry.danglingSpawnIndex} (no such point)</option>}
                              {points.map((p, i) => (
                                <option key={p.id} value={p.id}>#{i + 1} · {parseTier(p.tier) === 'none' ? 'no tier' : p.tier}</option>
                              ))}
                            </select>
                          </td>
                          <td className="px-1 py-1" onClick={(e) => e.stopPropagation()}>
                            <NumCell aria-label={`Weight of ${label.one} entry ${index + 1}`} value={entry.weight} blankWhenZero placeholder="1"
                              title="Relative chance among the entries competing for a point. Empty = 1."
                              onCommit={(v) => setEntry({ ...entry, weight: v })} />
                          </td>
                          <td className="px-1 py-1" onClick={(e) => e.stopPropagation()}>
                            <NumCell aria-label={`Max count of ${label.one} entry ${index + 1}`} value={entry.maxCount} blankWhenZero integer
                              placeholder={defaultMax > 0 ? String(defaultMax) : '∞'}
                              title={`Most copies per door opening. Empty = ${defaultMax > 0 ? defaultMax : 'no limit'}.`}
                              onCommit={(v) => setEntry({ ...entry, maxCount: v })} />
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap text-gray-500">
                            <span className="inline-flex items-center gap-1">
                              {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                              {attachmentCount > 0 ? <Badge size="sm" color="blue">{attachmentCount}</Badge> : <span className="text-gray-400">none</span>}
                            </span>
                          </td>
                          <td className="px-1 py-1" onClick={(e) => e.stopPropagation()}>
                            <div className="flex items-center justify-end">
                              <button type="button" className={iconButton} title="Duplicate" aria-label="Duplicate entry"
                                onClick={() => handleDuplicateEntry(entry)}><Copy size={14} /></button>
                              <button type="button" className={iconButton} title={`Move to the ${other.many}`} aria-label={`Move to the ${other.many}`}
                                onClick={() => handleTransferEntry(entry)}><ArrowLeftRight size={14} /></button>
                              <button type="button" className={cx(iconButton, 'hover:text-error-600 dark:hover:text-error-400')} title="Delete" aria-label="Delete entry"
                                onClick={() => handleDeleteEntry(entry)}><Trash2 size={14} /></button>
                            </div>
                          </td>
                        </tr>

                        {open && (
                          <tr className="bg-primary-50/40 dark:bg-primary-900/10">
                            <td />
                            <td colSpan={7} className="px-2 pb-4 pt-2">
                              <div className="space-y-4 max-w-2xl">
                                {(entryIssues.get(entry.id) ?? []).length > 0 && (
                                  <div className="space-y-1 text-xs">
                                    {entryIssues.get(entry.id)!.map((issue, i) => (
                                      <p key={i} className={issue.severity === 'error' ? 'text-error-600 dark:text-error-400' : 'text-amber-700 dark:text-amber-300'}>
                                        {issue.message}
                                      </p>
                                    ))}
                                  </div>
                                )}

                                <div className="space-y-1.5">
                                  <label className="text-xs font-bold uppercase tracking-wider text-gray-400">Class</label>
                                  {/* allowsCustomValue: a class from a mod the catalog has not seen must still be typeable,
                                      and without it react-aria clears a typed name on blur. */}
                                  <ComboBox
                                    items={classOptions}
                                    allowsCustomValue
                                    autoFocus={freshEntryId === entry.id}
                                    inputValue={entry.type}
                                    onInputChange={(value) => {
                                      // On selection react-aria pushes the item's whole textValue ("Class Display name")
                                      // into the input; map it back to the bare class.
                                      const match = classOptions.find((o) => `${o.name} ${o.displayName}`.trim() === value.trim());
                                      setEntry({ ...entry, type: match ? match.name : value });
                                    }}
                                    onSelectionChange={(key) => key && setEntry({ ...entry, type: key as string })}
                                    placeholder="Search classname..."
                                    aria-label={`Class of ${label.one} entry ${index + 1}`}
                                  >
                                    {(item) => (
                                      <ComboBoxItem id={item.id} textValue={`${item.name} ${item.displayName}`}>
                                        <span className="flex flex-col">
                                          <span>{item.name}</span>
                                          {item.displayName && <span className="text-xs text-gray-400">{item.displayName}</span>}
                                        </span>
                                      </ComboBoxItem>
                                    )}
                                  </ComboBox>
                                </div>

                                <div className="space-y-2">
                                  <div className="flex items-center justify-between">
                                    <span className="text-xs font-bold uppercase tracking-wider text-gray-400">Attachments</span>
                                    <Button size="xs" variant="secondary-gray" icon={Plus} onClick={() => addAttachment(entry)}>Add attachment</Button>
                                  </div>
                                  {entry.attachments.length === 0 ? (
                                    <p className="text-xs text-gray-400">
                                      Spawns bare. {kind === 'gun' ? 'Add its magazine, optic and other parts here.' : 'Add anything that should arrive attached to it.'}
                                    </p>
                                  ) : (
                                    <HierarchicalTree
                                      items={entry.attachments}
                                      childLists={ATTACHMENT_LISTS}
                                      itemsOnly
                                      onUpdate={(nodes) => commitAttachments(entry, nodes)}
                                      onSelect={(node) => setAttachmentId(node.id)}
                                      onNodeCreated={(node) => setFocusNodeId(node.id)}
                                      onAddTemplate={() => {}}
                                      selectedNodeId={attachmentId}
                                    />
                                  )}
                                  <p className="text-[11px] text-gray-400 leading-relaxed">
                                    Attached in the order listed, so put a part before anything that needs it. A magazine goes on full with an
                                    empty chamber; loose ammunition listed on a gun loads its internal magazine instead. Whether a part fits is
                                    the game’s decision, and a refusal is reported in the server log.
                                  </p>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <p className="text-[11px] text-gray-400">
          Tiers: <Badge size="sm" color={TIER_BADGE.guaranteed}>guaranteed</Badge> points are always filled,{' '}
          <Badge size="sm" color={TIER_BADGE.rare}>rare</Badge> and <Badge size="sm" color={TIER_BADGE.common}>common</Badge> points
          only when a roll passes that tier’s fill chance (General tab). A point never holds more than one thing.
        </p>
      </div>

      {/* ---------------- Right column: the room, or the attachment being edited ---------------- */}
      <aside className="w-[400px] shrink-0 border-l border-gray-200 dark:border-gray-800 flex flex-col min-h-0">
        {openEntry && attachmentNode ? (
          <HierarchicalProperties
            node={attachmentNode}
            onUpdate={(updated) => commitAttachments(openEntry, updateNodeInList(openEntry.attachments, updated))}
            onClose={() => setAttachmentId(null)}
            typeOptions={typeOptions}
            availableTemplates={[]}
            compatibleClasses={compatibleClasses}
            autoFocusNodeId={focusNodeId}
            onAutoFocusConsumed={() => setFocusNodeId(null)}
            config={{ title: 'Attachment', showQuantity: false, showDamage: false, itemsOnly: true }}
          />
        ) : (
          <CarrierRoomPlot
            className="flex-1 min-h-0 m-4"
            model={model}
            validation={validation}
            activeKind={kind}
            selection={selection}
            onSelectPoint={onSelectPoint}
          />
        )}
      </aside>
    </div>
  );
};
