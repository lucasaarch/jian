'use client';

import { Menu } from '@base-ui/react/menu';
import { Check, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';

/** The popup every menu of the kit is drawn in, from a button or a right click alike. */
const menuSurface =
  'glass-popup min-w-44 origin-(--transform-origin) text-[13px] text-ink outline-none transition-[opacity,scale] duration-100 data-ending-style:scale-[0.97] data-ending-style:opacity-0 data-starting-style:scale-[0.97] data-starting-style:opacity-0';

export const menuPopup = `${menuSurface} p-1`;
export const searchableMenuPopup = `${menuSurface} flex max-h-[min(32rem,var(--available-height))] w-56 flex-col overflow-hidden`;

/**
 * One thing a menu does. A `danger` entry is what cannot be taken back. It works inside a
 * context menu too, whose items are the same.
 */
export function MenuEntry({
  icon,
  children,
  onClick,
  danger = false,
  disabled = false,
}: {
  icon?: ReactNode;
  children: ReactNode;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <Menu.Item
      onClick={onClick}
      disabled={disabled}
      className={`flex h-8 cursor-pointer items-center gap-2.5 rounded-option px-2.5 outline-none select-none data-disabled:pointer-events-none data-disabled:opacity-45 data-highlighted:bg-glass-press ${danger ? 'text-bad' : ''}`}
    >
      {icon && <span className="grid size-4 place-items-center text-current">{icon}</span>}
      {children}
    </Menu.Item>
  );
}

/**
 * A way of showing something, turned on and off from the menu, which stays open so the change can
 * be seen. The switch is drawn, not a control of its own: the whole line is the one thing pressed,
 * and a menu reads it as a checkbox item.
 */
export function MenuSwitch({
  icon,
  children,
  checked,
  onCheckedChange,
}: {
  icon?: ReactNode;
  children: ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <Menu.CheckboxItem
      checked={checked}
      onCheckedChange={(next) => onCheckedChange(next)}
      closeOnClick={false}
      className="group flex h-8 cursor-pointer items-center gap-2.5 rounded-option px-2.5 outline-none select-none data-highlighted:bg-glass-press"
    >
      {icon && <span className="grid size-4 place-items-center text-current">{icon}</span>}
      <span className="flex-1">{children}</span>
      {/* SwitchControl's track and thumb, a size down to fit the line. */}
      <span
        aria-hidden="true"
        className="inline-flex h-4 w-6.5 shrink-0 items-center rounded-full bg-ink/20 p-0.5 transition-colors duration-200 group-data-checked:bg-ink"
      >
        <span className="block size-3 rounded-full bg-ink shadow-sm transition-[translate,background-color] duration-200 group-data-checked:translate-x-2.5 group-data-checked:bg-canvas" />
      </span>
    </Menu.CheckboxItem>
  );
}

/**
 * One of a few, chosen from the menu, which closes on the choice: the one in force is ticked.
 * For a short list behind an icon button, where a select's own button would say too much.
 */
export function MenuChoices({
  label,
  value,
  options,
  onValueChange,
}: {
  /** What is being chosen, for assistive technology. */
  label: string;
  value: string;
  /** `detail` is said after the name, quieter. */
  options: readonly { value: string; label: string; detail?: string }[];
  onValueChange: (value: string) => void;
}) {
  return (
    <Menu.RadioGroup
      aria-label={label}
      value={value}
      onValueChange={(next) => onValueChange(String(next))}
    >
      {options.map((option) => (
        <Menu.RadioItem
          key={option.value}
          value={option.value}
          closeOnClick
          className="flex h-8 cursor-pointer items-center gap-2.5 rounded-option px-2.5 outline-none select-none data-highlighted:bg-glass-press"
        >
          <span className="min-w-0 flex-1 truncate">
            {option.label}
            {option.detail && <span className="text-muted"> · {option.detail}</span>}
          </span>
          <Menu.RadioItemIndicator className="shrink-0">
            <Check size={14} aria-hidden="true" />
          </Menu.RadioItemIndicator>
        </Menu.RadioItem>
      ))}
    </Menu.RadioGroup>
  );
}

/**
 * An entry that opens more entries beside it: a choice among things that are not known until
 * asked for, as the folders something can be moved to. It reads as an entry does, with an arrow
 * at its end; what it opens is a menu of the kit like the one it is in.
 */
export function MenuSubmenu({
  icon,
  label,
  children,
}: {
  icon?: ReactNode;
  label: ReactNode;
  children: ReactNode;
}) {
  return (
    <Menu.SubmenuRoot>
      <Menu.SubmenuTrigger className="flex h-8 cursor-pointer items-center gap-2.5 rounded-option px-2.5 outline-none select-none data-highlighted:bg-glass-press data-popup-open:bg-glass-press">
        {icon && <span className="grid size-4 place-items-center text-current">{icon}</span>}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-muted" />
      </Menu.SubmenuTrigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={4} alignOffset={-4} className="z-50">
          <Menu.Popup className={`max-h-72 max-w-64 overflow-y-auto ${menuPopup}`}>
            {children}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.SubmenuRoot>
  );
}

export function MenuGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Menu.Group>
      <Menu.GroupLabel className="px-2.5 pt-1 pb-0.5 text-[11px] font-medium text-muted select-none">
        {label}
      </Menu.GroupLabel>
      {children}
    </Menu.Group>
  );
}

/** A line between groups of a menu's entries. */
export function MenuDivider() {
  return <Menu.Separator className="mx-2 my-1 h-px bg-glass-edge" />;
}
