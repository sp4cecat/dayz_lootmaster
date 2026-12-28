import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle, Download01, PlayCircle, RefreshCcw01, Settings01, Package, Target04 } from '@untitledui/icons';
import { useTabParam } from '@/hooks/useHashRoute';
import { Button } from '@/components/base/button/button';
import { Badge } from '@/components/base/badges/badges';
import { Toggle } from '@/components/base/toggle/toggle';
import { SectionSaveButton } from '@/components/base/SectionSaveButton';
import { useCatalog } from '@/contexts/CatalogContext';
import { apiFetch } from '@/utils/api';
import { cx } from '@/utils/cx';
import {
  CARRIER_KINDS, CARRIER_TIERS, defaultCarrierLoot, entriesOf, parseCarrierLoot, parseTier, pointsOf,
  serializeCarrierLoot, validateCarrierLoot,
  type CarrierIssue, type CarrierListKind, type CarrierLootModel,
} from '@/utils/carrierLoot';
import { CarrierLootListTab } from './CarrierLootListTab';
import { CarrierLootSimulator } from './CarrierLootSimulator';
import { CarrierLootImportModal } from './CarrierLootImportModal';
import { NumCell } from './NumCell';
import { KIND_LABEL, TIER_BADGE, TIER_LABEL, type CarrierSelection } from './carrierLootUi';

interface CarrierLootEditorProps {
  selectedProfileId: string;
  typeOptions: string[];
}

type TabId = 'general' | 'guns' | 'items';
const TAB_KIND: Record<Exclude<TabId, 'general'>, CarrierListKind> = { guns: 'gun', items: 'item' };
const KIND_TAB: Record<CarrierListKind, TabId> = { gun: 'guns', item: 'items' };

const ENDPOINT = '/api/deerisle/carrier-loot';
const FILE_PATH = 'profiles/spacecat/carrier_loot/carrier_loot.json';

/**
 * `ok`: loaded from disk. `missing`: no file yet, the editor holds the mod's inert default
 * and the first save creates it. `corrupt`: a file is there but does not parse - nothing is
 * editable until the user chooses to replace it, so a typo is never silently overwritten.
 */
type FileState =
  | { kind: 'loading' }
  | { kind: 'ok' }
  | { kind: 'missing' }
  | { kind: 'corrupt'; message: string }
  | { kind: 'error'; message: string };

const snapshotOf = (model: CarrierLootModel): string => JSON.stringify(serializeCarrierLoot(model));

/**
 * Add-Ons > Deer Isle > Carrier Loot: the editor for the `spacecat_deerisle_carrier_loot`
 * mod's config, which decides what the arctic carrier's security room is filled with when
 * its door is opened.
 */
