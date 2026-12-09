import type { AgentSummary } from '@jian/protocol';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useHostRuns } from '../../hooks/useHostRuns';
import { useNavigation } from '../../hooks/useNavigation';
import { pluginAccountsQuery } from '../../hooks/usePlugins';
import { useThisMachine } from '../../hooks/useThisMachine';
import { useActivity, useLiveThreads, useLooking, useNotices } from '../../hooks/useThreads';
import { agentPlace, agentSettingsPlace, artifactPlace, contentPlace } from '../../lib/places';
import { usePreparePullRequestInbox } from '../github/pullRequestInbox';
import { usePullRequestFilters } from '../github/usePullRequestFilters';
import type { AgentPart } from '../settings/AgentPage';
import { resolveAppRoute } from './appRoute';
import { useInspectorHistory } from './useInspectorHistory';
import { useSettingsShortcut } from './useSettingsShortcut';
import { useStartPluginExample } from './useStartPluginExample';

export interface AppShellModelInput {
  gatewayUrl: string;
  agents: AgentSummary[];
  initialPlace?: string;
  onCreateAgent: (place: string) => void;
}

/** Coordinates route-focused hooks and exposes the data needed by the shell's view components. */
export function useAppShellModel({
  gatewayUrl,
  agents,
  initialPlace,
  onCreateAgent,
}: AppShellModelInput) {
  const navigation = useNavigation<string>(initialPlace ?? agents[0]?.id ?? '');
  const route = resolveAppRoute(navigation.place, agents);
  const pullRequestFilters = usePullRequestFilters();
  const thisMachineId = useThisMachine(gatewayUrl);
  const startPluginExample = useStartPluginExample(gatewayUrl, navigation.go);
  useInspectorHistory(navigation.entryKey);
  useSettingsShortcut(navigation.go);

  useLiveThreads(gatewayUrl);
  useHostRuns(gatewayUrl);
  useNotices(gatewayUrl, navigation.go);
  useLooking(
    gatewayUrl,
    route.kind === 'agent' && !route.configuring ? route.agent?.id : undefined,
    route.kind === 'group' ? route.id : route.kind === 'agent' ? route.threadId : undefined,
  );

  const { data: pluginAccounts } = useQuery(pluginAccountsQuery(gatewayUrl));
  const githubAccounts = (pluginAccounts ?? [])
    .filter((account) => account.plugin === 'github' && account.state === 'active')
    .map((account) => account.id)
    .sort()
    .join(',');
  usePreparePullRequestInbox(gatewayUrl, githubAccounts, pullRequestFilters.sections);
  const activity = useActivity(gatewayUrl);
  const group =
    route.kind === 'group' ? activity?.threads.find(({ id }) => id === route.id) : undefined;
  const groupTitle = route.kind === 'group' ? group?.title : undefined;
  const threadTitle =
    route.kind === 'agent' && route.threadId
      ? activity?.threads.find(({ id }) => id === route.threadId)?.title
      : undefined;
  const title = titleOfRoute(route, groupTitle, threadTitle);

  const [artifactListPlace, setArtifactListPlace] = useState('artifacts');
  if (!(route.kind === 'artifacts' && route.id) && artifactListPlace !== navigation.place)
    setArtifactListPlace(navigation.place);

  const create = () => onCreateAgent(navigation.place);
  const configure = (id: string, to?: AgentPart) => navigation.go(agentSettingsPlace(id, to));
  const openThread = (id: string) => {
    if (route.kind === 'agent' && route.agent) navigation.go(agentPlace(route.agent.id, id));
  };
  const openArtifact = (id: string) => navigation.go(artifactPlace(id));

  return {
    gatewayUrl,
    agents,
    navigation,
    route,
    group,
    githubAccounts,
    pullRequestFilters,
    thisMachineId,
    artifactListPlace,
    title,
    place: contentPlace(
      navigation.place,
      agents.map(({ id }) => id),
    ),
    create,
    configure,
    openThread,
    openArtifact,
    startPluginExample,
  };
}

function titleOfRoute(
  route: ReturnType<typeof resolveAppRoute>,
  groupTitle: string | null | undefined,
  threadTitle: string | null | undefined,
) {
  switch (route.kind) {
    case 'settings':
      return 'Settings';
    case 'github':
    case 'artifacts':
    case 'plugins':
    case 'skills':
      return '';
    case 'group':
      return groupTitle ?? '';
    case 'agent':
      if (!route.agent) return '';
      if (route.configuring) return `${route.agent.name} › Settings`;
      return route.threadId
        ? `${route.agent.name} › ${threadTitle || 'Untitled'}`
        : route.agent.name;
  }
}

export type AppShellModel = ReturnType<typeof useAppShellModel>;
