'use client';

import type { Memory } from '../../lib/api';
import type { SectionActions } from '../props';

/**
 * The memories whose key, text or pinned projects' names hold what was typed; all of them when
 * nothing was. The search is the page's only filter, so a project is found by its name in it.
 */
export function matchingMemories(
  memories: Memory[],
  query: string,
  projectNames: ReadonlyMap<string, string> = new Map(),
): Memory[] {
  const terms = query.trim().toLowerCase();
  if (!terms) return memories;

  return memories.filter((item) =>
    [item.key, item.content, ...(item.projectIds ?? []).map((id) => projectNames.get(id) ?? '')]
      .join(' ')
      .toLowerCase()
      .includes(terms),
  );
}

/** What forgetting a memory takes with it, said before it is done. */
export function forgetNote(memory: Memory): string {
  return `The agent stops reading this entry on its next runs${
    memory.links?.length ? ', and its links go with it' : ''
  }. This cannot be undone.`;
}

/**
 * What the owner can do to the agent's memories. A rewrite saves as a new version against the
 * one on screen, so an agent writing meanwhile is not overwritten; a link changes at once. Each
 * resolves false when it failed, after saying so.
 */
export function memoryActions(
  { api, mutate }: Pick<SectionActions, 'api' | 'mutate'>,
  profileId: string,
) {
  return {
    setProjects: (memory: Memory, projectIds: string[]) =>
      mutate(() => api.setMemoryProjects(profileId, memory.key, projectIds), 'Projects updated.'),
    unlink: (memory: Memory, key: string) =>
      mutate(() => api.unlinkMemories(profileId, memory.key, key), `Unlinked from ${key}.`),
    forget: (memory: Memory) => mutate(() => api.forget(profileId, memory.key), 'Memory deleted.'),
  };
}
