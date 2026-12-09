import { artifactFolderPlace, pluginPlace, skillPagePlace } from '../../lib/places';
import { ArtifactStage } from '../artifacts/ArtifactStage';
import { ArtifactsPage } from '../artifacts/ArtifactsPage';
import { Button } from '../Button';
import { AgentHome } from '../chat/AgentHome';
import { GroupConversation } from '../chat/GroupConversation';
import { GitHubPage } from '../github/GitHubPage';
import { PluginsPage } from '../plugins/PluginsPage';
import { AgentPage } from '../settings/AgentPage';
import { AgentPluginsPage } from '../settings/AgentPluginsPage';
import { AgentSkillsPage } from '../settings/AgentSkillsPage';
import { MemoriesPage } from '../settings/MemoriesPage';
import { SchedulesPage } from '../settings/SchedulesPage';
import { SettingsContent } from '../settings/Settings';
import { SkillsPage } from '../settings/SkillsPage';
import type { AppShellModel } from './useAppShellModel';

type PageModel = Pick<
  AppShellModel,
  | 'gatewayUrl'
  | 'agents'
  | 'navigation'
  | 'route'
  | 'group'
  | 'thisMachineId'
  | 'artifactListPlace'
  | 'create'
  | 'configure'
  | 'openThread'
  | 'openArtifact'
  | 'startPluginExample'
>;

/** Renders the content route selected by the app shell's current place. */
export function AppShellPage({ model, entering }: { model: PageModel; entering: boolean }) {
  const {
    gatewayUrl,
    agents,
    navigation,
    route,
    group,
    thisMachineId,
    artifactListPlace,
    create,
    configure,
    openThread,
    openArtifact,
    startPluginExample,
  } = model;

  switch (route.kind) {
    case 'github':
      return (
        <GitHubPage
          gatewayUrl={gatewayUrl}
          pull={route.pull}
          onBack={() => navigation.go('github')}
        />
      );
    case 'settings':
      return (
        <SettingsContent gatewayUrl={gatewayUrl} page={route.page} thisMachineId={thisMachineId} />
      );
    case 'skills':
      return (
        <SkillsPage
          gatewayUrl={gatewayUrl}
          skillName={route.skillName}
          onOpenSkill={(name) => navigation.go(skillPagePlace(name))}
        />
      );
    case 'plugins':
      return (
        <PluginsPage
          gatewayUrl={gatewayUrl}
          agents={agents}
          navigationEntryKey={navigation.entryKey}
          thisMachineId={thisMachineId}
          onStartExample={startPluginExample}
          plugin={route.pluginId}
          onOpenPlugin={(id) => navigation.go(pluginPlace(id))}
        />
      );
    case 'artifacts':
      return route.id ? (
        <ArtifactStage
          gatewayUrl={gatewayUrl}
          id={route.id}
          onOpen={openArtifact}
          onClose={() => navigation.go(artifactListPlace)}
        />
      ) : (
        <ArtifactsPage
          gatewayUrl={gatewayUrl}
          folderId={route.folderId}
          onOpen={openArtifact}
          onOpenFolder={(id) => navigation.go(artifactFolderPlace(id))}
        />
      );
    case 'group':
      return group ? (
        <GroupConversation
          gatewayUrl={gatewayUrl}
          group={group}
          agents={agents}
          onOpenArtifact={openArtifact}
        />
      ) : (
        <GoneGroup />
      );
    case 'agent': {
      const agent = route.agent;
      if (!agent) return <NoAgents onCreate={create} />;
      if (route.configuring) {
        const about = {
          gatewayUrl,
          agent,
          onBack: () => configure(agent.id),
        };
        if (route.settingsPage === 'memories') return <MemoriesPage {...about} />;
        if (route.settingsPage === 'schedules') return <SchedulesPage {...about} />;
        if (route.settingsPage === 'plugins')
          return <AgentPluginsPage {...about} onManage={() => navigation.go(pluginPlace())} />;
        if (route.settingsPage === 'skills')
          return (
            <AgentSkillsPage
              {...about}
              onManage={() => navigation.go(skillPagePlace())}
              onOpenSkill={(name) => navigation.go(skillPagePlace(name))}
            />
          );
        return (
          <AgentPage
            gatewayUrl={gatewayUrl}
            agent={agent}
            onGo={(to) => configure(agent.id, to)}
            onArchived={() => navigation.go(agents.find(({ id }) => id !== agent.id)?.id ?? '')}
          />
        );
      }
      return (
        <AgentHome
          gatewayUrl={gatewayUrl}
          agent={agent}
          threadId={route.threadId}
          entering={entering}
          onOpenThread={openThread}
          onOpenArtifact={openArtifact}
        />
      );
    }
  }
}

function GoneGroup() {
  return (
    <p className="grid flex-1 place-items-center p-6 text-sm text-muted">This group is gone.</p>
  );
}

function NoAgents({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="grid flex-1 place-items-center p-6">
      <div className="grid justify-items-center gap-4 text-center">
        <p className="text-sm text-muted">There is nobody here.</p>
        <Button type="button" onClick={onCreate}>
          Make an agent
        </Button>
      </div>
    </div>
  );
}
