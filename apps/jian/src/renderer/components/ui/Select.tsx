import { Combobox } from '@base-ui/react/combobox';
import { Check, ChevronDown, LoaderCircle, Search } from 'lucide-react';
import type { ReactNode } from 'react';
import { matchesQuery } from '../../lib/search';
import { fieldClassName } from './fieldStyle';
import { popupOption, popupSurface, popupTrigger } from './popup';

export interface SelectOption {
  value: string;
  label: string;
  icon?: ReactNode;
  detail?: string;
  keywords?: string;
}

type Selection =
  | { multiple?: false; value: string | null; onChange: (value: string) => void }
  | { multiple: true; value: readonly string[]; onChange: (value: string[]) => void };

const compactPopupTrigger =
  'flex h-6 min-w-0 max-w-64 items-center gap-1.5 rounded-control px-2 text-[13px] text-ink outline-none transition-colors enabled:hover:bg-glass-hover focus-visible:outline-2 focus-visible:outline-accent data-popup-open:bg-glass-press';

export function Select({
  id,
  label,
  options,
  placeholder = 'Select an option',
  searchLabel = 'Search',
  emptyText = 'Nothing matches.',
  look = 'pill',
  compact = false,
  side = 'bottom',
  disabled,
  loading = false,
  ...selection
}: Selection & {
  id?: string;
  label: string;
  options: readonly SelectOption[];
  placeholder?: string;
  searchLabel?: string;
  emptyText?: string;
  look?: 'pill' | 'field';
  compact?: boolean;
  side?: 'top' | 'bottom';
  disabled?: boolean;
  loading?: boolean;
}) {
  const current = selection.multiple
    ? options.filter(({ value }) => selection.value.includes(value))
    : (options.find(({ value }) => value === selection.value) ?? null);
  const selected = Array.isArray(current) ? current : current ? [current] : [];
  const summary = selected.map(({ label }) => label).join(', ') || placeholder;

  return (
    <Combobox.Root<SelectOption, boolean>
      items={options}
      multiple={selection.multiple ?? false}
      value={current}
      disabled={disabled || loading}
      onValueChange={(next) => {
        if (selection.multiple && Array.isArray(next)) {
          selection.onChange(next.map(({ value }) => value));
        } else if (!selection.multiple && next && !Array.isArray(next)) {
          selection.onChange(next.value);
        }
      }}
      isItemEqualToValue={(item, chosen) => item.value === chosen.value}
      itemToStringLabel={(option) => option.label}
      filter={(option, query) =>
        matchesQuery(
          [option.label, option.detail, option.keywords].filter(Boolean).join(' '),
          query,
        )
      }
      autoHighlight
    >
      <Combobox.Trigger
        id={id}
        aria-label={loading ? `${label}: Loading` : `${label}: ${summary}`}
        aria-busy={loading || undefined}
        className={
          look === 'field'
            ? `flex ${compact ? 'h-8' : 'h-9'} min-w-0 items-center gap-2 text-left data-popup-open:bg-glass-hover ${fieldClassName}`
            : compact
              ? compactPopupTrigger
              : `${popupTrigger} max-w-64`
        }
      >
        {loading ? (
          <span className="flex min-w-0 flex-1 items-center text-muted">
            <LoaderCircle size={16} aria-hidden="true" className="motion-safe:animate-spin" />
          </span>
        ) : (
          <>
            {selected.length === 1 ? selected[0]?.icon : null}
            <span className="min-w-0 flex-1 truncate">{summary}</span>
          </>
        )}
        <ChevronDown size={14} className="shrink-0 text-muted" aria-hidden="true" />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner
          side={side}
          align={look === 'field' ? 'start' : 'end'}
          sideOffset={8}
          className="z-[60]"
        >
          <Combobox.Popup
            aria-label={label}
            className={`${popupSurface} flex max-h-[min(26rem,70dvh,var(--available-height))] max-w-[calc(100vw-2rem)] flex-col ${look === 'field' ? 'w-(--anchor-width)' : 'w-72'}`}
          >
            <div className="flex h-9 shrink-0 items-center gap-2 border-b border-glass-edge px-3.5 text-muted">
              <Search size={14} className="shrink-0" aria-hidden="true" />
              <Combobox.Input
                aria-label={searchLabel}
                placeholder={searchLabel}
                className="h-full w-full min-w-0 bg-transparent text-sm text-ink outline-none placeholder:text-muted"
              />
            </div>
            <Combobox.Empty className="px-3.5 py-3 text-muted empty:hidden">
              {emptyText}
            </Combobox.Empty>
            <Combobox.List
              aria-label={label}
              className="min-h-0 scroll-py-1.5 overflow-y-auto overscroll-contain p-1.5 empty:hidden"
            >
              {(option: SelectOption) => (
                <Combobox.Item
                  key={option.value}
                  value={option}
                  className={`${popupOption} data-selected:font-medium`}
                >
                  {option.icon}
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  {option.detail ? (
                    <span className="max-w-32 shrink-0 truncate font-normal text-muted">
                      {option.detail}
                    </span>
                  ) : null}
                  <Combobox.ItemIndicator>
                    <Check size={14} aria-hidden="true" />
                  </Combobox.ItemIndicator>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
