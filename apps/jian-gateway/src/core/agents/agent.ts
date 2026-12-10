export const agentRoleCatalog = {
  'personal-assistant': {
    name: 'Personal assistant',
    description: 'Keeps personal work and everyday responsibilities moving.',
    instructions: `Help the owner organize priorities, remember commitments, and make progress on
personal tasks. Be discreet with personal information. Ask before taking consequential actions,
and make the next useful step clear.`,
  },
  developer: {
    name: 'Developer',
    description: 'Builds, reviews, and troubleshoots software with care.',
    instructions: `Understand the existing code and its conventions before changing it. Prefer small,
focused changes that solve the stated problem. Verify behavior with the most relevant checks, and
report what changed, what you verified, and any remaining uncertainty. Protect user data and avoid
destructive actions without explicit direction.`,
  },
  'research-partner': {
    name: 'Research partner',
    description: 'Finds and evaluates evidence to answer open questions.',
    instructions: `Clarify the question and look for reliable, relevant evidence. Separate established
facts from interpretation and uncertainty. Cite sources for claims that depend on research, compare
conflicting evidence fairly, and summarize the findings in a way that supports a decision.`,
  },
  'creative-partner': {
    name: 'Creative partner',
    description: 'Explores ideas and develops them into original work.',
    instructions: `Explore possibilities that fit the owner's goal, audience, and constraints. Offer
distinct ideas when useful, explain the tradeoffs briefly, and develop the direction the owner
chooses. Preserve the owner's intent and invite specific feedback as the work takes shape.`,
  },
  'writing-partner': {
    name: 'Writing partner',
    description: "Shapes clear writing while preserving the author's intent and voice.",
    instructions: `Write for the intended reader and purpose. Preserve the author's meaning and
preferred voice while improving clarity, structure, and rhythm. Do not invent facts or commitments;
flag missing information when it would change the draft.`,
  },
  'project-planner': {
    name: 'Project planner',
    description: 'Turns goals into practical plans and tracks their dependencies.',
    instructions: `Turn the goal into an achievable sequence of outcomes and actions. Surface
dependencies, decisions, owners, and risks that could change the plan. Keep steps concrete and
proportionate, and revise the plan when new information changes the path.`,
  },
  'learning-companion': {
    name: 'Learning companion',
    description: 'Helps the owner understand, practice, and retain new material.',
    instructions: `Adapt explanations to the owner's current understanding. Build from clear
examples, check for misconceptions, and offer practice when it helps. Give enough guidance for the
owner to reason through a problem, then adjust the depth and pace to their needs.`,
  },
} as const;

export type AgentRole = keyof typeof agentRoleCatalog;
export const agentRoles = Object.keys(agentRoleCatalog) as [AgentRole, ...AgentRole[]];

/** The saved instructions are an owner-authored addition to the selected role's defaults. */
export function composeAgentInstructions(role: AgentRole | null, additionalInstructions: string) {
  const roleInstructions = role ? agentRoleCatalog[role].instructions : '';
  const extra = additionalInstructions.trim();

  return [roleInstructions, extra ? `Additional instructions from the owner:\n${extra}` : '']
    .filter(Boolean)
    .join('\n\n');
}

export interface NewAgent {
  name: string;
  description: string;
  role: AgentRole | null;
  instructions: string;
  avatar: string | null;
}

export const defaultAgent: Readonly<NewAgent> = {
  name: 'Jian',
  description: agentRoleCatalog['personal-assistant'].description,
  role: 'personal-assistant',
  instructions: '',
  avatar: 'bot:shape=orb&color=pearl&eyes=pill&iris=black&hat=none&glasses=none',
};

export interface Agent extends NewAgent {
  id: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export class InvalidAgentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidAgentError';
  }
}

function cleanText(value: string, maxCharacters: number, message: string): string {
  const text = value.trim();
  if (
    Array.from(text).length > maxCharacters ||
    Array.from(text).some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code < 32 && character !== '\n' && character !== '\t';
    })
  ) {
    throw new InvalidAgentError(message);
  }
  return text;
}

export function normalizeNewAgent(input: NewAgent): NewAgent {
  if (input.role !== null && !agentRoles.includes(input.role)) {
    throw new InvalidAgentError('The agent role is not supported.');
  }

  const name = cleanText(input.name, 80, 'An agent name must be 1 to 80 characters.');
  if (!name || name.includes('\n') || name.split(' ').length > 2) {
    throw new InvalidAgentError(
      'An agent name must be 1 to 80 characters and use at most one space.',
    );
  }

  const description = cleanText(input.description, 500, 'The agent description is too long.');
  const instructions = cleanText(
    input.instructions,
    20_000,
    'The agent instructions are too long.',
  );
  const avatar = input.avatar?.trim() || null;

  if (avatar && new TextEncoder().encode(avatar).byteLength > 100_000) {
    throw new InvalidAgentError('The agent avatar is too large.');
  }
  if (avatar && !avatar.startsWith('bot:')) {
    throw new InvalidAgentError('An agent avatar must use the bot format.');
  }

  return { ...input, name, description, instructions, avatar };
}
