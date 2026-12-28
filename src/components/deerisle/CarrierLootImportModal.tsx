import React, { useEffect, useMemo, useState } from 'react';
import { Modal } from '@/components/base/modal/modal';
import { Button } from '@/components/base/button/button';
import { Badge } from '@/components/base/badges/badges';
import { AlertTriangle, Download01, RefreshCcw01 } from '@untitledui/icons';
import { apiFetch } from '@/utils/api';
import { useCatalog, type TypeDetail } from '@/contexts/CatalogContext';
import {
  securityDoorPoints, securityDoorRows, securityDoorToCarrierLoot,
  type CarrierLootModel, type CarrierTier, type SecurityDoorSource,
} from '@/utils/carrierLoot';
import { TIER_BADGE } from './carrierLootUi';

interface CarrierLootImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedProfileId: string;
  /** The config being edited; the import keeps its switch, verbose flag and unknown keys. */
  current: CarrierLootModel;
  onImport: (model: CarrierLootModel) => void;
}

const SOURCE_LABEL: Record<SecurityDoorSource, { label: string; tier: CarrierTier }> = {
  guaranteed: { label: 'Guaranteed', tier: 'guaranteed' },
  semi: { label: 'Semi-guaranteed', tier: 'rare' },
  random: { label: 'Random', tier: 'common' },
};

/**
 * A weapon, as far as the catalog can tell: it takes magazines, or it exposes a slot only
 * a gun has. Slots like `weaponFlashlight` are left out on purpose - handguards expose
 * those too. It only pre-ticks a box the user confirms, so a miss costs one click.
 */
function looksLikeGun(detail: TypeDetail | null): boolean {
  if (!detail) return false;
  if ((detail.magazines?.length ?? 0) > 0) return true;
  return (detail.exposesSlots ?? []).some((slot) => /^weapon(optics|muzzle|bayonet|buttstock|handguard|wrap)/i.test(slot));
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'missing' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; data: unknown };

/**
 * Seeds the editor from DeerIsle's own `SecurityDoorConfig.json`. Nothing is written by
 * this: it replaces the unsaved editor state and the user still has to Save.
 */
