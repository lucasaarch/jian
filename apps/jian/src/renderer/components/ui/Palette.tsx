import { Search, Star } from 'lucide-react';
import {
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { matchesQuery } from '../../lib/search';
import { Overlay } from './Overlay';

export type PaletteEntry = {
  id: string;
  title: string;
  group: string;
  icon: ReactNode;
  detail?: string;
  keywords?: string;
  shortcut?: string;
} & ({ run: () => void } | { task: () => Promise<void> });

export function Palette({
  open,
  onClose,
  onExit,
  title,
  placeholder,
  entries,
  initialEntries,
  emptyHint,
  favorites,
  onExecuted,
  pending = false,
  status,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  onExit: (action?: () => void) => void;
  title: string;
  placeholder: string;
  entries: readonly PaletteEntry[];
  initialEntries: readonly PaletteEntry[];
  emptyHint: string;
  favorites?: { ids: readonly string[]; toggle: (id: string) => void };
  onExecuted?: (id: string) => void;
  pending?: boolean;
  status?: string;
  footer: ReactNode;
}) {
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const nextAction = useRef<() => void>(undefined);
  const running = useRef(false);
  const mounted = useRef(true);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const groupCounts = new Map<string, number>();
  const searching = query.trim().length > 0;
  const matches = (searching ? entries : initialEntries).filter(
    ({ group, title, detail, keywords }) => {
      const count = groupCounts.get(group) ?? 0;
      if (count >= 30 || !matchesQuery([title, detail, keywords].join(' '), query)) return false;
      groupCounts.set(group, count + 1);
      return true;
    },
  );
  const highlighted = matches.findIndex(({ id }) => id === selectedId);
  const active = highlighted === -1 ? 0 : highlighted;
  const activeId = matches[active] ? `${listId}-${active}` : undefined;

  useEffect(() => {
    if (open && activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [open, activeId]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function pick(entry?: PaletteEntry) {
    if (!entry || !open || running.current || nextAction.current) return;
    if ('run' in entry) {
      nextAction.current = () => {
        entry.run();
        onExecuted?.(entry.id);
      };
      onClose();
      return;
    }
    running.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await entry.task();
      onExecuted?.(entry.id);
      if (mounted.current) onClose();
    } catch {
      setError(`Could not run “${entry.title}”.`);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      const entry = matches[active];
      if (event.altKey && favorites && entry) {
        if (!running.current) favorites.toggle(entry.id);
      } else if (!event.altKey) void pick(entry);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      if (matches.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setSelectedId(matches[(active + step + matches.length) % matches.length]?.id);
    }
  }

  return (
    <Overlay
      title={title}
      size="palette"
      open={open}
      initialFocus={input}
      closeButton={false}
      onOpenChange={(next) => {
        if (!next && !running.current) onClose();
      }}
      onExitComplete={() => {
        const action = nextAction.current;
        nextAction.current = undefined;
        onExit(action);
      }}
    >
      <div className="flex min-h-0 flex-col">
        <div className="flex h-13 shrink-0 items-center gap-3 border-b border-glass-edge px-4">
          <Search size={18} className="shrink-0 text-muted" aria-hidden="true" />
          <input
            ref={input}
            role="combobox"
            aria-label={title}
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={activeId}
            aria-autocomplete="list"
            aria-keyshortcuts={favorites ? 'Alt+Enter' : undefined}
            placeholder={placeholder}
            value={query}
            readOnly={busy}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setSelectedId(undefined);
              setError(undefined);
            }}
            onKeyDown={onKeyDown}
            className="h-full min-w-0 flex-1 bg-transparent text-base text-ink outline-none placeholder:text-muted"
          />
        </div>
        <div className="min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain p-1.5">
          <div
            id={listId}
            role="listbox"
            aria-label={title}
            aria-busy={pending || busy}
            className="grid gap-px"
          >
            {matches.map((item, index) => (
              <Fragment key={item.id}>
                {item.group !== matches[index - 1]?.group ? (
                  <div role="presentation" className="px-2.5 pt-2 pb-1 text-xs text-muted">
                    {item.group}
                  </div>
                ) : null}
                <PaletteRow
                  item={item}
                  id={`${listId}-${index}`}
                  active={active === index}
                  busy={busy}
                  favorite={favorites ? favorites.ids.includes(item.id) : undefined}
                  toggleFavorite={favorites ? () => favorites.toggle(item.id) : undefined}
                  onHighlight={() => setSelectedId(item.id)}
                  onPick={() => void pick(item)}
                />
              </Fragment>
            ))}
          </div>
          {matches.length === 0 && !pending ? (
            <p role="status" className="p-3 text-sm text-muted">
              {searching ? 'No matches.' : emptyHint}
            </p>
          ) : null}
          {pending || status ? (
            <p role="status" className="px-2.5 py-2 text-xs text-muted">
              {pending ? 'Searching conversations…' : status}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="px-2.5 py-2 text-sm text-bad">
              {error}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-glass-edge px-3 py-1.5 text-xs text-muted">
          {footer}
          <span aria-hidden="true">↑ ↓ Navigate · ↵ Open</span>
        </div>
      </div>
    </Overlay>
  );
}

function PaletteRow({
  item,
  id,
  active,
  busy,
  favorite,
  toggleFavorite,
  onHighlight,
  onPick,
}: {
  item: PaletteEntry;
  id: string;
  active: boolean;
  busy: boolean;
  favorite?: boolean;
  toggleFavorite?: () => void;
  onHighlight: () => void;
  onPick: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const hint = favorite ? 'Remove from favorites' : 'Add to favorites';
  return (
    <div
      role="presentation"
      data-hovered={hovered || undefined}
      className="group/palette-row relative min-w-0"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <button
        id={id}
        type="button"
        role="option"
        tabIndex={-1}
        aria-selected={active}
        aria-disabled={busy}
        aria-description={toggleFavorite ? `${hint} with Alt+Enter.` : undefined}
        onPointerMove={onHighlight}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onPick}
        className={`flex h-9 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-control px-2.5 text-left text-sm aria-selected:bg-glass-press ${toggleFavorite ? 'group-data-hovered/palette-row:pr-10 pointer-coarse:pr-10' : ''}`}
      >
        <span className="grid size-4 shrink-0 place-items-center text-muted">{item.icon}</span>
        <span className="min-w-0 flex-1 truncate">{item.title}</span>
        {item.detail || item.shortcut ? (
          <span
            className={`flex max-w-[42%] items-center gap-2 text-xs text-muted ${toggleFavorite ? 'group-data-hovered/palette-row:hidden pointer-coarse:hidden' : ''}`}
          >
            {item.detail ? <span className="truncate">{item.detail}</span> : null}
            {item.shortcut ? <kbd className="shrink-0 font-sans">{item.shortcut}</kbd> : null}
          </span>
        ) : null}
      </button>
      {toggleFavorite ? (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          title={hint}
          disabled={busy}
          onMouseDown={(event) => event.preventDefault()}
          onClick={toggleFavorite}
          className="absolute top-1/2 right-1.5 hidden size-6 -translate-y-1/2 place-items-center rounded-control text-muted hover:bg-glass-hover hover:text-ink group-data-hovered/palette-row:grid pointer-coarse:grid"
        >
          <Star size={14} fill={favorite ? 'currentColor' : 'none'} />
        </button>
      ) : null}
    </div>
  );
}
