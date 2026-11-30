import { Select as BaseSelect } from '@base-ui/react/select';
import { Check, ChevronDown } from 'lucide-react';
import { popupOption, popupSurface } from './popup';

export interface SelectOption {
  value: string;
  label: string;
}

const looks = {
  /** Beside what it is about. */
  pill: 'h-9 max-w-full rounded-full border border-glass-edge bg-glass-hover pr-3 pl-3.5 text-[13px] hover:bg-glass-press data-popup-open:bg-glass-press',
  /** Under its name, as wide as a field. */
  field:
    'h-10 w-full rounded-xl border border-glass-edge bg-glass-hover px-3.5 text-sm hover:bg-glass-press data-popup-open:border-ink/25 data-popup-open:bg-glass-press',
};

/** One of a few, behind a button that says which. The list comes out of the button. */
export function Select({
  id,
  label,
  describedBy,
  value,
  options,
  look = 'pill',
  disabled,
  invalid,
  onChange,
}: {
  id?: string;
  /** Its name, where no label elsewhere gives it one. */
  label?: string;
  describedBy?: string;
  value: string;
  options: SelectOption[];
  look?: keyof typeof looks;
  disabled?: boolean;
  invalid?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <BaseSelect.Root
      items={options}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null && next !== value) onChange(next);
      }}
    >
      <BaseSelect.Trigger
        id={id}
        aria-label={label}
        aria-describedby={describedBy}
        aria-invalid={invalid}
        className={`flex min-w-0 cursor-default items-center justify-between gap-2 text-ink outline-none transition-colors select-none focus-visible:outline-2 focus-visible:outline-accent data-disabled:opacity-45 ${looks[look]}`}
      >
        <BaseSelect.Value className="min-w-0 truncate" />
        <ChevronDown size={14} aria-hidden="true" className="shrink-0 text-muted" />
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner
          side="bottom"
          align={look === 'pill' ? 'end' : 'start'}
          sideOffset={6}
          alignItemWithTrigger={false}
          className="z-50"
        >
          <BaseSelect.Popup
            className={`${popupSurface} max-h-[min(22rem,var(--available-height))] min-w-[max(11rem,var(--anchor-width))] max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain p-1.5`}
          >
            <BaseSelect.List>
              {options.map((option) => (
                <BaseSelect.Item
                  key={option.value}
                  value={option.value}
                  className={`${popupOption} data-selected:font-medium`}
                >
                  <BaseSelect.ItemText className="min-w-0 flex-1 truncate">
                    {option.label}
                  </BaseSelect.ItemText>
                  <BaseSelect.ItemIndicator>
                    <Check size={14} aria-hidden="true" />
                  </BaseSelect.ItemIndicator>
                </BaseSelect.Item>
              ))}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
