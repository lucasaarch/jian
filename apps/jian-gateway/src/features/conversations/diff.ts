/** Read the current working-tree diff for a conversation's local folder sources. */
import { and, eq } from 'drizzle-orm';
import type { JianDatabase } from '#gateway/database/default.js';
import { conversationSources } from '#gateway/features/conversations/protocol.js';
import type { ConversationScope } from '#gateway/features/conversations/turn-state.js';
import { workspaceRoots } from '#gateway/features/workspace/files.js';
import { runWorkspaceProcess } from '#gateway/features/workspace/processes.js';
import { conversations } from '#gateway/schema.js';

export class ConversationDiffUnavailableError extends Error {
  constructor() {
    super('Diffs are available only for conversations with selected local folders.');
    this.name = 'ConversationDiffUnavailableError';
  }
}

/** Return a bounded Git diff for each selected folder, or null when the conversation is missing. */
export async function readConversationDiff(db: JianDatabase, scope: ConversationScope) {
  const [conversation] = await db
    .select({ sources: conversations.sources })
    .from(conversations)
    .where(
      and(
        eq(conversations.tenantId, scope.tenantId),
        eq(conversations.agentId, scope.agentId),
        eq(conversations.id, scope.conversationId),
      ),
    )
    .limit(1);
  if (!conversation) return null;

  const sources = conversationSources.safeParse(conversation.sources);
  if (!sources.success || sources.data.kind !== 'folders')
    throw new ConversationDiffUnavailableError();

  const context = {
    ...scope,
    signal: AbortSignal.timeout(30_000),
    sources: sources.data,
  };
  const roots = await workspaceRoots(context);
  const diffs = await Promise.all(
    roots.map(async (root, index) => {
      const result = await runWorkspaceProcess(
        context,
        'git',
        [
          '-c',
          'core.fsmonitor=false',
          '--no-pager',
          '--literal-pathspecs',
          'diff',
          '--no-ext-diff',
          '--no-textconv',
        ],
        root,
        10_000,
      );
      const output = 'output' in result ? result.output : '';
      const exitCode = 'exitCode' in result ? result.exitCode : null;
      const error = 'error' in result ? result.error : undefined;
      return {
        rootIndex: index + 1,
        diff: output ?? '',
        exitCode: exitCode ?? null,
        ...(error ? { error } : {}),
      };
    }),
  );

  return { diffs };
}
