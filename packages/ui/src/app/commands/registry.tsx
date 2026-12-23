'use client';

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { type Command, CommandPalette } from '../../kit';
import { countUsage, useUsage } from '../../lib/usage';
import { type Binding, bindingId, bindingOf, reserved, shortcutOf } from './keybindings';

/** The parts of the palette: what is done most first, the app's housekeeping last. */
const GROUPS = ['Chats', 'Inspector', 'Agent', 'View', 'Settings', 'Gateway', 'App'] as const;

export type AppCommand = Omit<Command, 'shortcut' | 'group'> & {
  group?: (typeof GROUPS)[number];
  keys?: Binding;
};
type Registry = { register(source: string, commands: AppCommand[]): () => void };
const Context = createContext<Registry | null>(null);
const PALETTE = 'command-palette';

export { isMac } from './keybindings';

/**
 * Who comes first inside a group offered by several: "New chat" before what is done to the chat
 * open, the way to open the browser before what is done to its page. A source not named is last.
 */
const SOURCES = ['agent', 'chat', 'app', 'browser', 'window', 'web'];
const rank = (order: readonly string[], name: string | undefined) => {
  const at = order.indexOf(name ?? '');
  return at === -1 ? order.length : at;
};

/**
 * Holds every command the app's parts offer — the window's, the open gateway's, its agent's —
 * and the palette that lists them, opened with ⌘⇧P (Ctrl+Shift+P elsewhere). `browser` is a
 * host that runs in one, where some keys are the browser's.
 */
export function CommandsProvider({
  children,
  browser = false,
  onBound,
}: {
  children: ReactNode;
  browser?: boolean;
  /** Told which keys are the app's, for a host with content that takes the keyboard from it. */
  onBound?: (bindings: string[]) => void;
}) {
  const [sources, setSources] = useState<Record<string, AppCommand[]>>({});
  const [open, setOpen] = useState(false);
  useUsage(open ? 'command_palette_opened' : undefined);

  const register = useCallback((source: string, commands: AppCommand[]) => {
    setSources((current) => ({ ...current, [source]: commands }));
    return () =>
      setSources((current) => {
        const { [source]: _gone, ...rest } = current;
        return rest;
      });
  }, []);

  const offered = useMemo(
    () =>
      [
        ...Object.entries(sources)
          .sort(([a], [b]) => rank(SOURCES, a) - rank(SOURCES, b))
          .flatMap(([, listed]) => listed),
        {
          id: PALETTE,
          group: 'App' as const,
          title: 'Command palette',
          keys: { key: 'p', shift: true },
          run: () => setOpen(true),
        },
      ].sort((a, b) => rank(GROUPS, a.group) - rank(GROUPS, b.group)),
    [sources],
  );

  const commands = useMemo(() => {
    const claimed = new Set<string>();
    return offered.map(({ keys, ...command }): AppCommand => {
      if (!keys || reserved(keys, browser) || claimed.has(bindingId(keys))) return command;
      claimed.add(bindingId(keys));
      return { ...command, keys };
    });
  }, [offered, browser]);

  useEffect(() => {
    onBound?.(commands.flatMap((command) => (command.keys ? [bindingId(command.keys)] : [])));
  }, [commands, onBound]);

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      // A recorder or another control may consume a key before app commands see it.
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      const binding = bindingOf(event);
      if (!binding) return;
      const command = commands.find(
        (item) => item.keys && bindingId(item.keys) === bindingId(binding),
      );
      if (!command) return;
      event.preventDefault();
      setOpen(false);
      if (command.id !== PALETTE) countUsage('command_run');
      command.run();
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, [commands]);

  const listed = useMemo(
    () =>
      commands
        // Already open: the palette has nothing to offer itself.
        .filter((command) => command.id !== PALETTE)
        .map(({ keys, ...item }) => {
          const command = {
            ...item,
            run: () => {
              countUsage('command_run');
              item.run();
            },
          };
          const shortcut = shortcutOf(keys);
          return shortcut ? { ...command, shortcut } : command;
        }),
    [commands],
  );

  return (
    <Context.Provider value={useMemo(() => ({ register }), [register])}>
      {children}
      <CommandPalette open={open} onOpenChange={setOpen} commands={listed} />
    </Context.Provider>
  );
}

/** Offers `commands` while the caller is mounted; pass a memoized list. */
export function useCommands(source: string, commands: AppCommand[]): void {
  const registry = useContext(Context);
  useEffect(() => registry?.register(source, commands), [registry, source, commands]);
}
