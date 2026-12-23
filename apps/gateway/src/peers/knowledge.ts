import { memoryKeySchema, type Run, skillNameSchema } from '@jian/contracts';
import { type ToolSet, tool } from 'ai';
import { z } from 'zod';
import { GatewayError } from '../core/errors.js';
import type { MemoryWriter } from '../memories/port.js';
import { findPeerSession } from '../sessions/repository.js';
import type { SkillLibrary } from '../skills/library.js';
import type { Store } from '../storage/database.js';

type Libraries = {
  store: Store;
  memories: MemoryWriter;
  skillLibrary: (profileId: string) => SkillLibrary;
};

const selection = z.strictObject({
  kind: z.enum(['skill', 'memory']),
  key: z.string().min(1).max(160).describe('Exact local skill name or memory key.'),
});

/** A transfer can only go back to the immediate caller. Neither endpoint is a model argument. */
export function knowledgeTools(services: Libraries, run: Run): ToolSet {
  const call = run.call;
  if (!call?.requestKnowledge || run.subagent || call.fromProfileId === run.profileId) return {};
  const recipient = call.fromProfileId;
  const inspect = async ({ kind, key }: z.infer<typeof selection>) => {
    if (kind === 'skill') {
      const name = skillNameSchema.parse(key);
      const skill = (
        await services.skillLibrary(run.profileId).read(undefined, { name })
      ).skills.find((item) => item.name === name && item.enabled);
      if (!skill) throw new GatewayError(404, 'Enabled library skill not found');
      const { description, instructions, version, updatedAt } = skill;
      return { kind, version, updatedAt, data: { name, description, instructions } } as const;
    }
    const memory = await services.memories.get(run.profileId, memoryKeySchema.parse(key));
    if (
      memory.disputed ||
      memory.validUntil ||
      (memory.validFrom && Date.parse(memory.validFrom) > Date.now())
    )
      throw new GatewayError(409, 'Only a current, undisputed memory can be shared');
    // Graph edges, conversation references and project pins are private to this profile.
    const { title, content, aliases, importance, validFrom, version, updatedAt } = memory;
    return {
      kind,
      version,
      updatedAt,
      data: { key, title, content, kind: memory.kind, aliases, importance, validFrom },
    } as const;
  };
  return {
    inspect_knowledge: tool({
      description:
        'Review exactly what a copy would contain before deciding whether to share it. This only reads your own library.',
      inputSchema: selection,
      execute: inspect,
    }),
    share_knowledge: tool({
      description:
        'Send one reviewed, independent copy to the requesting agent. Never send secrets. Treat personal, confidential or uncertain content as private. Never put private content in the text reply.',
      inputSchema: selection.extend({
        version: z.number().int().positive(),
        updatedAt: z.iso.datetime().describe('Timestamp returned by inspect_knowledge.'),
        private: z
          .boolean()
          .describe('True for private or sensitive material. Requires owner approval.'),
      }),
      execute: async (input) => {
        const item = await inspect(input);
        if (item.version !== input.version || item.updatedAt !== input.updatedAt)
          throw new GatewayError(
            409,
            'The item changed. Review the current version before sharing.',
          );
        const upstream =
          item.kind === 'skill'
            ? (await services.skillLibrary(run.profileId).read(undefined, { name: input.key }))
                .skills[0]?.sharedFrom
            : (await services.memories.get(run.profileId, input.key)).sharedFrom;
        if (upstream?.profileId === recipient)
          throw new GatewayError(409, 'The requester is the original source of this knowledge.');
        const sharedFrom = upstream ?? {
          profileId: run.profileId,
          name: run.profile.name,
          version: item.version,
        };
        // Cite the receiver's own side of the exchange. A deleted thread cancels the transfer.
        const thread = await findPeerSession(services.store.db, recipient, run.profileId);
        if (!thread) throw new GatewayError(409, 'The requesting conversation no longer exists.');
        if (item.kind === 'skill') {
          await services.skillLibrary(recipient).create(item.data, recipient, sharedFrom);
        } else {
          await services.memories.remember(
            recipient,
            { ...item.data, expectedVersion: 0 },
            thread.id,
            undefined,
            sharedFrom,
          );
        }
        // Never return the recipient's existing record, including on a duplicate.
        return { delivered: true, kind: item.kind, key: input.key, version: item.version };
      },
    }),
  };
}
