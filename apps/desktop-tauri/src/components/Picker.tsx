import { Combobox } from '@base-ui/react/combobox';
import { Check, ChevronDown, Search } from 'lucide-react';
import type { ReactNode } from 'react';
import { matchesQuery } from '../lib/search';
import { popupOption, popupSurface, popupTrigger } from './popup';

export interface PickerOption {
  value: string;
  label: string;
  icon?: ReactNode;
  detail?: string;
  /** What else it is found by. */
  keywords?: string;
}

/** One of many, behind a button that names it: a list that is searched by what is typed. */
export function Picker({
  label,
  options,
  value,
  onChange,
  placeholder,
  searchLabel = 'Search',
  emptyText = 'Nothing matches.',
  notice,
  side = 'top',
  align = 'end',
}: {
  /** What is picked, for assistive technology: "Model". */
  label: string;
  options: PickerOption[];
  value: string;
  onChange: (value: string) => void;
  /** Said while nothing is picked. */
  placeholder?: string;
  searchLabel?: string;
  emptyText?: ReactNode;
  /** Said under the list, whatever is searched. */
  notice?: ReactNode;
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
}) {
  const current = options.find((option) => option.value === value) ?? null;

  return (
    <Combobox.Root
      items={options}
      value={current}
      onValueChange={(option) => {
        if (option) onChange(option.value);
      }}
      isItemEqualToValue={(item, chosen) => item.value === chosen.value}
      itemToStringLabel={(option) => option.label}
      filter={(option, query) => matchesQuery(`${option.label} ${option.keywords ?? ''}`, query)}
      autoHighlight
    >
      <Combobox.Trigger
        aria-label={`${label}: ${current?.label ?? placeholder ?? 'none'}`}
        className={popupTrigger}
      >
        {current?.icon}
        <span className="min-w-0 truncate">{current?.label ?? placeholder ?? label}</span>
        <ChevronDown size={14} className="shrink-0 text-muted" aria-hidden="true" />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner side={side} align={align} sideOffset={8} className="z-50">
          <Combobox.Popup
            aria-label={label}
            className={`${popupSurface} flex max-h-[min(26rem,70dvh,var(--available-height))] w-72 max-w-[calc(100vw-2rem)] flex-col`}
          >
            <div className="flex h-10 shrink-0 items-center gap-2 border-b border-glass-edge px-3.5 text-muted">
              <Search size={14} className="shrink-0" aria-hidden="true" />
              <Combobox.Input
                aria-label={searchLabel}
                placeholder={searchLabel}
                className="h-full w-full min-w-0 bg-transparent text-ink outline-none placeholder:text-muted"
              />
            </div>
            <Combobox.Empty className="px-3.5 py-3 text-muted empty:hidden">
              {emptyText}
            </Combobox.Empty>
            <Combobox.List className="min-h-0 scroll-py-1.5 overflow-y-auto overscroll-contain p-1.5 empty:hidden">
              {(option: PickerOption) => (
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
            {notice ? (
              <div className="shrink-0 border-t border-glass-edge px-3.5 py-2.5 text-xs leading-snug">
                {notice}
              </div>
            ) : null}
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
