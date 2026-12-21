/** Rebuilds the conversation's bounded set of loaded workspace skills from tool receipts. */
import { and, desc, eq } from 'drizzle-orm';
import { db } from '#gateway/database/default.js';
import type { ToolContext } from '#gateway/features/runtime/tools.js';
import { readWorkspaceSkill, workspaceGuidance } from '#gateway/features/workspace/files.js';
import { conversationRuns, conversationToolCalls } from '#gateway/schema.js';
import { availableBuiltinSkills, builtinSkillNames } from './builtins.js';
import { loadActiveSkills } from './skills.js';

const receiptLimit = 128;
// Keep retained skills within the V1 16k-token ceiling using the Gateway's conservative byte estimate.
const retainedSkillBytes = 16_000;

export type LoadedSkill = { name: string; description: string; instructions: string };

/**
 * Successful load_skill calls are durable in the tool journal. Resolve those names against the
 * current skill library so disabled, deleted, and changed workspace skills never stay stale.
 */
export async function resolveLoadedSkills(
  context: ToolContext,
  toolNames: ReadonlySet<string>,
  workspace?: Awaited<ReturnType<typeof workspaceGuidance>>,
) {
  const [receipts, guidance] = await Promise.all([
    db
      .select({ input: conversationToolCalls.input, output: conversationToolCalls.output })
      .from(conversationToolCalls)
      .innerJoin(conversationRuns, eq(conversationRuns.id, conversationToolCalls.runId))
      .where(
        and(
          eq(conversationRuns.tenantId, context.tenantId),
          eq(conversationRuns.agentId, context.agentId),
          eq(conversationRuns.conversationId, context.conversationId),
          eq(conversationToolCalls.name, 'load_skill'),
          eq(conversationToolCalls.status, 'done'),
          eq(conversationToolCalls.isError, false),
        ),
      )
      .orderBy(
        desc(conversationRuns.createdAt),
        desc(conversationToolCalls.step),
        desc(conversationToolCalls.position),
      )
      .limit(receiptLimit),
    workspace
      ? Promise.resolve(workspace)
      : workspaceGuidance(context).catch(() => ({
          instructions: '',
          skills: [],
          skillsTruncated: true,
        })),
  ]);

  const builtinNames = new Set(availableBuiltinSkills(toolNames).map(({ name }) => name));
  const candidates: string[] = [];
  const seen = new Set<string>();
  for (const { input, output } of receipts) {
    if (!output || typeof output !== 'object') continue;
    const result = output as { error?: unknown; instructions?: unknown; loaded?: unknown };
    if (
      result.error !== undefined ||
      (result.loaded !== true && typeof result.instructions !== 'string')
    )
      continue;
    const name = (input as { name?: unknown } | null)?.name;
    if (typeof name !== 'string' || seen.has(name) || builtinNames.has(name)) continue;
    seen.add(name);
    candidates.push(name);
    if (candidates.length === 32) break;
  }

  const skills: LoadedSkill[] = [];
  const active = await loadActiveSkills(context, candidates, toolNames);
  let usedBytes = 0;
  for (const name of candidates) {
    const stored = active.get(name);
    if (stored && !builtinSkillNames.has(name)) {
      const instructions = stored.instructions;
      const bytes = Buffer.byteLength(instructions, 'utf8');
      if (usedBytes + bytes > retainedSkillBytes) break;
      skills.push({ name: stored.name, description: stored.description, instructions });
      usedBytes += bytes;
      continue;
    }

    if (stored) continue;
    const local = await readWorkspaceSkill(context, name, guidance);
    if (!local) continue;
    const bytes = Buffer.byteLength(local.markdown, 'utf8');
    if (usedBytes + bytes > retainedSkillBytes) break;
    skills.push({ name: local.name, description: local.description, instructions: local.markdown });
    usedBytes += bytes;
  }

  return {
    skills,
    names: new Set([...builtinNames, ...skills.map(({ name }) => name)]),
  };
}
