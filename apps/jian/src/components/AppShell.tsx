import type { AgentSummary } from '@jian/protocol';
import { useQueryClient } from '@tanstack/react-query';
import { House, Settings2, Shapes } from 'lucide-react';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { keys, messageOf } from '../hooks/threadKeys';
import { useHostRuns } from '../hooks/useHostRuns';
import { useNavigation } from '../hooks/useNavigation';
import { useThisMachine } from '../hooks/useThisMachine';
import { useActivity, useLiveThreads, useLooking, useNotices } from '../hooks/useThreads';
import { contentPlace, whereOf } from '../lib/places';
import { mac } from '../lib/platform';
import { openHome } from '../platform/threadsApi';
import { useChatStore } from '../stores/chatStore';
import { useShellStore } from '../stores/shellStore';
import { ArtifactStage } from './artifacts/ArtifactStage';
import { ArtifactsPage } from './artifacts/ArtifactsPage';
import { Button } from './Button';
import { ConversationBrowser } from './browser/ConversationBrowser';
import { AgentHome } from './chat/AgentHome';
import { GroupConversation } from './chat/GroupConversation';
import { LayoutGridPlus } from './LayoutGridPlus';
import { PluginsPage } from './plugins/PluginsPage';
import { AgentPage, type AgentPart } from './settings/AgentPage';
import { AgentPluginsPage } from './settings/AgentPluginsPage';
import { AgentSkillsPage } from './settings/AgentSkillsPage';
import { MemoriesPage } from './settings/MemoriesPage';
import { SchedulesPage } from './settings/SchedulesPage';
import { SettingsContent } from './settings/Settings';
import { SettingsNav } from './settings/SettingsNav';
import { SkillsPage } from './settings/SkillsPage';
import { HistoryButtons } from './shell/HistoryButtons';
import { HistoryGestures } from './shell/HistoryGestures';
import { Pages } from './shell/Pages';
import { RailButton } from './shell/RailButton';
import { Shell } from './shell/Shell';
import { Rail, Sidebar, ToolbarItem } from './shell/slots';
import { AgentList } from './sidebar/AgentList';
import { CustomizeNav } from './sidebar/CustomizeNav';

