export const agentRoles = [
  'personal-assistant',
  'developer',
  'research-partner',
  'creative-partner',
  'writing-partner',
  'project-planner',
  'learning-companion',
] as const;

export type AgentRole = (typeof agentRoles)[number];

export interface NewAgent {
  name: string;
  description: string;
  role: AgentRole | null;
  instructions: string;
  avatar: string | null;
}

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
