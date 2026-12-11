import type { CreateAgentData } from '@jian/protocol';

/** The gateway applies the selected role’s defaults alongside the agent’s instructions. */
export const agentRoles = [
  {
    id: 'personal-assistant',
    name: 'Personal assistant',
    summary: 'A little more room in your day.',
  },
  {
    id: 'developer',
    name: 'Developer',
    summary: 'From an idea or a bug to working software.',
  },
  {
    id: 'research-partner',
    name: 'Research partner',
    summary: 'From open questions to clear understanding.',
  },
  {
    id: 'creative-partner',
    name: 'Creative partner',
    summary: 'Good ideas, made into something.',
  },
  {
    id: 'writing-partner',
    name: 'Writing partner',
    summary: 'Your voice, with a clearer way to say it.',
  },
  {
    id: 'project-planner',
    name: 'Project planner',
    summary: 'Turn a goal into a plan you can follow.',
  },
  {
    id: 'learning-companion',
    name: 'Learning companion',
    summary: 'Build understanding, one good question at a time.',
  },
] as const satisfies readonly {
  id: NonNullable<CreateAgentData['body']['role']>;
  name: string;
  summary: string;
}[];

export type AgentRoleId = (typeof agentRoles)[number]['id'];
