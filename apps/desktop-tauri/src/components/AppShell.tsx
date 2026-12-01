import type { AgentSummary, GatewayMode } from '@jian/protocol';
import { type LucideIcon, Settings2, Shapes } from 'lucide-react';
import { useEffect, useEffectEvent, useState } from 'react';
import { useNavigation } from '../hooks/useNavigation';
import { useActivity, useLiveThreads, useLooking, useNotices } from '../hooks/useThreads';
import { contentPlace, whereOf } from '../lib/places';
import { mac } from '../lib/platform';
import { useShellStore } from '../stores/shellStore';
import { ArtifactStage } from './artifacts/ArtifactStage';
import { ArtifactsPage } from './artifacts/ArtifactsPage';
import { Button } from './Button';
import { AgentHome } from './chat/AgentHome';
import { AgentInspector } from './inspector/AgentInspector';
import { AgentPage, type AgentPart } from './settings/AgentPage';
import { AgentSkillsPage } from './settings/AgentSkillsPage';
import { MemoriesPage } from './settings/MemoriesPage';
import { SchedulesPage } from './settings/SchedulesPage';
import { SettingsContent } from './settings/Settings';
import { SettingsNav } from './settings/SettingsNav';
import { HistoryButtons } from './shell/HistoryButtons';
import { Pages } from './shell/Pages';
import { Shell } from './shell/Shell';
import { Inspector, Sidebar, ToolbarItem } from './shell/slots';
import { AgentList } from './sidebar/AgentList';

