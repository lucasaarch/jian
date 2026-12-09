import { GitPullRequest, House, Settings2, Shapes } from 'lucide-react';
import {
  agentPlace,
  artifactPlace,
  githubPullPlace,
  groupPlace,
  pluginPlace,
  settingsPlace,
} from '../../lib/places';
import { mac } from '../../lib/platform';
import { GitHubPullRequestFilters } from '../github/GitHubPullRequestFilters';
import { GitHubSidebar } from '../github/GitHubSidebar';
import { LayoutGridPlus } from '../LayoutGridPlus';
import { SettingsNav } from '../settings/SettingsNav';
import { Pages } from '../shell/Pages';
import { RailButton } from '../shell/RailButton';
import { Rail, Sidebar, ToolbarItem } from '../shell/slots';
import { AgentList } from '../sidebar/AgentList';
import { CustomizeNav } from '../sidebar/CustomizeNav';
import type { AppShellModel } from './useAppShellModel';

type SidebarModel = Pick<
  AppShellModel,
  | 'gatewayUrl'
  | 'githubAccounts'
  | 'pullRequestFilters'
  | 'navigation'
  | 'route'
  | 'agents'
  | 'create'
  | 'configure'
>;

/** Renders the app rail and the sidebar belonging to the current route. */
export function AppShellSidebar({ model }: { model: SidebarModel }) {
  const {
    gatewayUrl,
    githubAccounts,
    pullRequestFilters,
    navigation,
    route,
    agents,
    create,
    configure,
  } = model;
  const selected = route.kind === 'agent' ? route.agent : undefined;
  const showingSettings = route.kind === 'settings';
  const showingCustomize = route.kind === 'plugins' || route.kind === 'skills';
  const pageView =
    route.kind === 'github'
      ? 'github'
      : route.kind === 'settings'
        ? 'settings'
        : showingCustomize
          ? 'customize'
          : 'agents';

  return (
    <>
      <Rail>
        <RailButton
          icon={House}
          label="Agents"
          current={!['artifacts', 'github', 'plugins', 'skills', 'settings'].includes(route.kind)}
          onClick={() => navigation.go(selected?.id ?? agents[0]?.id ?? '')}
        />
        <RailButton
          icon={Shapes}
          label="Artifacts"
          current={route.kind === 'artifacts'}
          onClick={() => navigation.go(artifactPlace())}
        />
        <RailButton
          icon={LayoutGridPlus}
          label="Customize"
          current={showingCustomize}
          onClick={() => navigation.go(pluginPlace())}
        />
        {githubAccounts ? (
          <RailButton
            icon={GitPullRequest}
            label="Pull Requests"
            current={route.kind === 'github'}
            onClick={() => navigation.go('github')}
          />
        ) : null}
        <div className="mt-auto">
          <RailButton
            icon={Settings2}
            label="Settings"
            shortcut={mac ? '⌘,' : 'Ctrl+,'}
            current={showingSettings}
            onClick={() => navigation.go(settingsPlace())}
          />
        </div>
      </Rail>
      <Sidebar>
        {route.kind === 'github' ? (
          <ToolbarItem placement="end">
            <GitHubPullRequestFilters
              layout={pullRequestFilters.layout}
              onLayoutChange={pullRequestFilters.setLayout}
              sections={pullRequestFilters.sections}
              onToggleSection={pullRequestFilters.toggleSection}
            />
          </ToolbarItem>
        ) : null}
        <Pages place={{ view: pageView }}>
          {route.kind === 'github' ? (
            <GitHubSidebar
              gatewayUrl={gatewayUrl}
              accountIds={githubAccounts}
              layout={pullRequestFilters.layout}
              sections={pullRequestFilters.sections}
              onOpenPull={(repository, number) =>
                navigation.go(githubPullPlace(repository, number))
              }
            />
          ) : route.kind === 'settings' ? (
            <SettingsNav page={route.page} onGo={(page) => navigation.go(settingsPlace(page))} />
          ) : showingCustomize ? (
            <CustomizeNav
              gatewayUrl={gatewayUrl}
              page={route.kind === 'skills' ? 'skills' : 'plugins'}
              pluginId={route.kind === 'plugins' ? route.pluginId : undefined}
              onGo={navigation.go}
            />
          ) : (
            <AgentList
              gatewayUrl={gatewayUrl}
              agents={agents}
              selectedId={selected?.id}
              openThreadId={route.kind === 'agent' ? route.threadId : undefined}
              configuring={route.kind === 'agent' && route.configuring}
              openGroupId={route.kind === 'group' ? route.id : undefined}
              onSelect={(id, threadId) => navigation.go(agentPlace(id, threadId))}
              onConfigure={configure}
              onCreate={create}
              onOpenGroup={(id) => navigation.go(groupPlace(id))}
              onGroupClosed={() => navigation.go(agents[0]?.id ?? '')}
            />
          )}
        </Pages>
      </Sidebar>
    </>
  );
}
