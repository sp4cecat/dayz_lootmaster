import React, { useMemo, useRef, useState } from 'react';
import { Button } from '@/components/base/button/button';
import { ComboBox, ComboBoxItem } from '@/components/base/combobox/combobox';
import { Plus, Trash01, AlertTriangle } from '@untitledui/icons';
import { useCatalog } from '@/contexts/CatalogContext';

interface ItemChipGridProps {
  label: string;
  /** Current classnames, rendered as removable chips. */
  values: string[];
  onChange: (next: string[]) => void;
  /** Full types.xml classname list — the suggestion source (and the fallback when deployable
   *  scoping is requested but the mod isn't reporting the flag). */
  typeOptions: string[];
  /** When true, scope suggestions to catalog-flagged deployable items. Falls back to the full
   *  list (with a note) when the companion mod predates the isDeployable flag. */
  deployableOnly?: boolean;
  placeholder?: string;
  /** Shown when the list is empty. */
  emptyText?: string;
  /** Optional helper line under the label. */
  hint?: string;
  /** Cap on the number of chips. Once reached the picker is disabled until one is removed. */
  max?: number;
  /** Add a suggestion the moment it is picked, instead of parking it in the input for the + button. */
  addOnSelect?: boolean;
  /** Disable the picker and the chip remove buttons. */
  disabled?: boolean;
}

const MAX_SUGGESTIONS = 50;

/**
 * A searchable, catalog-backed chip grid for editing a list of item classnames. Generalizes the
 * airdrop editor's InfectedList: a ComboBox (searchable by classname or display name, with
 * allowsCustomValue so any class can still be typed) plus removable chips.
 *
 * With `deployableOnly`, suggestions are scoped to items the companion mod flagged as deployable
 * (base-building kits, tents, traps, deployable containers). If the mod hasn't reported the flag
 * for any item, it degrades to the full type list and shows an inline note, so the picker is never
 * empty and free entry always works.
 *
 * `max` caps the list (the Live map's item finder searches for at most two classes).
 */
export const ItemChipGrid: React.FC<ItemChipGridProps> = ({
  label, values, onChange, typeOptions, deployableOnly = false, placeholder, emptyText, hint,
  max, addOnSelect = false, disabled = false,
}) => {
  const { displayNameFor, deployableNames } = useCatalog();
  const [draft, setDraft] = useState('');
  /** The class just added by `addOnSelect`, so its echo into the input can be dropped. */
  const justAdded = useRef<string | null>(null);

  const full = max != null && values.length >= max;
  const locked = disabled || full;

  const deployableAvailable = deployableOnly && deployableNames.size > 0;

  // Suggestion source: the catalog's deployable set when scoping (and available), otherwise the
  // full types.xml list.
  const sourceNames = useMemo(() => {
    if (deployableAvailable) return Array.from(deployableNames).sort();
    return typeOptions;
  }, [deployableAvailable, deployableNames, typeOptions]);

  const suggestions = useMemo(() => {
    const d = draft.trim().toLowerCase();
    if (!d) return [] as { id: string; displayName: string }[];
    const out: { id: string; displayName: string }[] = [];
    for (const n of sourceNames) {
      if (values.includes(n)) continue;
      const dn = displayNameFor(n) || '';
      if (n.toLowerCase().includes(d) || dn.toLowerCase().includes(d)) {
        out.push({ id: n, displayName: dn });
        if (out.length >= MAX_SUGGESTIONS) break;
      }
    }
    return out;
  }, [draft, sourceNames, values, displayNameFor]);

  /**
   * Map a combined "<Class> <DisplayName>" back to the bare class.
   *
   * Suggestions carry that combined textValue so display names are searchable, and on
   * selection react-aria pushes the whole of it into the input (the same trap
   * HierarchicalProperties documents, and what `sanitizeClassName` repairs after the
   * fact). DayZ classnames never contain a space, so an exact match on
   * "<firstToken> <its display name>" is a confirmed echo; anything else is free typing
   * and is left alone.
   */
  const bareClass = (value: string): string => {
    const text = value.trim();
    const sp = text.indexOf(' ');
    if (sp < 0) return value;
    const candidate = text.slice(0, sp);
    const dn = displayNameFor(candidate);
    return dn && `${candidate} ${dn}` === text ? candidate : value;
  };

  const addItem = (item: string) => {
    const trimmed = bareClass(item).trim();
    if (trimmed && !values.includes(trimmed) && !full) onChange([...values, trimmed]);
    setDraft('');
  };

  const onInputChange = (value: string) => {
    const next = bareClass(value);
    // react-aria echoes the picked item into the input one render after onSelectionChange.
    // With addOnSelect it is already a chip, so the echo would just sit there as a
    // duplicate waiting to be re-added.
    const echo = justAdded.current !== null && next.trim() === justAdded.current;
    justAdded.current = null;
    setDraft(echo ? '' : next);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
          {label}
          {values.length > 0 && <span className="ml-1.5 font-normal text-gray-400">({values.length})</span>}
        </span>
      </div>
      {hint && <p className="text-xs text-gray-500 dark:text-gray-400">{hint}</p>}

      {deployableOnly && !deployableAvailable && (
        <p className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-400">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          Deployable-item list unavailable (the server-API mod isn't reporting it) — showing all items.
          Any classname can still be added.
        </p>
      )}

      <div className="flex gap-2">
        <div className="flex-1">
          <ComboBox
            aria-label={label}
            placeholder={placeholder || 'Search items by name or class…'}
            items={suggestions}
            inputValue={draft}
            onInputChange={onInputChange}
            allowsCustomValue
            menuTrigger="focus"
            isDisabled={locked}
            onSelectionChange={(key) => {
              if (!key) return;
              if (addOnSelect) {
                justAdded.current = String(key);
                addItem(String(key));
              } else {
                setDraft(String(key));
              }
            }}
          >
            {(item: { id: string; displayName: string }) => (
              <ComboBoxItem id={item.id} textValue={`${item.id} ${item.displayName}`}>
                <span className="font-mono text-xs">{item.id}</span>
                {item.displayName && <span className="ml-2 text-gray-400">{item.displayName}</span>}
              </ComboBoxItem>
            )}
          </ComboBox>
        </div>
        <Button
          variant="secondary-gray"
          icon={Plus}
          onClick={() => addItem(draft)}
          disabled={locked}
          aria-label="Add item"
          className="h-10 shrink-0"
        />
      </div>
      {full && !disabled && (
        <p className="text-xs text-gray-500 dark:text-gray-400">
          Limit of {max} reached — remove one to add another.
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {values.map((v, i) => (
          <span
            key={i}
            title={displayNameFor(v) || undefined}
            className="inline-flex items-center gap-1.5 rounded-md bg-gray-100 dark:bg-gray-800 px-2 py-1 text-xs font-mono text-gray-700 dark:text-gray-300"
          >
            {v}
            <button
              type="button"
              onClick={() => onChange(values.filter((_, j) => j !== i))}
              disabled={disabled}
              className="text-gray-400 hover:text-error-600 disabled:cursor-not-allowed disabled:opacity-50"
              aria-label={`Remove ${v}`}
            >
              <Trash01 size={12} />
            </button>
          </span>
        ))}
        {values.length === 0 && (
          <span className="text-xs text-gray-400 italic">{emptyText || 'None configured.'}</span>
        )}
      </div>
    </div>
  );
};
