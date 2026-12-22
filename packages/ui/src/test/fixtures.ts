import type { LibrarySkill, Profile } from '../lib/api';

/**
 * The synthetic agent and usage the unit tests render with. Fictional from end to end; nothing
 * here points at a real person, account or gateway.
 */

/** A fixed instant, so a test reads the same dates whenever it runs. */
const at = (minutesAgo: number) =>
  new Date(Date.UTC(2026, 8, 24, 12) - minutesAgo * 60_000).toISOString();

const profileBase = {
  avatar: null,
  model: { provider: 'openai' as const, modelId: 'unconfigured' },
  contextPolicy: {
    inputTokens: 32000,
    outputTokens: 4096,
    memoryTokens: 1500,
    historyTokens: 6000,
    toolResultTokens: 1500,
    maxSteps: 200,
    maxRunTokens: 500000,
  },
  allowShell: false,
  version: 3,
  createdAt: at(60 * 24 * 30),
  updatedAt: at(60 * 3),
};

export const profile: Profile = {
  ...profileBase,
  id: '5c52c291-4620-4829-aa8b-6adf08d8c833',
  name: 'Zero Two',
  instructions: 'You are Zero Two, the owner’s assistant. Be direct and warm.',
  identity: {
    role: 'Personal assistant',
    tone: 'Direct, warm, a little teasing',
    goals: ['Keep the day moving', 'Close loops without being asked twice'],
  },
};

const written = { version: 1, createdAt: at(60 * 24 * 7), updatedAt: at(60 * 24 * 7) };

/**
 * The installation's skill library, one of each way a skill gets there: copied from a
 * repository, written by the owner, written by the agent above, and written by an agent since
 * deleted, which is the one switched off.
 */
export const librarySkills: LibrarySkill[] = [
  {
    name: 'concise',
    description: 'Answer in the first sentence; every word earns its place.',
    instructions: 'Lead with the answer.',
    origin: {
      url: 'https://github.com/example/skills',
      ref: 'main',
      license: 'MIT',
      importedAt: at(60 * 24 * 7),
    },
    enabled: true,
    ...written,
    version: 3,
  },
  {
    name: 'standup-notes',
    description: 'Turn the day into three lines for the morning standup.',
    instructions: 'Yesterday, today, blockers.',
    enabled: true,
    ...written,
  },
  {
    name: 'trip-planning',
    description: 'Plan a trip: dates first, then stays, then the way between them.',
    instructions: 'Ask for the dates before anything else.',
    writtenBy: 'agent',
    authorProfileId: profile.id,
    enabled: true,
    ...written,
  },
  {
    name: 'invoice-check',
    description: 'Read an invoice and say what does not add up.',
    instructions: 'Sum the lines before trusting the total.',
    writtenBy: 'agent',
    authorProfileId: '0b9f6d0e-55a1-4c38-9a3e-7d1c2b3a4f50',
    enabled: false,
    ...written,
  },
];
