import { Eye, EyeOff, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { blankEntry, type Entry } from '../../lib/mcpForm';

const field =
  'h-10 min-w-0 rounded-xl border border-glass-edge bg-glass-hover px-3 text-sm text-ink outline-none transition-[border-color,background-color] placeholder:text-muted/70 hover:bg-glass-press focus:border-ink/25 focus:bg-glass-press read-only:text-muted disabled:opacity-50';
const iconButton =
  'grid size-8 shrink-0 cursor-default place-items-center rounded-full text-muted outline-none transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40 disabled:hover:bg-transparent';

// Stable, so it runs once when the row appears and not at every render.
const focusIt = (input: HTMLInputElement | null) => input?.focus();

/**
 * Names with values that are kept secret: headers, or the variables of a program. A saved value
 * is never sent back, so its row says it is set; typing replaces it, and removing the row removes
 * it.
 */
export function McpEntries({
  label,
  noun,
  nameLabel,
  namePlaceholder,
  entries,
  error,
  onChange,
}: {
  /** The group, as a screen reader says it: "Headers". */
  label: string;
  /** One row, as the buttons say it: "header". */
  noun: string;
  nameLabel: string;
  namePlaceholder: string;
  entries: Entry[];
  error?: string;
  onChange: (entries: Entry[]) => void;
}) {
  const [shown, setShown] = useState<ReadonlySet<number>>(new Set());
  // The row just added takes the focus, so typing can go on.
  const [fresh, setFresh] = useState<number | null>(null);
  const edit = (key: number, change: Partial<Entry>) =>
    onChange(entries.map((entry) => (entry.key === key ? { ...entry, ...change } : entry)));
  const reveal = (key: number) => {
    const next = new Set(shown);
    if (!next.delete(key)) next.add(key);
    setShown(next);
  };

  return (
    <fieldset
      className="grid min-w-0 gap-2"
      aria-describedby={error ? `${label}-error` : undefined}
    >
      <legend className="mb-1.5 text-[13px] font-medium text-ink">{label}</legend>
      {entries.map((entry) => {
        const open = shown.has(entry.key);
        const untouched = entry.saved && !entry.value;
        return (
          <div key={entry.key} className="flex items-center gap-2">
            <input
              aria-label={`${nameLabel} of ${noun} ${entry.name || 'new'}`}
              className={`${field} w-2/5`}
              autoComplete="off"
              spellCheck={false}
              placeholder={namePlaceholder}
              // A saved value is tied to its name: another name would be a new row.
              readOnly={entry.saved}
              ref={entry.key === fresh ? focusIt : undefined}
              value={entry.name}
              onChange={(event) => edit(entry.key, { name: event.target.value })}
            />
            <input
              aria-label={`Value of ${noun} ${entry.name || 'new'}`}
              className={`${field} flex-1`}
              type={open ? 'text' : 'password'}
              autoComplete="off"
              spellCheck={false}
              placeholder={untouched ? 'Saved. Type to replace it.' : 'Value'}
              value={entry.value}
              onChange={(event) => edit(entry.key, { value: event.target.value })}
            />
            <button
              type="button"
              className={iconButton}
              aria-label={`${open ? 'Hide' : 'Show'} the value of ${noun} ${entry.name || 'new'}`}
              aria-pressed={open}
              disabled={untouched}
              title={untouched ? 'A saved value is not shown again' : undefined}
              onClick={() => reveal(entry.key)}
            >
              {open ? (
                <EyeOff size={16} aria-hidden="true" />
              ) : (
                <Eye size={16} aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              className={iconButton}
              aria-label={`Remove ${noun} ${entry.name || 'new'}`}
              onClick={() => onChange(entries.filter(({ key }) => key !== entry.key))}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        );
      })}
      <button
        type="button"
        onClick={() => {
          const added = blankEntry();
          setFresh(added.key);
          onChange([...entries, added]);
        }}
        className="inline-flex h-8 w-fit items-center gap-1.5 rounded-full px-2.5 text-[13px] text-muted outline-none transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
      >
        <Plus size={14} aria-hidden="true" /> Add {noun}
      </button>
      {error ? (
        <small id={`${label}-error`} role="alert" className="text-xs leading-snug text-bad">
          {error}
        </small>
      ) : null}
    </fieldset>
  );
}
