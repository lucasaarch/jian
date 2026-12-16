/** Manage the same Instructions field displayed in Edit Agent. Mutations lock the profile row. */
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '#gateway/database/default.js';
import { recordGatewayChange } from '#gateway/features/events/changes.js';
import { defineTool } from '#gateway/features/runtime/tools.js';
import { agents } from '#gateway/schema.js';
import { InvalidAgentError, normalizeNewAgent } from './profile.js';

const update = z.strictObject({
  expectedVersion: z.number().int().positive(),
  action: z.enum(['append', 'edit', 'replace', 'clear']),
  match: z.string().max(20_000).nullish(),
  text: z.string().max(20_000).nullish(),
});

function applyChange(current: string, { action, match, text }: z.infer<typeof update>) {
  if (action === 'clear') return '';
  if (action === 'edit') {
    if (!match?.trim() || typeof text !== 'string')
      throw new InvalidAgentError('Provide the exact passage and replacement text.');
    const at = current.indexOf(match);
    if (at < 0 || at !== current.lastIndexOf(match))
      throw new InvalidAgentError('Match one exact passage from the current instructions.');
    return current.slice(0, at) + text + current.slice(at + match.length);
  }
  if (!text?.trim())
    throw new InvalidAgentError('Provide text, or use clear to remove the instructions.');
  return action === 'append' ? [current, text.trim()].filter(Boolean).join('\n\n') : text;
}

export const instructionTools = [
  defineTool(
    'read_instructions',
    'Read the Instructions saved in Edit Agent and their current version.',
    z.strictObject({}),
    false,
    async ({ tenantId, agentId }) => {
      const [agent] = await db
        .select({ instructions: agents.instructions, version: agents.instructionsVersion })
        .from(agents)
        .where(and(eq(agents.tenantId, tenantId), eq(agents.id, agentId)));
      return agent ?? { error: 'Agent not found.' };
    },
  ),
  defineTool(
    'update_instructions',
    'Update your own saved Instructions when the user requests a lasting behavior change. Read the version first. Changes apply on the next turn.',
    update,
    true,
    async ({ tenantId, agentId, signal }, input) =>
      db.transaction(async (tx) => {
        const scope = and(eq(agents.tenantId, tenantId), eq(agents.id, agentId));
        const [profile] = await tx.select().from(agents).where(scope).for('update');
        signal.throwIfAborted();
        if (!profile || profile.archivedAt) return { error: 'Agent unavailable.' };
        if (profile.instructionsVersion !== input.expectedVersion)
          return { error: 'The instructions changed. Read the current version and try again.' };
        let instructions: string;
        try {
          instructions = normalizeNewAgent({
            ...profile,
            instructions: applyChange(profile.instructions, input),
          }).instructions;
        } catch (error) {
          if (error instanceof InvalidAgentError) return { error: error.message };
          throw error;
        }
        const version = profile.instructionsVersion + Number(instructions !== profile.instructions);
        await tx
          .update(agents)
          .set({ instructions, instructionsVersion: version, updatedAt: new Date() })
          .where(scope);
        await recordGatewayChange(tx, tenantId, {
          resource: 'agents',
          action: 'updated',
          id: agentId,
        });
        return { saved: true, version, characters: Array.from(instructions).length };
      }),
  ),
];