export const CarrierLootImportModal: React.FC<CarrierLootImportModalProps> = ({
  isOpen, onClose, selectedProfileId, current, onImport,
}) => {
  const { getTypeDetail, displayNameFor, connected } = useCatalog();
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [gunTypes, setGunTypes] = useState<Set<string>>(new Set());
  // null while the catalog is still being asked; then whether it knew any of the classes.
  const [catalogKnew, setCatalogKnew] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch('/api/addons/deerisle/file/SecurityDoorConfig', { profileId: selectedProfileId });
        if (cancelled) return;
        if (res.status === 404) { setState({ kind: 'missing' }); return; }
        if (!res.ok) throw new Error(`The server answered ${res.status}`);
        const data = await res.json();
        if (cancelled) return;
        setState({ kind: 'ready', data });

        // Pre-tick what the catalog recognises as a gun. Each class is asked once.
        const types = [...new Set(securityDoorRows(data).map((r) => r.type))];
        const details = await Promise.all(types.map((t) => getTypeDetail(t).catch(() => null)));
        if (cancelled) return;
        const guns = new Set(types.filter((_, i) => looksLikeGun(details[i])));
        setGunTypes(guns);
        setCatalogKnew(details.some((d) => d !== null));
      } catch (e) {
        if (!cancelled) setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => { cancelled = true; };
    // Loaded once per mount; the modal is remounted each time it is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const data = state.kind === 'ready' ? state.data : null;
  const rows = useMemo(() => (data ? securityDoorRows(data) : []), [data]);
  const pointCount = useMemo(() => (data ? securityDoorPoints(data).length : 0), [data]);
  const preview = useMemo(
    () => (data ? securityDoorToCarrierLoot(data, (type) => gunTypes.has(type), current) : null),
    [data, gunTypes, current],
  );

  const toggle = (type: string) =>
    setGunTypes((prev) => {
      const next = new Set(prev);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });

  const replacing = current.gunPoints.length + current.itemPoints.length + current.guns.length + current.items.length > 0;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Import from DeerIsle"
      icon={Download01}
      maxWidth="max-w-3xl"
      className="max-h-[calc(100vh-2rem)]"
      description="Start from the room's current loot: DeerIsle's own SecurityDoorConfig.json, converted to this mod's points and entries."
      footer={
        <div className="flex items-center justify-end gap-3">
          <Button variant="secondary-gray" onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!preview || rows.length === 0}
            onClick={() => { if (preview) { onImport(preview); onClose(); } }}
          >
            {replacing ? 'Replace points and entries' : 'Import'}
          </Button>
        </div>
      }
    >
      {state.kind === 'loading' && (
        <div className="flex items-center justify-center py-12">
          <RefreshCcw01 className="animate-spin text-primary-600" size={28} />
        </div>
      )}

      {state.kind === 'missing' && (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          <code>profiles/Deerisle/SecurityDoorConfig.json</code> was not found on this server, so there is nothing to import.
        </p>
      )}

      {state.kind === 'error' && (
        <p className="text-sm text-error-600">Could not read SecurityDoorConfig.json: {state.message}</p>
      )}

      {state.kind === 'ready' && preview && (
        <div className="space-y-4">
          {rows.length === 0 ? (
            <p className="text-sm text-gray-500 dark:text-gray-400">SecurityDoorConfig.json lists no loot.</p>
          ) : (
            <>
              <div className="text-xs text-gray-500 dark:text-gray-400 space-y-1.5 leading-relaxed">
                <p>
                  DeerIsle has one list of {pointCount} spawn points and three loot lists; this mod keeps guns and items
                  apart and gives every point a tier. Tick what is a <span className="font-semibold">gun</span>. Everything else
                  becomes an item.
                </p>
                <ul className="list-disc pl-4 space-y-0.5">
                  <li>Guaranteed loot keeps its number of copies; a repeat in the two random lists becomes a higher weight.</li>
                  <li>The first points become gun points (one per gun), the rest item points, tiered to match the loot.</li>
                  <li>The fill chances are worked out from DeerIsle's <code>semi_guaranteed_count</code> and <code>random_loot_count</code>.</li>
                  <li>Nothing gets attachments: add each gun's magazine and optic afterwards, and remove the loose copies you no longer want.</li>
                </ul>
              </div>

              {catalogKnew !== null && gunTypes.size === 0 && (
                <div className="flex items-start gap-2.5 rounded-lg border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-500/10 p-3">
                  <AlertTriangle size={16} className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <p className="text-xs text-amber-800 dark:text-amber-200">
                    No gun is ticked, so everything would be imported as an item.{' '}
                    {catalogKnew
                      ? 'The item catalog did not recognise a gun among these classes (modded weapons are often missing from it)'
                      : connected ? 'The item catalog does not know these classes' : 'The item catalog is not connected'}
                    ; tick the guns by hand.
                  </p>
                </div>
              )}

              <div className="rounded-lg border border-gray-200 dark:border-gray-800 max-h-80 overflow-auto">
                <div className="flex items-center gap-3 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-gray-400 border-b border-gray-100 dark:border-gray-800 sticky top-0 bg-white dark:bg-gray-900">
                  <span className="w-10">Gun</span>
                  <span className="flex-1">Class</span>
                  <span className="w-32">DeerIsle list</span>
                  <span className="w-12 text-right">Copies</span>
                </div>
                {rows.map((row) => {
                  const name = displayNameFor(row.type);
                  const id = `carrier-import-${row.source}-${row.type}`;
                  return (
                    <label key={id} htmlFor={id} className="flex items-center gap-3 px-3 py-1.5 text-sm border-b border-gray-50 dark:border-gray-800/50 last:border-0 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800/40">
                      <span className="w-10">
                        <input
                          id={id}
                          type="checkbox"
                          className="size-4 rounded border-gray-300 text-primary-600 focus:ring-primary-500"
                          checked={gunTypes.has(row.type)}
                          onChange={() => toggle(row.type)}
                        />
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className="block truncate font-mono text-gray-800 dark:text-gray-200">{row.type}</span>
                        {name && name !== row.type && <span className="block truncate text-xs text-gray-400">{name}</span>}
                      </span>
                      <span className="w-32">
                        <Badge size="sm" color={TIER_BADGE[SOURCE_LABEL[row.source].tier]}>{SOURCE_LABEL[row.source].label}</Badge>
                      </span>
                      <span className="w-12 text-right tabular-nums text-gray-500 dark:text-gray-400">{row.copies}</span>
                    </label>
                  );
                })}
              </div>

              <div className="rounded-lg bg-gray-50 dark:bg-gray-800/50 px-3 py-2 text-xs text-gray-600 dark:text-gray-300">
                Result: <span className="font-semibold">{preview.guns.length} gun entries</span> on {preview.gunPoints.length} points and{' '}
                <span className="font-semibold">{preview.items.length} item entries</span> on {preview.itemPoints.length} points. Rare points fill{' '}
                {Math.round(preview.rareFillChance * 100)}% of the time, common points {Math.round(preview.commonFillChance * 100)}%.
                {replacing && <span className="block mt-1 text-amber-700 dark:text-amber-300">This replaces the points and entries in the editor now. The file is only changed when you Save.</span>}
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
};
