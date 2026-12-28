import React, { useState } from 'react';
import { cx } from '@/utils/cx';

interface NumCellProps {
  value: number;
  onCommit: (value: number) => void;
  /** Show 0 as an empty box. For the optional numbers of the file, where 0 means "not set". */
  blankWhenZero?: boolean;
  integer?: boolean;
  placeholder?: string;
  className?: string;
  title?: string;
  'aria-label'?: string;
  onPaste?: (e: React.ClipboardEvent<HTMLInputElement>) => void;
}

/**
 * A compact number box that does not fight the keyboard.
 *
 * A controlled `<input type="number">` bound straight to a number cannot hold the
 * half-typed states a coordinate passes through ("-", "13219.", "0.0"): each keystroke is
 * coerced and written back, and the cursor jumps or the text is eaten. So the text being
 * typed lives here while the box has focus, every parseable state is committed as it
 * appears, and the box snaps back to the committed value on blur.
 */
export const NumCell: React.FC<NumCellProps> = ({
  value, onCommit, blankWhenZero = false, integer = false, placeholder, className, title, onPaste, ...rest
}) => {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? (blankWhenZero && value === 0 ? '' : String(value));

  return (
    <input
      type="text"
      inputMode={integer ? 'numeric' : 'decimal'}
      value={shown}
      placeholder={placeholder}
      title={title}
      aria-label={rest['aria-label']}
      onFocus={(e) => { setDraft(shown); e.currentTarget.select(); }}
      onBlur={() => setDraft(null)}
      onPaste={onPaste}
      onChange={(e) => {
        const text = e.target.value;
        setDraft(text);
        const trimmed = text.trim();
        if (trimmed === '') {
          if (blankWhenZero) onCommit(0);
          return;
        }
        const n = Number(trimmed);
        if (!Number.isFinite(n)) return;
        onCommit(integer ? Math.trunc(n) : n);
      }}
      className={cx(
        'w-full rounded-md border border-gray-300 bg-white px-2 py-1 text-xs tabular-nums text-gray-900 shadow-sm',
        'focus:border-primary-400 focus:outline-none focus:ring-2 focus:ring-primary-100',
        'dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100 dark:focus:border-primary-500 dark:focus:ring-primary-900/40',
        className,
      )}
    />
  );
};
