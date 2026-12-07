import type { Place } from '../components/shell/Pages';

/** Before an account's id in `plugins/…`, for an MCP server, so it is never a plugin's id. */
export const MCP_PREFIX = 'mcp:';

/** Where the app is: an agent, one of its conversations or its settings, or a place of the app's. */
export interface Where {
  root: 'agent' | 'artifacts' | 'group' | 'plugins' | 'settings' | 'skills';
  /** The agent's id. */
  agentId: string;
  /** A conversation, a page of the settings, an artifact, or a group. */
  part: string | undefined;
  folderId: string | undefined;
  /** A page of the agent's settings, apart from the first. */
  page: string | undefined;
}

/**
 * A place as it is written down: `agent`, `agent/thread`, `agent/settings/page`,
 * `artifacts/folder/id`, `settings/page`, `group/id`, `plugins`, `plugins/plugin`,
 * `plugins/mcp:account` (an MCP server), `skills`.
 */
export function whereOf(place: string): Where {
  const [root = '', part, inner] = place.split('/');
  if (root === 'artifacts' && part === 'folder')
    return { root, agentId: '', part: undefined, folderId: inner, page: undefined };
  if (
    root === 'artifacts' ||
    root === 'settings' ||
    root === 'group' ||
    root === 'plugins' ||
    root === 'skills'
  )
    return { root, agentId: '', part, folderId: undefined, page: undefined };
  const page = part === 'settings' ? inner : undefined;
  return { root: 'agent', agentId: root, part, folderId: undefined, page };
}

/** The identity that remounts page content when navigation changes its route. */
export function contentPlace(place: string, agentIds: string[]): Place {
  const { root, agentId, part } = whereOf(place);
  if (root === 'settings') {
    const page = part ?? 'general';
    return { view: `settings/${page}` };
  }
  if (root === 'group' || root === 'artifacts') return { view: place };
  if (root === 'plugins' || root === 'skills') return { view: root };
  // Of an agent that is not there any more, the first one is shown.
  const shown = agentIds.includes(agentId) ? place : (agentIds[0] ?? '');
  return { view: shown };
}
