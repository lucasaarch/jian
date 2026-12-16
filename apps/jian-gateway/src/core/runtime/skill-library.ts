import type { LlmToolSpec } from '#gateway/core/llm/ports.js';
import type { RuntimeToolCall } from './run-progress.js';

export interface SkillLibrary {
  listSkills(tenantId: string): Promise<{ name: string; description: string }[]>;
  readSkill(tenantId: string, name: string): Promise<string | undefined>;
}

const term = { type: 'string', minLength: 1, maxLength: 100 };
export const skillTools: LlmToolSpec[] = [
  {
    name: 'search_skills',
    description: 'Find available skills by name or description. Use a short search term.',
    inputSchema: {
      type: 'object',
      properties: { query: term },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'load_skill',
    description: 'Read the instructions of a selected skill by its exact name.',
    inputSchema: {
      type: 'object',
      properties: { name: term },
      required: ['name'],
      additionalProperties: false,
    },
  },
];

export async function skillSession(store: SkillLibrary, tenantId: string) {
  if (!(await store.listSkills(tenantId)).length) return undefined;
  return async ({ toolName, input }: RuntimeToolCall) => {
    const args = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
    if (toolName === 'search_skills') {
      const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
      if (!query || query.length > 100)
        return { output: { error: 'Provide a short skill search query.' }, isError: true };
      const skills = await store.listSkills(tenantId);
      return {
        output: {
          matches: skills
            .filter(
              ({ name, description }) =>
                query === 'all' || `${name} ${description}`.toLowerCase().includes(query),
            )
            .slice(0, 8),
        },
      };
    }
    if (toolName === 'load_skill') {
      const name = typeof args.name === 'string' ? args.name : '';
      const instructions =
        name.length > 0 &&
        name.length <= 100 &&
        (await store.listSkills(tenantId)).some((skill) => skill.name === name)
          ? await store.readSkill(tenantId, name)
          : undefined;
      return instructions
        ? { output: { name, instructions } }
        : { output: { error: 'This skill is not available.' }, isError: true };
    }
    return undefined;
  };
}
