import {
  ArrowLeft,
  ArrowRight,
  Bot,
  FileText,
  MessageSquare,
  Monitor,
  Moon,
  PanelLeft,
  Pin,
  Plus,
  RotateCw,
  Search,
  Sun,
} from 'lucide-react';
import { type ComponentProps, useEffect } from 'react';
import { useOverlaySelection } from '../../hooks/useOverlaySelection';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import type { WorkspaceShellModel } from '../../hooks/workspace/useWorkspaceShell';
import { mac } from '../../lib/window/platform';
import { useCommandPaletteStore } from '../../stores/commandPaletteStore';
import { conversationPinKey, usePinnedConversations } from '../../stores/conversationPinsStore';
import { useThemeStore } from '../../stores/themeStore';
import { useShell } from '../shell/shellContext';
import { Button } from '../ui/Button';
import { Palette, type PaletteEntry } from '../ui/Palette';
import { ToolbarButton } from '../ui/ToolbarButton';
import { pageEntries } from './pageEntries';
import { useSearchConversations } from './useSearchConversations';

type PaletteMode = 'commands' | 'search';
const searchKey = mac ? '⌘K' : 'Ctrl+K';
const commandKey = mac ? '⌘⇧P' : 'Ctrl+Shift+P';

export function useWorkspacePalettes() {
  const { selection: mode, open, show, close, onExitComplete } = useOverlaySelection<PaletteMode>();

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.isComposing ||
        !(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
      )
        return;
      const key = event.key.toLowerCase();
      const next =
        key === 'k' && !event.shiftKey
          ? 'search'
          : key === 'p' && event.shiftKey
            ? 'commands'
            : undefined;
      if (!next || (!open && document.querySelector('[role="dialog"][data-open]'))) return;
      event.preventDefault();
      if (event.repeat) return;
      if (open && mode === next) close();
      else show(next);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close, mode, open, show]);

  return { mode, open, show, close, onExitComplete };
}

type PaletteController = ReturnType<typeof useWorkspacePalettes>;

export function WorkspaceSearchButton({ palette }: { palette: PaletteController }) {
  return (
    <ToolbarButton
      icon={Search}
      label="Open search"
      shortcut={searchKey}
      aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'}
      expanded={palette.open && palette.mode === 'search'}
      onClick={() => palette.show('search')}
    />
  );
}

export function WorkspacePalettes({
  model,
  createAgent,
  palette: { mode, open, show, close, onExitComplete },
}: {
  model: WorkspaceShellModel;
  createAgent?: () => void;
  palette: PaletteController;
}) {
  const shell = useShell();
  const { go } = model.navigation;

  const onExit = (action?: () => void) => {
    onExitComplete();
    action?.();
  };
  const pages = mode ? pageEntries(go) : [];
  const toggle = (next: PaletteMode) => (
    <Button type="button" variant="ghost" size="sm" className="-ml-1" onClick={() => show(next)}>
      {next === 'search' ? 'Search' : 'Commands'}
      <kbd className="text-xs text-muted">{next === 'search' ? searchKey : commandKey}</kbd>
    </Button>
  );

  return mode === 'commands' ? (
    <WorkspaceCommands
      key="commands"
      open={open}
      onClose={close}
      onExit={onExit}
      entries={commandEntries(model, shell, createAgent, pages)}
      footer={toggle('search')}
    />
  ) : mode === 'search' ? (
    <WorkspaceSearch
      key="search"
      open={open}
      onClose={close}
      onExit={onExit}
      agents={model.agentList.gateways.flatMap(({ agents }) => agents)}
      openAgent={model.openAgent}
      pages={pages}
      footer={toggle('commands')}
    />
  ) : null;
}

type PaletteShellProps = Pick<
  ComponentProps<typeof Palette>,
  'open' | 'onClose' | 'onExit' | 'footer'
>;

function WorkspaceCommands({ entries, ...props }: PaletteShellProps & { entries: PaletteEntry[] }) {
  const { favorites, recent, toggleFavorite, remember } = useCommandPaletteStore();
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const favoriteSet = new Set(favorites);
  const favoriteEntries = favorites.flatMap((id) => {
    const entry = byId.get(id);
    return entry ? [{ ...entry, group: 'Favorites' }] : [];
  });
  const recentEntries = recent
    .flatMap((id) => {
      const entry = byId.get(id);
      return entry && !favoriteSet.has(id) ? [{ ...entry, group: 'Recent' }] : [];
    })
    .slice(0, 5);
  return (
    <Palette
      {...props}
      title="Command palette"
      placeholder="Type a command…"
      emptyHint="No favorite or recent commands yet."
      entries={[...favoriteEntries, ...entries.filter(({ id }) => !favoriteSet.has(id))]}
      initialEntries={[...favoriteEntries, ...recentEntries]}
      favorites={{ ids: favorites, toggle: toggleFavorite }}
      onExecuted={remember}
    />
  );
}

