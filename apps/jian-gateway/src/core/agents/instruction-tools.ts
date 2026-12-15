import { z } from 'zod';
import { type RuntimeTool, toolInputSchema } from '../runtime/runtime-tools.js';
import { InvalidAgentError } from './agent.js';
import type { AgentRepository } from './ports.js';
import { AgentNotFoundError } from './read-agents.js';
import type { UpdateAgentUseCase } from './update-agent.js';

const read = z.strictObject({});
const update = z.strictObject({
  expectedVersion: z.number().int().positive().describe('Version returned by read_instructions.'),
  action: z.enum(['append', 'edit', 'replace', 'clear']),
  match: z.string().nullish().describe('For edit only, the exact unique passage to change.'),
  text: z
    .string()
    .nullish()
    .describe('New text. Use an empty string to delete a matched passage. Omit for clear.'),
});

function applyChange(current: string, { action, match, text }: z.infer<typeof update>) {
  // Models can populate every schema field. Only edit uses match to locate a passage.
  if (action === 'edit') {
    if (!match?.trim() || typeof text !== 'string')
      throw new InvalidAgentError('Provide the passage to match and its replacement text.');
    const at = current.indexOf(match);
    if (at < 0 || at !== current.lastIndexOf(match))
      throw new InvalidAgentError(
        'Match one exact passage. Read the instructions and include more context.',
      );
    return current.slice(0, at) + text + current.slice(at + match.length);
  }
  if (action === 'clear') {
    if (text?.trim()) throw new InvalidAgentError('Omit text when clearing instructions.');
    return '';
  }
  if (!text?.trim())
    throw new InvalidAgentError('Provide text, or use clear to remove all instructions.');
  return action === 'append' ? [current, text.trim()].filter(Boolean).join('\n\n') : text;
}

export function instructionTools(
  repository: Pick<AgentRepository, 'readInstructions'>,
  updateAgent: UpdateAgentUseCase,
  tenantId: string,
  id: string,
  signal?: AbortSignal,
): RuntimeTool[] {
  return [
    {
      spec: {
        name: 'read_instructions',
        description:
          'Read your saved Instructions from Edit agent and their version. Excludes role defaults, memories and system prompts.',
        inputSchema: toolInputSchema(read),
      },
      async execute(input) {
        if (!read.safeParse(input).success) return { error: 'This tool takes no arguments.' };
        signal?.throwIfAborted();
        try {
          return (
            (await repository.readInstructions(tenantId, id)) ?? { error: 'Agent unavailable.' }
          );
        } catch {
          signal?.throwIfAborted();
          return { error: 'Could not read your instructions.' };
        }
      },
    },
    {
      spec: {
        name: 'update_instructions',
        description:
          'Change your own Edit agent Instructions when the owner requests a lasting behavior change. Read first. Append a rule, edit one exact passage, replace the entire field, or clear it. Applies from the next turn.',
        inputSchema: toolInputSchema(update),
      },
      async execute(input) {
        const parsed = update.safeParse(input);
        if (!parsed.success)
          return { error: 'Check the action and use the version from read_instructions.' };
        const { expectedVersion } = parsed.data;
        try {
          signal?.throwIfAborted();
          const saved = await updateAgent.execute({
            tenantId,
            id,
            changes(current, version) {
              signal?.throwIfAborted();
              if (current.archived) throw new AgentNotFoundError();
              if (version !== expectedVersion)
                throw new InvalidAgentError(
                  'The agent changed. Call read_instructions and merge your change before retrying.',
                );
              const instructions = applyChange(current.instructions, parsed.data).trim();
              if (!instructions && parsed.data.action !== 'clear')
                throw new InvalidAgentError('Use clear to remove all instructions.');
              return { instructions };
            },
          });
          return {
            saved: true,
            version: expectedVersion + 1,
            characters: Array.from(saved.instructions).length,
          };
        } catch (error) {
          signal?.throwIfAborted();
          if (error instanceof InvalidAgentError || error instanceof AgentNotFoundError)
            return { error: error.message };
          return { error: 'Could not confirm the change. Call read_instructions before retrying.' };
        }
      },
    },
  ];
}
