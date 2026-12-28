'use client';

import { Combobox } from '@base-ui/react/combobox';
import { Search } from 'lucide-react';
import { type ComponentPropsWithRef, type ReactNode, useId } from 'react';
import { bareInput } from './text-field';

type Props = {
  'aria-label': string;
  placeholder: string;
  children?: ReactNode;
  footer?: ReactNode;
} & (
  | { combobox: true }
  | ({ combobox?: false } & Omit<ComponentPropsWithRef<'input'>, 'className' | 'id' | 'children'>)
);

/** Base UI owns filtering and keyboard navigation in a select. Other popups drive their own input. */
export function PopupSearch({ combobox, children, footer, ...props }: Props) {
  const id = useId();
  const field = `${bareInput} text-[13px]`;
  return (
    <>
      <div className="popup-search min-w-0 shrink-0 px-1.5 pt-1.5">
        <label
          htmlFor={id}
          className="flex h-8 min-w-0 items-center gap-2.5 rounded-option-spaced bg-glass-hover px-2.5 text-muted transition-colors focus-within:bg-glass-press"
        >
          <Search size={16} className="shrink-0" aria-hidden="true" />
          {combobox ? (
            <Combobox.Input
              id={id}
              aria-label={props['aria-label']}
              placeholder={props.placeholder}
              className={field}
            />
          ) : (
            <input id={id} {...props} className={field} />
          )}
        </label>
      </div>
      {children}
      {footer}
    </>
  );
}
