import type { Place } from '../components/shell/Pages';

/** Where the app is: an agent, one of its conversations or its settings, or a place of the app's. */
export interface Where {
  root: 'agent' | 'artifacts' | 'settings';
  /** The agent's id. */
  agentId: string;
  /** A conversation, a page of the settings, or an artifact. */
  part: string | undefined;
  folderId: string | undefined;
  /** A page of the agent's settings, apart from the first. */
  page: string | undefined;
}

/**
 * A place as it is written down: `agent`, `agent/thread`, `agent/settings/page`,
 * `artifacts/folder/id`, `settings/page`.
 */
export function whereOf(place: string): Where {
  const [root = '', part, inner] = place.split('/');
  if (root === 'artifacts' && part === 'folder')
    return { root, agentId: '', part: undefined, folderId: inner, page: undefined };
  if (root === 'artifacts' || root === 'settings')
    return { root, agentId: '', part, folderId: undefined, page: undefined };
  const page = part === 'settings' ? inner : undefined;
  return { root: 'agent', agentId: root, part, folderId: undefined, page };
}

const pages = ['general', 'providers', 'skills', 'machines'];

/** How the places of the content stand to each other, as they do in the sidebar. */
export function contentPlace(place: string, agentIds: string[]): Place {
  const { root, agentId, part, folderId, page: inner } = whereOf(place);
  if (root === 'settings') {
    const page = part ?? 'general';
    return { view: `settings/${page}`, depth: 4, order: pages.indexOf(page) };
  }
  if (root === 'artifacts')
    return {
      view: place,
      depth: folderId ? 2 : part ? 3 : 1,
      order: agentIds.length,
    };
  // Of an agent that is not there any more, the first one is shown.
  const at = Math.max(0, agentIds.indexOf(agentId));
  const shown = agentIds.includes(agentId) ? place : (agentIds[0] ?? '');
  return { view: shown, depth: part && shown === place ? (inner ? 3 : 2) : 1, order: at };
}
