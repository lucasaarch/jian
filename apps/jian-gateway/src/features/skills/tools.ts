/**
 * Discover and load the skills available to the current turn. Search returns
 * summaries, and the model explicitly loads a document before using its workflow.
 * Management tools share the persisted workspace and version checks with the HTTP API.
 */
import { z } from 'zod';
import { fitsToolResultLimit } from '#gateway/features/runtime/tool-output.js';
import { defineTool } from '#gateway/features/runtime/tools.js';
import { readWorkspaceSkill, workspaceGuidance } from '#gateway/features/workspace/files.js';
import { availableBuiltinSkills } from './builtins.js';
import { resolveLoadedSkills } from './loaded.js';
import {
  loadActiveSkill,
  manageSkill,
  searchableSkills,
  skillName,
  workspaceSkillAction,
} from './skills.js';

export function skillTools(names: ReadonlySet<string>) {
  // Built-ins are already in the system instructions; only workspace documents need pinning.
  const loadedThisSegment = new Set(availableBuiltinSkills(names).map(({ name }) => name));
  const loading = new Map<string, Promise<unknown>>();
  return [
    defineTool(
      'search_skills',
      'Find available skills. Results marked loaded are already in your instructions; reuse them and do not load them again.',
      z.strictObject({
        query: z.string().trim().min(1).max(200),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(50).default(15),
      }),
      false,
      async (scope, { query, offset, limit }) => {
        const words = query.toLowerCase().split(/\s+/);
        const [stored, workspace] = await Promise.all([
          searchableSkills(scope, names),
          workspaceGuidance(scope).catch(() => ({
            instructions: '',
            skills: [],
            skillsTruncated: true,
          })),
        ]);
        const loaded = await resolveLoadedSkills(scope, names, workspace);
        const skills = Array.from(
          new Map(
            [...stored, ...workspace.skills].map(({ name, description }) => [
              name,
              { name, description },
            ]),
          ).values(),
        );
        const matches = skills
          .map(({ name, description }) => ({
            name,
            description,
            score: words.filter((word) => `${name} ${description}`.toLowerCase().includes(word))
              .length,
          }))
          .filter(({ score }) => score > 0 || query.trim().toLowerCase() === 'all')
          .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

        return {
          skills: matches.slice(offset, offset + limit).map(({ name, description }) => ({
            name,
            description,
            loaded: loaded.names.has(name) || loadedThisSegment.has(name),
          })),
          totalMatches: matches.length,
          offset,
          scanTruncated: workspace.skillsTruncated,
          ...(offset + limit < matches.length ? { nextOffset: offset + limit } : {}),
        };
      },
    ),
    defineTool(
      'load_skill',
      'Load an available skill by exact name only when it is not already marked loaded or included in your instructions.',
      z.strictObject({ name: skillName }),
      false,
      async (scope, { name }) => {
        if (loadedThisSegment.has(name)) return alreadyLoaded(name);
        const existing = loading.get(name);
        if (existing) {
          const result = await existing;
          return loadedThisSegment.has(name) ? alreadyLoaded(name) : result;
        }

        const request = (async () => {
          const stored = await loadActiveSkill(scope, name, names);
          const guidance = stored ? undefined : await workspaceGuidance(scope);
          const skill = stored ?? (await readWorkspaceSkill(scope, name, guidance));
          if (!skill) return { error: 'That skill is unavailable.' };

          const loaded = await resolveLoadedSkills(scope, names, guidance);
          if (loaded.names.has(name)) {
            loadedThisSegment.add(name);
            return alreadyLoaded(name);
          }
          const result = {
            name,
            description: skill.description,
            instructions: 'instructions' in skill ? skill.instructions : skill.markdown,
          };
          if (!fitsToolResultLimit(result))
            return {
              error: 'This skill exceeds the tool result size limit and could not be loaded.',
            };
          loadedThisSegment.add(name);
          return result;
        })();
        loading.set(name, request);
        try {
          return await request;
        } finally {
          loading.delete(name);
        }
      },
    ),
    defineTool(
      'workspace_skills',
      'Validate and manage workspace SKILL.md documents. Read the current version before making changes.',
      workspaceSkillAction,
      ({ action }) => !['list', 'read', 'history', 'validate'].includes(action),
      (scope, input) => manageSkill(scope, input),
    ),
  ];
}

function alreadyLoaded(name: string) {
  return {
    name,
    loaded: true,
    note: 'Already loaded in this conversation: its instructions are in the system context or above in this turn. Follow them; there is nothing to load.',
  };
}