export function AppShell({
  gatewayUrl,
  agents,
  initialPlace,
  entering = false,
  onCreateAgent,
}: {
  gatewayUrl: string;
  agents: AgentSummary[];
  /** Where it opens: an agent, or one of the places that has. */
  initialPlace?: string;
  /** Whether it opens around an agent that just arrived, and not on a plain start. */
  entering?: boolean;
  /** Making an agent takes the whole window. It is told where to come back to. */
  onCreateAgent: (place: string) => void;
}) {
  const client = useQueryClient();
  useLiveThreads(gatewayUrl);
  const navigation = useNavigation<string>(initialPlace ?? agents[0]?.id ?? '');
  const inspectorByEntry = useRef(new Map<number, boolean>());
  const inspectorEntry = useRef<number | null>(null);
  useLayoutEffect(() => {
    const previous = inspectorEntry.current;
    const current = useShellStore.getState();
    if (previous !== null) inspectorByEntry.current.set(previous, current.inspectorOpen);
    const restored =
      previous === null ? false : (inspectorByEntry.current.get(navigation.entryKey) ?? false);
    inspectorEntry.current = navigation.entryKey;
    if (current.inspectorOpen !== restored)
      useShellStore.getState().set({ inspectorOpen: restored });
  }, [navigation.entryKey]);
  useNotices(gatewayUrl, navigation.go);
  useHostRuns(gatewayUrl);
  const thisMachineId = useThisMachine(gatewayUrl);
  const { root, agentId, part, folderId, page } = whereOf(navigation.place);
  const settingsOpen = root === 'settings';
  const artifactsOpen = root === 'artifacts';
  const skillsOpen = root === 'skills';
  // Plugins and skills are the two pages of Customize.
  const pluginsOpen = root === 'plugins' || skillsOpen;
  const groupId = root === 'group' ? part : undefined;
  const create = () => onCreateAgent(navigation.place);
  const configure = (id: string, to?: AgentPart) =>
    navigation.go(to ? `${id}/settings/${to}` : `${id}/settings`);
  const found = agents.find(({ id }) => id === agentId);
  const selected =
    artifactsOpen || pluginsOpen || root === 'group' ? undefined : (found ?? agents[0]);
  // Of an agent that is not there any more, what came after it is of no other.
  const configuring = found !== undefined && part === 'settings';
  const openThreadId = found && !configuring ? part : undefined;
  const openThread = (id: string) => navigation.go(`${selected?.id}/${id}`);
  const open = useActivity(gatewayUrl)?.threads.find(({ id }) => id === openThreadId);
  const group = useActivity(gatewayUrl)?.threads.find(({ id }) => id === groupId);
  const looking = !settingsOpen && !artifactsOpen && !pluginsOpen && !configuring;
  useLooking(gatewayUrl, looking ? selected?.id : undefined, groupId ?? openThreadId);

  // And where an artifact was opened from: a conversation, or the list of them.
  const [list, setList] = useState('artifacts');
  if (!(artifactsOpen && part) && list !== navigation.place) setList(navigation.place);
  const openArtifact = (id: string) => navigation.go(`artifacts/${id}`);
  const startPluginExample = async (id: string, prompt: string) => {
    try {
      const home = await client.fetchQuery({
        queryKey: keys.home(gatewayUrl, id),
        queryFn: () => openHome(gatewayUrl, id),
        staleTime: Number.POSITIVE_INFINITY,
      });
      useChatStore.getState().setDraft(home.id, prompt);
      navigation.go(id);
    } catch (error) {
      toast.error(messageOf(error));
    }
  };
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
    : root === 'group'
      ? (group?.title ?? '')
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
      return (
        <SettingsContent
          gatewayUrl={gatewayUrl}
          page={part ?? 'general'}
          thisMachineId={thisMachineId}
        />
      );
    if (skillsOpen)
      return (
        <SkillsPage
          gatewayUrl={gatewayUrl}
          skillName={part}
          onOpenSkill={(name) => navigation.go(name ? `skills/${name}` : 'skills')}
        />
      );
    if (pluginsOpen)
      return (
        <PluginsPage
          gatewayUrl={gatewayUrl}
          agents={agents}
          navigationEntryKey={navigation.entryKey}
          thisMachineId={thisMachineId}
          onStartExample={startPluginExample}
          plugin={part}
          onOpenPlugin={(id) => navigation.go(id ? `plugins/${id}` : 'plugins')}
        />
      );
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
    if (root === 'group')
      return group ? (
        <GroupConversation
          key={group.id}
          gatewayUrl={gatewayUrl}
          group={group}
          agents={agents}
          onOpenArtifact={openArtifact}
        />
      ) : (
        <p className="grid flex-1 place-items-center p-6 text-sm text-muted">This group is gone.</p>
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
      if (page === 'memories') return <MemoriesPage {...about} />;
      if (page === 'schedules') return <SchedulesPage {...about} />;
      if (page === 'plugins')
        return <AgentPluginsPage {...about} onManage={() => navigation.go('plugins')} />;
      if (page === 'skills')
        return (
          <AgentSkillsPage
            {...about}
            onManage={() => navigation.go('skills')}
            onOpenSkill={(name) => navigation.go(`skills/${name}`)}
          />
        );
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
        onOpenArtifact={openArtifact}
      />
    );
  };

  return (
    <Shell entering={entering}>
      <ToolbarItem placement="navigation">
        <HistoryButtons navigation={navigation} />
      </ToolbarItem>
      <Rail>
        <RailButton
          icon={House}
          label="Agents"
          current={!artifactsOpen && !pluginsOpen && !settingsOpen}
          onClick={() => navigation.go(selected?.id ?? agents[0]?.id ?? '')}
        />
        <RailButton
          icon={Shapes}
          label="Artifacts"
          current={artifactsOpen}
          onClick={() => navigation.go('artifacts')}
        />
        <RailButton
          icon={LayoutGridPlus}
          label="Customize"
          current={pluginsOpen}
          onClick={() => navigation.go('plugins')}
        />
        <div className="mt-auto">
          <RailButton
            icon={Settings2}
            label="Settings"
            shortcut={mac ? '⌘,' : 'Ctrl+,'}
            current={settingsOpen}
            onClick={() => navigation.go('settings/general')}
          />
        </div>
      </Rail>
      <Sidebar>
        <Pages place={{ view: settingsOpen ? 'settings' : pluginsOpen ? 'customize' : 'agents' }}>
          {settingsOpen ? (
            <SettingsNav
              page={part ?? 'general'}
              onGo={(page) => navigation.go(`settings/${page}`)}
            />
          ) : pluginsOpen ? (
            <CustomizeNav
              gatewayUrl={gatewayUrl}
              page={skillsOpen ? 'skills' : 'plugins'}
              pluginId={skillsOpen ? undefined : part}
              onGo={navigation.go}
            />
          ) : (
            <AgentList
              gatewayUrl={gatewayUrl}
              agents={agents}
              selectedId={selected?.id}
              openThreadId={openThreadId}
              configuring={configuring}
              openGroupId={groupId}
              onSelect={(id, threadId) => navigation.go(threadId ? `${id}/${threadId}` : id)}
              onConfigure={configure}
              onCreate={create}
              onOpenGroup={(id) => navigation.go(`group/${id}`)}
              onGroupClosed={() => navigation.go(agents[0]?.id ?? '')}
            />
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
      {selected && looking ? (
        <ConversationBrowser gatewayUrl={gatewayUrl} agent={selected} threadId={openThreadId} />
      ) : null}
      <Pages place={place}>
        <HistoryGestures
          back={navigation.back}
          forward={navigation.forward}
          canBack={navigation.canBack}
          canForward={navigation.canForward}
        >
          {content()}
        </HistoryGestures>
      </Pages>
    </Shell>
  );
}
