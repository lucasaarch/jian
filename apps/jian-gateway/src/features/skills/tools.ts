/**
 * Discover and load the skills available to the current turn. Search returns
 * summaries, and the model explicitly loads a document before using its workflow.
 * Management tools share the persisted workspace and version checks with the HTTP API.
 */
import { z } from 'zod';
import { defineTool } from '#gateway/features/runtime/tools.js';
import { readWorkspaceSkill, workspaceGuidance } from '#gateway/features/workspace/files.js';
import {
  loadActiveSkill,
  manageSkill,
  searchableSkills,
  skillName,
  workspaceSkillAction,
} from './skills.js';

export function skillTools(names: ReadonlySet<string>) {
  return [
    defineTool(
      'search_skills',
      'Find available skills. Load a matching skill before following its workflow.',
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
          workspaceGuidance(scope).catch(() => ({ skills: [], skillsTruncated: true })),
        ]);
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
      'Load an available workspace or built-in skill by exact name.',
      z.strictObject({ name: skillName }),
      false,
      async (scope, { name }) => {
        const skill =
          (await loadActiveSkill(scope, name, names)) ?? (await readWorkspaceSkill(scope, name));
        return skill
          ? {
              name,
              description: skill.description,
              instructions: 'instructions' in skill ? skill.instructions : skill.markdown,
            }
          : { error: 'That skill is unavailable.' };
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
