'use client';

import {
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useState,
} from 'react';
import { PaletteDialog } from './palette-dialog';

export type Command = {
  id: string;
  title: string;
  /** Said after the title, quieter: where a chat is, when it was spoken in. */
  detail?: string;
  /** Other words someone may type for it. */
  keywords?: string[];
  icon?: ReactNode;
  /** The part of the list it stands under, named while nothing is typed. */
  group?: string;
  /** Destructive: drawn in red, as a menu draws it. */
  danger?: boolean;
  /** The keys shown beside it, as the system writes them: `⌘N`, `Ctrl+N`. */
  shortcut?: string;
  run: () => void;
};

/** Every word typed is somewhere in the title or the keywords, in any order. */
function matches(command: Command, query: string): boolean {
  const haystack = [command.title, ...(command.keywords ?? [])].join(' ').toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}

/** What the palette is called and says, when it lists something other than commands. */
export type PaletteLabels = {
  title: string;
  search: string;
  placeholder: string;
  idle: string;
  empty: string;
};

const commandLabels: PaletteLabels = {
  title: 'Command palette',
  search: 'Search commands',
  placeholder: 'Type a command',
  idle: 'Type to search commands.',
  empty: 'No command matches.',
};

/**
 * Everything the app can do, one search away: typing narrows the list, the arrows move through
 * it, Enter runs the one chosen and closes the palette. The chat search is the same palette
 * listing chats.
 */
export function CommandPalette({
  open,
  onOpenChange,
  commands,
  labels = commandLabels,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  commands: Command[];
  labels?: PaletteLabels;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const list = useId();
  const shown = useMemo(
    () => (query.trim() ? commands.filter((command) => matches(command, query)) : []),
    [commands, query],
  );

  // Each opening starts from an empty search.
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActive(0);
  }, [open]);

  const run = (command: Command | undefined) => {
    if (!command) return;
    onOpenChange(false);
    command.run();
  };

  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((index) => (shown.length ? (index + step + shown.length) % shown.length : 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      run(shown[active]);
    }
  };

  useEffect(() => {
    if (!open || !shown[active]) return;
    const option = document.getElementById(`${list}-${shown[active].id}`);
    if (option && document.getElementById(list)?.contains(option))
      option.scrollIntoView({ block: 'nearest' });
  }, [open, active, shown, list]);

  return (
    <PaletteDialog
      open={open}
      onOpenChange={onOpenChange}
      title={labels.title}
      searchLabel={labels.search}
      placeholder={labels.placeholder}
      query={query}
      onQueryChange={(value) => {
        setQuery(value);
        setActive(0);
      }}
      onSearchKeyDown={keys}
      activeDescendant={shown[active] ? `${list}-${shown[active].id}` : undefined}
      listId={list}
    >
      {!query.trim() ? (
        <p className="px-3 py-6 text-center text-[13px] text-muted">{labels.idle}</p>
      ) : (
        shown.map((command, index) => (
          <Fragment key={command.id}>
            {/* Found by typing, the best match matters and not where it is kept. */}
            {!query && command.group && command.group !== shown[index - 1]?.group && (
              <div
                role="presentation"
                className="px-2.5 pt-2.5 pb-1 text-xs font-medium text-muted first:pt-1"
              >
                {command.group}
              </div>
            )}
            <div
              id={`${list}-${command.id}`}
              role="option"
              tabIndex={-1}
              aria-selected={index === active}
              onMouseMove={() => setActive(index)}
              onClick={() => run(command)}
              onKeyDown={(event) => event.key === 'Enter' && run(command)}
              className="flex h-8 cursor-pointer items-center gap-2.5 rounded-option-spaced px-2.5 text-[13px] aria-selected:bg-glass-press"
            >
              <span
                className={`grid size-4 shrink-0 place-items-center ${command.danger ? 'text-bad' : 'text-muted'}`}
              >
                {command.icon}
              </span>
              <span className="flex min-w-0 flex-1 items-baseline gap-2">
                <span className={`truncate ${command.danger ? 'text-bad' : ''}`}>
                  {command.title}
                </span>
                {command.detail && (
                  <span className="min-w-0 truncate text-xs text-muted">{command.detail}</span>
                )}
              </span>
              {command.shortcut && (
                <kbd className="shrink-0 rounded-md bg-ink/8 px-1.5 py-0.5 font-sans text-[11px] text-muted">
                  {command.shortcut}
                </kbd>
              )}
            </div>
          </Fragment>
        ))
      )}
      {query.trim() && shown.length === 0 && (
        <p className="px-3 py-6 text-center text-[13px] text-muted">{labels.empty}</p>
      )}
    </PaletteDialog>
  );
}
