import type { AgentSummary } from '@jian/protocol';
import { githubPullFromPlace, whereOf } from '../../lib/places';

/** The single page kind currently shown in the content column. */
export type AppRoute =
  | { kind: 'github'; pull: ReturnType<typeof githubPullFromPlace> }
  | { kind: 'settings'; page: string }
  | { kind: 'artifacts'; id?: string; folderId?: string }
  | { kind: 'plugins'; pluginId?: string }
  | { kind: 'skills'; skillName?: string }
  | { kind: 'group'; id?: string }
  | {
      kind: 'agent';
      agent?: AgentSummary;
      configuring: boolean;
      settingsPage?: string;
      threadId?: string;
    };

/** Turns the app's internal place into one exhaustive route, with its page-specific parameters. */
export function resolveAppRoute(place: string, agents: AgentSummary[]): AppRoute {
  const { root, agentId, part, folderId, page } = whereOf(place);
  if (root === 'github') return { kind: 'github', pull: githubPullFromPlace(part) };
  if (root === 'settings') return { kind: 'settings', page: part ?? 'general' };
  if (root === 'artifacts') return { kind: 'artifacts', id: part, folderId };
  if (root === 'plugins') return { kind: 'plugins', pluginId: part };
  if (root === 'skills') return { kind: 'skills', skillName: part };
  if (root === 'group') return { kind: 'group', id: part };

  const found = agents.find(({ id }) => id === agentId);
  const configuring = found !== undefined && part === 'settings';
  return {
    kind: 'agent',
    agent: found ?? agents[0],
    configuring,
    settingsPage: page,
    threadId: found && !configuring ? part : undefined,
  };
}
