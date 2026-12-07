import type { Place } from '../components/shell/Pages';

/** Before an account's id in `plugins/…`, for an MCP server, so it is never a plugin's id. */
export const MCP_PREFIX = 'mcp:';
/** A marketplace detail page, encoded as one segment of `plugins/…`. */
export const MARKETPLACE_PREFIX = 'marketplace:';
/** A plugin preview from a marketplace, encoded as one segment of `plugins/…`. */
export const MARKETPLACE_PLUGIN_PREFIX = 'marketplace-plugin:';
/** A marketplace plugin as installed, even if its source is no longer listed. */
export const PLUGIN_INSTALL_PREFIX = 'install:';

const PLUGIN_SKILL_PREFIX = 'plugin:';

export const pluginSkillPlace = (installId: string, name: string) =>
  `${PLUGIN_SKILL_PREFIX}${encodeURIComponent(JSON.stringify([installId, name]))}`;

export const pluginSkillFromPlace = (place: string | undefined) => {
  if (!place?.startsWith(PLUGIN_SKILL_PREFIX)) return null;
  try {
    const value: unknown = JSON.parse(decodeURIComponent(place.slice(PLUGIN_SKILL_PREFIX.length)));
    return Array.isArray(value) && typeof value[0] === 'string' && typeof value[1] === 'string'
      ? { installId: value[0], name: value[1] }
      : null;
  } catch {
    return null;
  }
};

export const marketplacePluginPlace = (marketplaceId: string, pluginName: string) =>
  `${MARKETPLACE_PLUGIN_PREFIX}${encodeURIComponent(JSON.stringify([marketplaceId, pluginName]))}`;

export const marketplacePluginFromPlace = (place: string | null | undefined) => {
  if (!place?.startsWith(MARKETPLACE_PLUGIN_PREFIX)) return null;
  try {
    const value: unknown = JSON.parse(
      decodeURIComponent(place.slice(MARKETPLACE_PLUGIN_PREFIX.length)),
    );
    return Array.isArray(value) && typeof value[0] === 'string' && typeof value[1] === 'string'
      ? { marketplaceId: value[0], pluginName: value[1] }
      : null;
  } catch {
    return null;
  }
};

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
 * `plugins/mcp:account` (an MCP server), `plugins/marketplace:id`,
 * `plugins/marketplace-plugin:encoded-id`, `skills`, `skills/name`.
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
