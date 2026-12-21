/** Contracts used by Jian Cloud plugin and local account routes. */
import { z } from 'zod';

export const cloudPlugin = z.enum(['github', 'notion']);
export type CloudPlugin = z.infer<typeof cloudPlugin>;

const installation = z.object({ id: z.string(), login: z.string() });
const workspace = z.object({ workspaceId: z.string(), workspaceName: z.string().nullable() });
const state = z.enum(['pending', 'exchanging', 'ready', 'claimed', 'failed']);

function githubRecord<S extends z.ZodType>(value: S) {
  return z
    .object({})
    .catchall(value)
    .superRefine((record, context) => {
      for (const key of Object.keys(record)) {
        if (key.length > 128)
          context.addIssue({
            code: 'custom',
            path: [key],
            message: 'GitHub API field names must be at most 128 characters.',
          });
      }
    });
}

export const githubQuery = githubRecord(z.string().max(2048));
export const githubBody = githubRecord(z.unknown());

export const cloudStart = z.object({
  id: z.guid(),
  expiresAt: z.iso.datetime(),
  authorizeUrl: z.url({ protocol: /^https$/ }),
  installUrl: z.url({ protocol: /^https$/ }).optional(),
});
export const cloudStatus = z.union([
  z.object({
    status: z.union([state, z.literal('install_required')]),
    installations: z.array(installation),
  }),
  z.object({ status: state, workspace: workspace.nullable() }),
]);
export const githubConnection = z.object({
  id: z.guid(),
  installationId: z.string(),
  login: z.string(),
});
export const notionConnection = workspace.extend({ id: z.guid() });
export const cloudConnection = z.union([githubConnection, notionConnection]);
export const cloudRepositories = z.object({
  items: z.array(z.object({ name: z.string(), private: z.boolean() })),
  nextPage: z.number().int().nullable(),
});
export const githubApiOperation = z
  .object({
    method: z.enum(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']),
    path: z.string().min(1).max(2048),
    query: githubQuery.optional(),
    body: githubBody.optional(),
    accept: z
      .enum([
        'application/vnd.github+json',
        'application/vnd.github.diff',
        'application/vnd.github.patch',
      ])
      .optional(),
  })
  .strict();
const githubPullRequestRef = z
  .object({
    repository: z.string().regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/),
    number: z.number().int().min(1).max(2_147_483_647),
  })
  .strict();
const githubReviewThreadId = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[\x21-\x7E]+$/);
export const githubGraphQLOperation = z.discriminatedUnion('operation', [
  githubPullRequestRef
    .extend({
      operation: z.literal('list_review_threads'),
      after: z.string().min(1).max(2048).optional(),
    })
    .strict(),
  githubPullRequestRef
    .extend({
      operation: z.literal('list_review_thread_comments'),
      reviewThreadId: githubReviewThreadId,
      after: z.string().min(1).max(2048).optional(),
    })
    .strict(),
  githubPullRequestRef
    .extend({
      operation: z.literal('resolve_review_thread'),
      reviewThreadId: githubReviewThreadId,
    })
    .strict(),
  githubPullRequestRef
    .extend({
      operation: z.literal('unresolve_review_thread'),
      reviewThreadId: githubReviewThreadId,
    })
    .strict(),
  githubPullRequestRef
    .extend({
      operation: z.literal('dismiss_pull_request_review'),
      reviewId: githubReviewThreadId,
      message: z.string().min(1).max(10_000),
    })
    .strict(),
  githubPullRequestRef.extend({ operation: z.literal('mark_pull_request_ready') }).strict(),
  githubPullRequestRef.extend({ operation: z.literal('convert_pull_request_to_draft') }).strict(),
  githubPullRequestRef
    .extend({
      operation: z.literal('enable_auto_merge'),
      mergeMethod: z.enum(['MERGE', 'SQUASH', 'REBASE']).optional(),
    })
    .strict(),
  githubPullRequestRef.extend({ operation: z.literal('disable_auto_merge') }).strict(),
]);
export const cloudPages = z.object({
  items: z.array(z.object({ id: z.guid(), title: z.string(), url: z.url().nullable() })),
  nextCursor: z.string().nullable(),
});

export const cloudLinkStart = z.object({
  id: z.guid(),
  code: z.string().regex(/^[A-F0-9]{8}$/),
  expiresAt: z.iso.datetime(),
  authorizeUrl: z.url({ protocol: /^https$/ }),
});
export const upstreamLinkStatus = z.discriminatedUnion('status', [
  z.object({ status: z.literal('connected'), login: z.string() }),
  z.object({ status: z.literal('pending') }),
]);
export const cloudLinkStatus = z.discriminatedUnion('status', [
  ...upstreamLinkStatus.options,
  z.object({ status: z.literal('disconnected') }),
  cloudLinkStart.extend({ status: z.literal('authorizing') }),
]);
export const cloudGatewayLink = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  draft: cloudLinkStart.optional(),
});
export type CloudGatewayLink = z.infer<typeof cloudGatewayLink>;
