'use client';

import { Dialog } from '@base-ui/react/dialog';
import { Search } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useRef } from 'react';
import { choiceSearch } from './choice-popup';
import { bareInput } from './text-field';

/** The focused, searchable surface shared by command and chat search palettes. */
export function PaletteDialog({
  open,
  onOpenChange,
  title,
  searchLabel,
  placeholder,
  query,
  onQueryChange,
  onSearchKeyDown,
  activeDescendant,
  listId,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  searchLabel: string;
  placeholder: string;
  query: string;
  onQueryChange: (query: string) => void;
  onSearchKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  activeDescendant?: string;
  listId: string;
  children: ReactNode;
}) {
  const search = useRef<HTMLInputElement>(null);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/30 backdrop-blur-[5px] transition-opacity duration-150 motion-reduce:transition-none data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Popup
          initialFocus={() => search.current}
          className="glass-dialog fixed top-[min(12dvh,7rem)] left-1/2 z-50 flex max-h-[80dvh] w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 flex-col overflow-hidden text-ink outline-none transition-[opacity,scale] duration-150 motion-reduce:transition-none data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0"
        >
          <Dialog.Title className="sr-only">{title}</Dialog.Title>
          <header className="shrink-0">
            <label className={choiceSearch}>
              <Search size={14} className="shrink-0" aria-hidden="true" />
              <input
                ref={search}
                role="combobox"
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={activeDescendant}
                aria-label={searchLabel}
                placeholder={placeholder}
                value={query}
                onChange={(event) => onQueryChange(event.target.value)}
                onKeyDown={onSearchKeyDown}
                className={`${bareInput} min-w-0 flex-1 text-[13px]`}
              />
            </label>
          </header>
          <div
            id={listId}
            role="listbox"
            aria-label={title}
            className="scroll-inset grid min-h-0 flex-1 grid-cols-1 gap-px overflow-x-hidden overflow-y-auto p-1.5 pr-0"
          >
            {children}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
