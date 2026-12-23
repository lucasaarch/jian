import { type Run, skillNameSchema } from '@jian/contracts';
import { type ToolSet, tool } from 'ai';
import { z } from 'zod';
import type { SkillLibrary } from './library.js';

const fields = {
  description: z
    .string()
    .min(1)
    .max(300)
    .describe('When to use it, in the words the situation arrives in: "Use when …".'),
  instructions: z
    .string()
    .min(1)
    .max(12_000)
    .describe('The steps, their order, the decisions, and what to do when one fails.'),
};

/**
 * The skills an agent writes: added to this agent’s library, then rewritten and
 * removed one at a time, and only by the agent that wrote them. One the owner wrote or
 * imported, or another agent wrote, is read like any other and never changed from here; the
 * library refuses it and says whose it is. The built-in names belong to the gateway.
 */
export function skillTools(library: SkillLibrary, run: Run, review = false): ToolSet {
  const evidence = z.object({
    sourceRunId: z.uuid(),
    topic: z.string().trim().min(1).max(100),
    reason: z.string().trim().min(1).max(300),
  });
  const proof = (value: z.infer<typeof evidence> | undefined) =>
    review
      ? {
          review: run.id,
          source: evidence.parse(value).sourceRunId,
          topic: evidence.parse(value).topic,
          reason: evidence.parse(value).reason,
        }
      : undefined;

  const yours = async () =>
    (await library.read(undefined, {})).skills
      .filter((skill) => skill.authorProfileId === run.profileId)
      .map(({ name, description }) => ({ name, description }));

  return {
    search_skills: tool({
      description:
        'Search private skills by name or description. Use the last name as after to continue. Load matching entries before editing.',
      inputSchema: z.object({
        query: z.string().max(300).optional(),
        after: skillNameSchema.optional(),
      }),
      execute: async (filter) =>
        (await library.read(undefined, { ...filter, enabledOnly: true })).skills
          .filter((s) => s.enabled)
          .map(({ name, description, version, sharedFrom }) => ({
            name,
            description,
            version,
            sharedFrom,
          })),
    }),
    create_skill: tool({
      description: `Write a skill: how to handle one kind of situation, the same way every time. It joins the private library of this agent, and is offered from the next turn on.`,
      inputSchema: z.object({
        evidence: review ? evidence : evidence.optional(),
        name: skillNameSchema.describe('Lowercase, digits, - and _: the job, like weekly-report.'),
        ...fields,
      }),
      execute: async ({ evidence, ...input }) => {
        await library.create(input, run.profileId, undefined, proof(evidence));

        return { created: input.name, yours: await yours() };
      },
    }),

    update_skill: tool({
      description:
        'Rewrite one of the skills you wrote: its description, its instructions, or both. You follow the new text. Skills the owner wrote or imported, or another agent wrote, cannot be changed.',
      inputSchema: z.object({
        name: skillNameSchema,
        evidence: review ? evidence : evidence.optional(),
        expectedVersion: z.number().int().positive(),
        description: fields.description.optional(),
        instructions: fields.instructions.optional(),
      }),
      execute: async ({ name, evidence, ...patch }) => {
        await library.update(name, patch, run.profileId, proof(evidence));

        return { updated: name, yours: await yours() };
      },
    }),

    delete_skill: tool({
      description:
        'Remove one of the skills you wrote from your library, when it is wrong, unused or merged into another. You will no longer be offered it.',
      inputSchema: z.object({ name: skillNameSchema }),
      execute: async ({ name }) => {
        await library.remove(name, run.profileId);

        return { deleted: name, yours: await yours() };
      },
    }),
  };
}
