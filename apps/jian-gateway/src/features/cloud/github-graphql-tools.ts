import { z } from 'zod';
import { defineTool, type ToolExecutionContext } from '#gateway/features/runtime/tools.js';
import { cloudRequest, runGitHubGraphQLOperation } from './cloud.js';
import { selectedGitHubConnection, sourceAllowsPath } from './github-tools.js';
import { githubConnection, githubGraphQLOperation } from './protocol.js';

const connectionId = z.uuid().optional();
const repository = z.string().regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/);
const number = z.number().int().min(1).max(2_147_483_647);
const pullRequestInput = z.strictObject({ connectionId, repository, number });
const threadListInput = pullRequestInput.extend({ cursor: z.string().min(1).max(2048).optional() });
const threadCommentsInput = pullRequestInput.extend({
  reviewThreadId: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[\x21-\x7E]+$/),
  cursor: z.string().min(1).max(2048).optional(),
});
const reviewThreadInput = pullRequestInput.extend({
  reviewThreadId: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[\x21-\x7E]+$/),
});
const dismissReviewInput = pullRequestInput.extend({
  reviewId: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[A-Za-z0-9_=-]+$/),
  message: z.string().min(1).max(10_000),
});
const autoMergeInput = pullRequestInput.extend({
  mergeMethod: z.enum(['MERGE', 'SQUASH', 'REBASE']).optional(),
});

type PullRequestInput = {
  connectionId?: string;
  repository: string;
  number: number;
  cursor?: string;
  reviewThreadId?: string;
  reviewId?: string;
  message?: string;
  mergeMethod?: 'MERGE' | 'SQUASH' | 'REBASE';
};
type Operation = z.infer<typeof githubGraphQLOperation>['operation'];

async function runPullRequestOperation(
  context: ToolExecutionContext,
  operation: Operation,
  input: PullRequestInput,
) {
  const pullRequestPath = `/repos/${input.repository}/pulls/${input.number}`;
  if (!sourceAllowsPath(context.sources, pullRequestPath))
    return { error: 'This conversation is scoped to different GitHub repositories.' };

  const accessToken = await context.cloudAccess?.();
  const connection = await selectedGitHubConnection(
    context.tenantId,
    input.connectionId,
    accessToken,
  );
  if (!connection)
    return {
      error: 'Choose a connected GitHub installation first.',
      connections: await cloudRequest(
        context.tenantId,
        'github',
        '/connections',
        z.array(githubConnection),
        { accessToken },
      ),
    };

  const request = githubGraphQLOperation.parse({
    operation,
    repository: input.repository,
    number: input.number,
    ...(['list_review_threads', 'list_review_thread_comments'].includes(operation) && input.cursor
      ? { after: input.cursor }
      : {}),
    ...(operation === 'list_review_thread_comments' && input.reviewThreadId
      ? { reviewThreadId: input.reviewThreadId }
      : {}),
    ...(['resolve_review_thread', 'unresolve_review_thread'].includes(operation) &&
    input.reviewThreadId
      ? { reviewThreadId: input.reviewThreadId }
      : {}),
    ...(operation === 'dismiss_pull_request_review' && input.reviewId && input.message
      ? { reviewId: input.reviewId, message: input.message }
      : {}),
    ...(operation === 'enable_auto_merge' && input.mergeMethod
      ? { mergeMethod: input.mergeMethod }
      : {}),
  });
  return runGitHubGraphQLOperation(context.tenantId, connection.id, request, accessToken);
}

function pullRequestTool<S extends z.ZodType>(
  name: string,
  description: string,
  schema: S,
  operation: Operation,
  requiresAuthorization: boolean,
) {
  return defineTool(name, description, schema, requiresAuthorization, (context, input) =>
    runPullRequestOperation(context, operation, input as PullRequestInput),
  );
}

export const githubGraphQLTools = [
  pullRequestTool(
    'list_pull_request_review_threads',
    'List inline review threads for a pull request, including resolved state and the first 20 comments per thread. Use cursor from reviewThreads.pageInfo.endCursor to fetch the next page. If a thread comments pageInfo hasNextPage, use list_pull_request_review_thread_comments for that thread.',
    threadListInput,
    'list_review_threads',
    false,
  ),
  pullRequestTool(
    'list_pull_request_review_thread_comments',
    'List comments for one review thread. Use cursor from comments.pageInfo.endCursor to fetch the next page. Jian Cloud verifies the thread belongs to this pull request.',
    threadCommentsInput,
    'list_review_thread_comments',
    false,
  ),
  pullRequestTool(
    'resolve_review_thread',
    'Resolve one inline review thread by its ID from list_pull_request_review_threads. Jian Cloud verifies the thread belongs to this pull request. Requires authorization.',
    reviewThreadInput,
    'resolve_review_thread',
    true,
  ),
  pullRequestTool(
    'unresolve_review_thread',
    'Mark one inline review thread unresolved by its ID from list_pull_request_review_threads. Jian Cloud verifies the thread belongs to this pull request. Requires authorization.',
    reviewThreadInput,
    'unresolve_review_thread',
    true,
  ),
  pullRequestTool(
    'dismiss_pull_request_review',
    'Dismiss an approved or changes-requested pull request review. Pass the review node_id from github_pull_request_review_context.reviews, not its numeric id, and provide the dismissal message. Jian Cloud verifies the review belongs to this pull request. Requires authorization.',
    dismissReviewInput,
    'dismiss_pull_request_review',
    true,
  ),
  pullRequestTool(
    'mark_pull_request_ready_for_review',
    'Mark a draft pull request ready for review. Requires authorization.',
    pullRequestInput,
    'mark_pull_request_ready',
    true,
  ),
  pullRequestTool(
    'convert_pull_request_to_draft',
    'Convert an open pull request to draft. Requires authorization.',
    pullRequestInput,
    'convert_pull_request_to_draft',
    true,
  ),
  pullRequestTool(
    'enable_auto_merge',
    'Enable auto-merge for an open pull request. Choose MERGE, SQUASH, or REBASE; the current head SHA is checked before the mutation. Requires authorization.',
    autoMergeInput,
    'enable_auto_merge',
    true,
  ),
  pullRequestTool(
    'disable_auto_merge',
    'Disable auto-merge for an open pull request. Requires authorization.',
    pullRequestInput,
    'disable_auto_merge',
    true,
  ),
];