function commandEntries(
  model: WorkspaceShellModel,
  shell: ReturnType<typeof useShell>,
  createAgent: (() => void) | undefined,
  pages: PaletteEntry[],
): PaletteEntry[] {
  const { navigation, agentList } = model;
  const agent = model.selected ?? agentList.gateways.find(({ agents }) => agents.length)?.agents[0];
  const entries: PaletteEntry[] = [];
  if (agent)
    entries.push({
      id: 'new-chat',
      title: 'New chat',
      group: 'Actions',
      icon: <MessageSquare size={15} />,
      run: () => agentList.onNewChat(agent),
    });
  if (createAgent)
    entries.push({
      id: 'new-agent',
      title: 'Create agent',
      group: 'Actions',
      icon: <Plus size={15} />,
      run: createAgent,
    });
  if (shell.sidebar.declared)
    entries.push({
      id: 'sidebar',
      title: shell.sidebar.shown ? 'Hide sidebar' : 'Show sidebar',
      group: 'Actions',
      icon: <PanelLeft size={15} />,
      shortcut: mac ? '⌘B' : 'Ctrl+B',
      run: shell.sidebar.toggle,
    });
  if (navigation.canBack)
    entries.push({
      id: 'back',
      title: 'Go back',
      group: 'Actions',
      icon: <ArrowLeft size={15} />,
      run: navigation.back,
    });
  if (navigation.canForward)
    entries.push({
      id: 'forward',
      title: 'Go forward',
      group: 'Actions',
      icon: <ArrowRight size={15} />,
      run: navigation.forward,
    });
  return [
    ...entries,
    ...(
      [
        ['system', 'System', Monitor],
        ['light', 'Light', Sun],
        ['dark', 'Dark', Moon],
      ] as const
    ).map(([choice, label, Icon]) => ({
      id: `theme:${choice}`,
      title: `Use ${label.toLowerCase()} theme`,
      group: 'Appearance',
      icon: <Icon size={15} />,
      run: () => useThemeStore.getState().choose(choice),
    })),
    ...pages,
    ...(window.jian
      ? [
          {
            id: 'restart',
            title: 'Restart local gateway',
            group: 'Gateway',
            icon: <RotateCw size={15} />,
            task: () => window.jian.restartGateway(),
          },
          {
            id: 'logs',
            title: 'Open local gateway logs',
            group: 'Gateway',
            icon: <FileText size={15} />,
            task: () => window.jian.openLocalGatewayLogs(),
          },
        ]
      : []),
  ];
}

function WorkspaceSearch({
  agents,
  openAgent,
  pages,
  ...props
}: PaletteShellProps & {
  agents: WorkspaceAgent[];
  openAgent: WorkspaceShellModel['openAgent'];
  pages: PaletteEntry[];
}) {
  const pinsByAgent = usePinnedConversations();
  const catalog = useSearchConversations(agents);
  const agentNames = new Map(
    agents.map((agent) => [conversationPinKey(agent.gatewayId, agent.id), agent]),
  );
  const threads = (catalog.data?.threads ?? []).flatMap(({ gatewayId, agentId, thread }) => {
    const key = conversationPinKey(gatewayId, agentId);
    const agent = agentNames.get(key);
    if (!agent) return [];
    const pinned = pinsByAgent[key]?.includes(thread.id) ?? false;
    return [
      {
        id: JSON.stringify(['conversation', gatewayId, agentId, thread.id]),
        title: thread.title || 'Untitled',
        group: 'Threads',
        detail: `${agent.name} · ${agent.gatewayName}`,
        icon: pinned ? <Pin size={15} /> : <MessageSquare size={15} />,
        run: () => openAgent(gatewayId, agentId, thread.id),
        pinned,
      },
    ];
  });
  const entries: PaletteEntry[] = [
    ...pages,
    ...agents.map(({ gatewayId, id, name, gatewayName }) => ({
      id: JSON.stringify(['agent', gatewayId, id]),
      title: name,
      group: 'Agents',
      detail: gatewayName,
      icon: <Bot size={15} />,
      run: () => openAgent(gatewayId, id),
    })),
    ...threads,
  ];
  const pinned = threads
    .filter((thread) => thread.pinned)
    .map((thread) => ({ ...thread, group: 'Pinned threads' }));
  const recent = threads
    .filter((thread) => !thread.pinned)
    .slice(0, 5)
    .map((thread) => ({ ...thread, group: 'Recent threads' }));
  return (
    <Palette
      {...props}
      title="Search palette"
      placeholder="Search threads, agents, and pages…"
      emptyHint="No threads yet."
      initialEntries={[...pinned, ...recent]}
      entries={entries}
      pending={agents.length > 0 && catalog.isPending}
      status={
        catalog.data?.failures || catalog.isError
          ? 'Some conversations could not be loaded.'
          : undefined
      }
    />
  );
}