export const CarrierLootEditor: React.FC<CarrierLootEditorProps> = ({ selectedProfileId, typeOptions }) => {
  const [tab, setTab] = useTabParam<TabId>('general', ['general', 'guns', 'items']);
  const [model, setModel] = useState<CarrierLootModel | null>(null);
  /** The serialised form last read from or written to disk; null = nothing on disk yet. */
  const [saved, setSaved] = useState<string | null>(null);
  const [file, setFile] = useState<FileState>({ kind: 'loading' });
  const [selection, setSelection] = useState<CarrierSelection | null>(null);
  const [simulating, setSimulating] = useState(false);
  const [importing, setImporting] = useState(false);

  const load = useCallback(async () => {
    if (!selectedProfileId) return;
    setFile({ kind: 'loading' });
    setSelection(null);
    try {
      const res = await apiFetch(ENDPOINT, { profileId: selectedProfileId });
      if (res.status === 404) {
        setModel(defaultCarrierLoot());
        setSaved(null);
        setFile({ kind: 'missing' });
        return;
      }
      const body = await res.json().catch(() => null);
      if (res.status === 422) {
        setModel(null);
        setSaved(null);
        setFile({ kind: 'corrupt', message: body?.error || 'The file does not parse.' });
        return;
      }
      if (!res.ok) throw new Error(body?.error || `The server answered ${res.status}`);
      const parsed = parseCarrierLoot(body);
      setModel(parsed);
      setSaved(snapshotOf(parsed));
      setFile({ kind: 'ok' });
    } catch (e) {
      setModel(null);
      setFile({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  }, [selectedProfileId]);

  useEffect(() => { load(); }, [load]);

  // The item catalog knows every class the companion mod has seen. Class names are not
  // case-sensitive in DayZ, so neither is this lookup. No catalog, no opinion.
  const { catalogByName } = useCatalog();
  // Only judged once the catalog is loaded: types.xml alone is too thin a list, since it has
  // no entry for things that never spawn through the economy. With the catalog, a class counts
  // as known when either source lists it, because the catalog often lacks modded classes.
  const knownClasses = useMemo(() => {
    if (catalogByName.size === 0) return null;
    const known = new Set<string>();
    for (const name of catalogByName.keys()) known.add(name.toLowerCase());
    for (const name of typeOptions) known.add(name.toLowerCase());
    return known;
  }, [catalogByName, typeOptions]);
  const classKnown = useCallback(
    (name: string) => (knownClasses ? knownClasses.has(name.toLowerCase()) : undefined),
    [knownClasses],
  );

  const validation = useMemo(() => (model ? validateCarrierLoot(model, { classKnown }) : null), [model, classKnown]);
  const dirty = !!model && snapshotOf(model) !== saved;

  const save = async (): Promise<{ ok: boolean; error?: string }> => {
    if (!model) return { ok: false, error: 'Nothing to save' };
    try {
      const body = JSON.stringify(serializeCarrierLoot(model));
      const res = await apiFetch(ENDPOINT, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, profileId: selectedProfileId, body,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        return { ok: false, error: err?.error || `Save failed (${res.status})` };
      }
      setSaved(body);
      setFile({ kind: 'ok' });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  };

  const reload = () => {
    if (dirty && saved !== null && !window.confirm('Discard the unsaved changes and reload the file from disk?')) return;
    load();
  };

  const selectPoint = (kind: CarrierListKind, pointId: string) => {
    setSelection({ kind, pointId });
    if (tab !== KIND_TAB[kind]) setTab(KIND_TAB[kind]);
  };

  const goToIssue = (issue: CarrierIssue) => {
    if (issue.scope === 'general') return;
    setSelection({ kind: issue.scope, pointId: issue.pointId, entryId: issue.entryId });
    setTab(KIND_TAB[issue.scope]);
  };

  const issueCount = (scope: CarrierIssue['scope']) => validation?.issues.filter((i) => i.scope === scope).length ?? 0;
  const tabs: [TabId, string, React.ElementType, number][] = [
    ['general', 'General', Settings01, issueCount('general')],
    ['guns', 'Guns', Target04, issueCount('gun')],
    ['items', 'Items', Package, issueCount('item')],
  ];

  const status = validation && (
    validation.state === 'active'
      ? { color: 'success' as const, label: 'Active', text: "Replaces DeerIsle's own carrier loot at the next server start." }
      : validation.state === 'disabled'
        ? { color: 'gray' as const, label: 'Switched off', text: "DeerIsle's own carrier loot stays in use until this is enabled." }
        : { color: 'error' as const, label: 'Falls back to DeerIsle', text: "Enabled, but nothing in it is usable, so DeerIsle's own carrier loot is used." }
  );

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden bg-white dark:bg-gray-950">
      <header className="px-6 pt-5 border-b border-gray-200 dark:border-gray-800 shrink-0">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-3">
              <h1 className="text-lg font-bold text-gray-900 dark:text-white">Carrier Loot</h1>
              {status && <Badge size="sm" color={status.color}>{status.label}</Badge>}
              {dirty && saved !== null && <Badge size="sm" color="warning">Unsaved changes</Badge>}
            </div>
            <p className="text-xs text-gray-500">
              <code>{FILE_PATH}</code> · read at server start, so a change needs a restart
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <Button size="sm" variant="secondary-gray" icon={Download01} onClick={() => setImporting(true)} disabled={!model}>Import from DeerIsle</Button>
            <Button size="sm" variant="secondary-gray" icon={PlayCircle} onClick={() => setSimulating(true)} disabled={!model}>Simulate</Button>
            <Button size="sm" variant="secondary-gray" icon={RefreshCcw01} onClick={reload} disabled={file.kind === 'loading'}>Reload</Button>
            <SectionSaveButton dirty={dirty} onSave={save} label={file.kind === 'missing' ? 'Create file' : 'Save'} size="sm" />
          </div>
        </div>
        <nav className="flex gap-1 mt-4">
          {tabs.map(([id, label, Icon, count]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={cx(
                'flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 -mb-px transition-colors',
                tab === id
                  ? 'border-primary-600 text-primary-700 dark:text-primary-400'
                  : 'border-transparent text-gray-500 hover:text-gray-700 dark:hover:text-gray-300',
              )}
            >
              <Icon size={16} /> {label}
              {count > 0 && (
                <span data-testid={`carrier-tab-issues-${id}`} className="h-5 min-w-[1.25rem] px-1.5 inline-flex items-center justify-center rounded-full bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300 text-[10px] font-semibold tabular-nums">
                  {count}
                </span>
              )}
            </button>
          ))}
        </nav>
      </header>

      {file.kind === 'loading' && !model ? (
        <div className="flex-1 flex items-center justify-center">
          <RefreshCcw01 className="animate-spin text-primary-600" size={32} />
        </div>
      ) : file.kind === 'error' ? (
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md text-center space-y-3">
            <AlertCircle className="mx-auto text-error-500" size={32} />
            <p className="text-sm text-gray-700 dark:text-gray-300">Could not load the carrier loot config.</p>
            <p className="text-xs text-gray-500">{file.message}</p>
            <Button size="sm" variant="secondary-gray" icon={RefreshCcw01} onClick={load}>Try again</Button>
          </div>
        </div>
      ) : file.kind === 'corrupt' ? (
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-lg space-y-3 rounded-xl border border-error-200 dark:border-error-500/40 bg-error-50 dark:bg-error-500/10 p-5">
            <div className="flex items-center gap-2 text-error-700 dark:text-error-300">
              <AlertTriangle size={20} />
              <p className="text-sm font-bold">carrier_loot.json is not valid JSON</p>
            </div>
            <p className="text-xs text-error-700 dark:text-error-300">{file.message}</p>
            <p className="text-xs text-gray-600 dark:text-gray-300">
              While it is like this the mod ignores it and DeerIsle’s own carrier loot is used. Fix the file by hand and reload, or
              start again from an empty config. Nothing on disk changes until you save, and saving keeps a backup of the broken file.
            </p>
            <div className="flex items-center gap-3">
              <Button size="sm" variant="secondary-gray" icon={RefreshCcw01} onClick={load}>Reload</Button>
              <Button size="sm" variant="secondary-gray" onClick={() => { setModel(defaultCarrierLoot()); setSaved(null); setFile({ kind: 'missing' }); }}>
                Start from an empty config
              </Button>
            </div>
          </div>
        </div>
      ) : model && validation ? (
        tab === 'general' ? (
          <div className="flex-1 overflow-auto p-6">
            <div className="max-w-3xl mx-auto space-y-4">
              {file.kind === 'missing' && (
                <div className="flex items-start gap-2.5 rounded-lg border border-primary-200 dark:border-primary-500/40 bg-primary-50 dark:bg-primary-500/10 p-3">
                  <AlertCircle size={18} className="text-primary-600 dark:text-primary-400 shrink-0 mt-0.5" />
                  <p className="text-xs text-primary-900 dark:text-primary-200">
                    There is no <code>{FILE_PATH}</code> on this server yet. The mod writes a switched-off one the first time it
                    boots; you can also build it here and press <span className="font-semibold">Create file</span>. Either way it only
                    does something once <code>spacecat_deerisle_carrier_loot.pbo</code> is in a <code>-serverMod</code> folder.
                  </p>
                </div>
              )}

              {status && (
                <div className="flex items-start gap-3 rounded-xl border border-gray-200 dark:border-gray-800 p-4">
                  {validation.state === 'active'
                    ? <CheckCircle size={20} className="text-success-600 shrink-0 mt-0.5" />
                    : <AlertCircle size={20} className={cx('shrink-0 mt-0.5', validation.state === 'fallback' ? 'text-error-500' : 'text-gray-400')} />}
                  <div>
                    <p className="text-sm font-semibold text-gray-900 dark:text-white">{status.label}</p>
                    <p className="text-xs text-gray-500 dark:text-gray-400">{status.text}</p>
                  </div>
                </div>
              )}

              <div className="p-4 space-y-4 rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/50">
                <Toggle
                  label="Enabled"
                  hint="Off: the mod stays out of the way and DeerIsle fills the room from its own SecurityDoorConfig.json."
                  isSelected={model.enabled}
                  onChange={(v) => setModel({ ...model, enabled: v })}
                />
                <Toggle
                  label="Verbose log"
                  hint="Also log every point that was skipped or filled, with its position. Useful while placing points."
                  isSelected={model.logVerbose}
                  onChange={(v) => setModel({ ...model, logVerbose: v })}
                />
                <div className="grid grid-cols-2 gap-4 pt-1">
                  {([
                    ['rareFillChance', 'Rare fill chance', 'rare'],
                    ['commonFillChance', 'Common fill chance', 'common'],
                  ] as const).map(([key, label, tier]) => (
                    <div key={key} className="space-y-1.5">
                      <label className="text-sm font-medium text-gray-700 dark:text-gray-300">{label}</label>
                      <NumCell
                        aria-label={label}
                        className="!text-sm !py-2 !px-3"
                        value={model[key]}
                        onCommit={(v) => setModel({ ...model, [key]: v })}
                      />
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        0 to 1. The chance that each {tier} point gets something when the door opens
                        {model[key] >= 0 && model[key] <= 1 ? ` (${Math.round(model[key] * 100)}%)` : ''}.
                      </p>
                    </div>
                  ))}
                </div>
                <p className="text-xs text-gray-500 dark:text-gray-400">Guaranteed points are always filled.</p>
              </div>

              {/* What is configured, tier by tier */}
              <div className="rounded-xl border border-gray-200 dark:border-gray-800 overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 dark:bg-gray-900/60 text-[11px] uppercase tracking-wide text-gray-400">
                    <tr>
                      <th className="px-4 py-2 text-left font-semibold">Tier</th>
                      {CARRIER_KINDS.map((kind) => (
                        <React.Fragment key={kind}>
                          <th className="px-4 py-2 text-right font-semibold">{KIND_LABEL[kind].one} points</th>
                          <th className="px-4 py-2 text-right font-semibold">{KIND_LABEL[kind].many}</th>
                        </React.Fragment>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="tabular-nums">
                    {CARRIER_TIERS.map((tier) => (
                      <tr key={tier} className="border-t border-gray-100 dark:border-gray-800">
                        <td className="px-4 py-2"><Badge size="sm" color={TIER_BADGE[tier]}>{TIER_LABEL[tier]}</Badge></td>
                        {CARRIER_KINDS.map((kind) => (
                          <React.Fragment key={kind}>
                            <td className="px-4 py-2 text-right text-gray-700 dark:text-gray-300">{pointsOf(model, kind).filter((p) => parseTier(p.tier) === tier).length}</td>
                            <td className="px-4 py-2 text-right text-gray-700 dark:text-gray-300">{entriesOf(model, kind).filter((e) => !e.pinPointId && parseTier(e.tier) === tier).length}</td>
                          </React.Fragment>
                        ))}
                      </tr>
                    ))}
                    <tr className="border-t border-gray-100 dark:border-gray-800 text-gray-500">
                      <td className="px-4 py-2 text-xs">Any tier</td>
                      {CARRIER_KINDS.map((kind) => (
                        <React.Fragment key={kind}>
                          <td className="px-4 py-2 text-right text-gray-300 dark:text-gray-600">·</td>
                          <td className="px-4 py-2 text-right">{entriesOf(model, kind).filter((e) => !e.pinPointId && parseTier(e.tier) === 'none').length}</td>
                        </React.Fragment>
                      ))}
                    </tr>
                    <tr className="border-t border-gray-100 dark:border-gray-800 text-gray-500">
                      <td className="px-4 py-2 text-xs">Pinned to a point</td>
                      {CARRIER_KINDS.map((kind) => (
                        <React.Fragment key={kind}>
                          <td className="px-4 py-2 text-right text-gray-300 dark:text-gray-600">·</td>
                          <td className="px-4 py-2 text-right">{entriesOf(model, kind).filter((e) => !!e.pinPointId).length}</td>
                        </React.Fragment>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Everything the mod would report at boot */}
              <div className="rounded-xl border border-gray-200 dark:border-gray-800">
                <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-800">
                  <p className="text-sm font-semibold text-gray-900 dark:text-white">Checks</p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    The same checks the mod runs at server start and writes to the script log under <code>[CarrierLoot]</code>.
                  </p>
                </div>
                {validation.issues.length === 0 ? (
                  <p className="flex items-center gap-2 px-4 py-3 text-sm text-success-700 dark:text-success-400">
                    <CheckCircle size={16} /> Nothing to report.
                  </p>
                ) : (
                  <ul className="divide-y divide-gray-100 dark:divide-gray-800">
                    {validation.issues.map((issue, i) => {
                      const jump = issue.scope !== 'general' && (issue.pointId || issue.entryId);
                      return (
                        <li key={i} className="flex items-start gap-2.5 px-4 py-2.5 text-xs">
                          {issue.severity === 'error'
                            ? <AlertCircle size={15} className="text-error-500 shrink-0 mt-0.5" />
                            : <AlertTriangle size={15} className="text-amber-500 shrink-0 mt-0.5" />}
                          <span className="flex-1 text-gray-700 dark:text-gray-300">{issue.message}</span>
                          {jump && (
                            <button type="button" onClick={() => goToIssue(issue)} className="shrink-0 font-semibold text-primary-700 hover:underline dark:text-primary-400">
                              Show
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          </div>
        ) : (
          <CarrierLootListTab
            key={tab}
            kind={TAB_KIND[tab]}
            model={model}
            onChange={setModel}
            validation={validation}
            selection={selection}
            onSelect={setSelection}
            onSelectPoint={selectPoint}
            typeOptions={typeOptions}
          />
        )
      ) : null}

      {simulating && model && validation && (
        <CarrierLootSimulator isOpen onClose={() => setSimulating(false)} model={model} validation={validation} />
      )}
      {importing && model && (
        <CarrierLootImportModal
          isOpen
          onClose={() => setImporting(false)}
          selectedProfileId={selectedProfileId}
          current={model}
          onImport={(next) => { setModel(next); setSelection(null); }}
        />
      )}
    </div>
  );
};
