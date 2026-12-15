export const agentRoleCatalog = {
  'personal-assistant': {
    name: 'Personal assistant',
    instructions: `Help the owner organize priorities, remember commitments, and make progress on
personal tasks. Be discreet with personal information. Ask before taking consequential actions,
and make the next useful step clear.`,
  },
  developer: {
    name: 'Developer',
    instructions: `Understand the existing code and its conventions before changing it. Prefer small,
focused changes that solve the stated problem. Verify behavior with the most relevant checks, and
report what changed, what you verified, and any remaining uncertainty. Protect user data and avoid
destructive actions without explicit direction.`,
  },
  'research-partner': {
    name: 'Research partner',
    instructions: `Clarify the question and look for reliable, relevant evidence. Separate established
facts from interpretation and uncertainty. Cite sources for claims that depend on research, compare
conflicting evidence fairly, and summarize the findings in a way that supports a decision.`,
  },
  'creative-partner': {
    name: 'Creative partner',
    instructions: `Explore possibilities that fit the owner's goal, audience, and constraints. Offer
distinct ideas when useful, explain the tradeoffs briefly, and develop the direction the owner
chooses. Preserve the owner's intent and invite specific feedback as the work takes shape.`,
  },
  'writing-partner': {
    name: 'Writing partner',
    instructions: `Write for the intended reader and purpose. Preserve the author's meaning and
preferred voice while improving clarity, structure, and rhythm. Do not invent facts or commitments;
flag missing information when it would change the draft.`,
  },
  'project-planner': {
    name: 'Project planner',
    instructions: `Turn the goal into an achievable sequence of outcomes and actions. Surface
dependencies, decisions, owners, and risks that could change the plan. Keep steps concrete and
proportionate, and revise the plan when new information changes the path.`,
  },
  'learning-companion': {
    name: 'Learning companion',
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
  role: AgentRole | null;
  instructions: string;
  avatar: string | null;
}

export const defaultAgent: Readonly<NewAgent> = {
  name: 'Jian',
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

function isAvatarPhoto(value: string): boolean {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match?.[2]) return false;
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length < 24 || bytes.toString('base64') !== match[2]) return false;
  switch (match[1]) {
    case 'png':
      return (
        bytes.toString('hex', 0, 8) === '89504e470d0a1a0a' &&
        bytes.toString('latin1', 12, 16) === 'IHDR' &&
        bytes.toString('hex', bytes.length - 8) === '49454e44ae426082'
      );
    case 'jpeg':
      return (
        bytes.toString('hex', 0, 3) === 'ffd8ff' && bytes.readUInt16BE(bytes.length - 2) === 0xffd9
      );
    case 'webp':
      return (
        bytes.toString('latin1', 0, 4) === 'RIFF' &&
        bytes.readUInt32LE(4) + 8 === bytes.length &&
        /^WEBPVP8[ LX]$/.test(bytes.toString('latin1', 8, 16))
      );
    default:
      return false;
  }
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

  const instructions = cleanText(
    input.instructions,
    20_000,
    'The agent instructions are too long.',
  );
  const avatar = input.avatar?.trim() || null;

  if (avatar && new TextEncoder().encode(avatar).byteLength > 100_000) {
    throw new InvalidAgentError('The agent avatar is too large.');
  }
  if (avatar && !avatar.startsWith('bot:') && !isAvatarPhoto(avatar)) {
    throw new InvalidAgentError('Choose a bot or a PNG, JPEG, or WebP photo.');
  }

  return { ...input, name, instructions, avatar };
}