export function AppShell({
  gatewayUrl,
  mode,
  agents,
  initialPlace,
  entering = false,
  onCreateAgent,
}: {
  gatewayUrl: string;
  /** What the gateway is: one on this computer has less than one on a server. */
  mode: GatewayMode;
  agents: AgentSummary[];
  /** Where it opens: an agent, or one of the places that has. */
  initialPlace?: string;
  /** Whether it opens around an agent that just arrived, and not on a plain start. */
  entering?: boolean;
  /** Making an agent takes the whole window. It is told where to come back to. */
  onCreateAgent: (place: string) => void;
}) {
  useLiveThreads(gatewayUrl);
  const navigation = useNavigation<string>(initialPlace ?? agents[0]?.id ?? '');
  useNotices(gatewayUrl, navigation.go);
  const { root, agentId, part, folderId, page } = whereOf(navigation.place);
  const settingsOpen = root === 'settings';
  const artifactsOpen = root === 'artifacts';
  // Beside what is being said, and gone with it.
  const [beside, setBeside] = useState<{ place: string; id: string } | null>(null);
  const besideId = beside?.place === navigation.place ? beside.id : null;
  const openBeside = (id: string) => {
    setBeside({ place: navigation.place, id });
    useShellStore.getState().set({ inspectorOpen: true });
  };
  const create = () => onCreateAgent(navigation.place);
  const configure = (id: string, to?: AgentPart) =>
    navigation.go(to ? `${id}/settings/${to}` : `${id}/settings`);
  const found = agents.find(({ id }) => id === agentId);
  const selected = artifactsOpen ? undefined : (found ?? agents[0]);
  // Of an agent that is not there any more, what came after it is of no other.
  const configuring = found !== undefined && part === 'settings';
  const openThreadId = found && !configuring ? part : undefined;
  const openThread = (id: string) => navigation.go(`${selected?.id}/${id}`);
  const open = useActivity(gatewayUrl)?.threads.find(({ id }) => id === openThreadId);
  const looking = !settingsOpen && !artifactsOpen && !configuring;
  useLooking(gatewayUrl, looking ? selected?.id : undefined, openThreadId);

  // Where Back leads, however many pages of the settings were seen.
  const [before, setBefore] = useState(navigation.place);
  if (!settingsOpen && before !== navigation.place) setBefore(navigation.place);
  // And where an artifact that is alone was opened from.
  const [list, setList] = useState('artifacts');
  if (artifactsOpen && !part && list !== navigation.place) setList(navigation.place);
  const openArtifact = (id: string) => navigation.go(`artifacts/${id}`);
  const openSettings = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.key !== ',' || !(mac ? event.metaKey : event.ctrlKey))
      return;
    event.preventDefault();
    navigation.go('settings/general');
  });
  useEffect(() => {
    const keys = (event: KeyboardEvent) => openSettings(event);
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, []);

  const title = settingsOpen
    ? 'Settings'
    : artifactsOpen || !selected
      ? ''
      : configuring
        ? `${selected.name} › Settings`
        : openThreadId
          ? `${selected.name} › ${open?.title || 'Untitled'}`
          : selected.name;
  const place = contentPlace(
    navigation.place,
    agents.map(({ id }) => id),
  );

  const content = () => {
    if (settingsOpen)
      return <SettingsContent gatewayUrl={gatewayUrl} mode={mode} page={part ?? 'general'} />;
    if (artifactsOpen && part)
      return (
        <ArtifactStage
          gatewayUrl={gatewayUrl}
          id={part}
          onOpen={openArtifact}
          onClose={() => navigation.go(list)}
        />
      );
    if (artifactsOpen)
      return (
        <ArtifactsPage
          gatewayUrl={gatewayUrl}
          folderId={folderId}
          onOpen={openArtifact}
          onOpenFolder={(id) => navigation.go(id ? `artifacts/folder/${id}` : 'artifacts')}
        />
      );
    if (!selected)
      return (
        <div className="grid flex-1 place-items-center p-6">
          <div className="grid justify-items-center gap-4 text-center">
            <p className="text-sm text-muted">There is nobody here.</p>
            <Button type="button" onClick={create}>
              Make an agent
            </Button>
          </div>
        </div>
      );
    if (configuring) {
      const about = { gatewayUrl, agent: selected, onBack: () => configure(selected.id) };
      // Only who manages the agent has these, and the first page says so to anyone else.
      const own = selected.canManage ? page : undefined;
      if (own === 'memories') return <MemoriesPage {...about} />;
      if (own === 'schedules') return <SchedulesPage {...about} />;
      if (own === 'skills')
        return <AgentSkillsPage {...about} onManage={() => navigation.go('settings/skills')} />;
      return (
        <AgentPage
          gatewayUrl={gatewayUrl}
          agent={selected}
          onGo={(to) => configure(selected.id, to)}
          onArchived={() => navigation.go(agents.find(({ id }) => id !== selected.id)?.id ?? '')}
        />
      );
    }
    return (
      <AgentHome
        gatewayUrl={gatewayUrl}
        agent={selected}
        threadId={openThreadId}
        entering={entering}
        onOpenThread={openThread}
        onOpenArtifact={openBeside}
      />
    );
  };

  return (
    <Shell entering={entering}>
      <ToolbarItem placement="navigation">
        <HistoryButtons navigation={navigation} />
      </ToolbarItem>
      <Sidebar>
        <Pages
          place={
            settingsOpen
              ? { view: 'settings', depth: 2, order: 0 }
              : { view: 'agents', depth: 1, order: 0 }
          }
        >
          {settingsOpen ? (
            <SettingsNav
              mode={mode}
              page={part ?? 'general'}
              onGo={(page) => navigation.go(`settings/${page}`)}
              onBack={() => navigation.go(before)}
            />
          ) : (
            <>
              <AgentList
                gatewayUrl={gatewayUrl}
                agents={agents}
                selectedId={selected?.id}
                openThreadId={openThreadId}
                configuring={configuring}
                onSelect={(id, threadId) => navigation.go(threadId ? `${id}/${threadId}` : id)}
                onConfigure={configure}
                onCreate={create}
              />
              <div className="grid grid-cols-1 gap-1 p-2">
                <Entry
                  icon={Shapes}
                  current={artifactsOpen}
                  onClick={() => navigation.go('artifacts')}
                >
                  Artifacts
                </Entry>
                <Entry
                  icon={Settings2}
                  title={mac ? 'Settings (⌘,)' : 'Settings (Ctrl+,)'}
                  onClick={() => navigation.go('settings/general')}
                >
                  Settings
                </Entry>
              </div>
            </>
          )}
        </Pages>
      </Sidebar>
      <ToolbarItem placement="principal">
        <span
          key={title}
          className="pointer-events-none animate-[preview-in_240ms_ease-out] truncate text-[13px] text-muted motion-reduce:animate-none"
        >
          {title}
        </span>
      </ToolbarItem>
      {selected && !settingsOpen && !configuring ? (
        <Inspector>
          <Pages
            place={
              besideId
                ? { view: besideId, depth: 2, order: 0 }
                : { view: selected.id, depth: 1, order: agents.indexOf(selected) }
            }
          >
            {besideId ? (
              <ArtifactStage
                gatewayUrl={gatewayUrl}
                id={besideId}
                onOpen={openBeside}
                onExpand={() => openArtifact(besideId)}
                onClose={() => setBeside(null)}
              />
            ) : (
              <AgentInspector
                gatewayUrl={gatewayUrl}
                agent={selected}
                threadId={openThreadId}
                onOpenThread={openThread}
                onManageSchedules={
                  selected.canManage ? () => configure(selected.id, 'schedules') : undefined
                }
              />
            )}
          </Pages>
        </Inspector>
      ) : null}
      <Pages place={place}>{content()}</Pages>
    </Shell>
  );
}

/** One of the app's own places, under the agents. */
function Entry({
  icon: Icon,
  title,
  current = false,
  onClick,
  children,
}: {
  icon: LucideIcon;
  title?: string;
  current?: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-current={current ? 'page' : undefined}
      onClick={onClick}
      className="flex h-10 w-full items-center gap-2.5 rounded-xl px-2 text-sm text-muted transition-colors select-none hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-[current=page]:bg-glass-press aria-[current=page]:text-ink"
    >
      <span className="grid w-7 shrink-0 place-items-center">
        <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
      </span>
      {children}
    </button>
  );
}
