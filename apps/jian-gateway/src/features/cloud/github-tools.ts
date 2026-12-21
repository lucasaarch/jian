import { z } from 'zod';
import type { ConversationSource } from '#gateway/features/conversations/protocol.js';
import { defineTool, type ToolExecutionContext } from '#gateway/features/runtime/tools.js';
import { cloudRequest, runGitHubApiOperation } from './cloud.js';
import { githubApiOperation, githubBody, githubConnection, githubQuery } from './protocol.js';

const connectionId = z.uuid().optional();
const query = githubQuery.optional();
const acceptSchema = z
  .enum([
    'application/vnd.github+json',
    'application/vnd.github.diff',
    'application/vnd.github.patch',
  ])
  .optional();
const path = z.string().min(1).max(2048);
const readInput = z.strictObject({ connectionId, path, query, accept: acceptSchema });
const writeInput = z.strictObject({
  connectionId,
  method: z.enum(['POST', 'PATCH', 'PUT', 'DELETE']),
  path,
  query,
  body: githubBody.optional(),
});
const reviewContextInput = z.strictObject({
  connectionId,
  repository: z.string().regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/),
  number: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  includeDiff: z.boolean().optional(),
});
const pullRequestRefInput = z.strictObject({
  connectionId,
  repository: z.string().regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/),
  number: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
const reviewerNames = z.array(z.string().min(1).max(100)).min(1).max(100);
const reviewerMutationInput = z.union([
  pullRequestRefInput.extend({ reviewers: reviewerNames, teamReviewers: reviewerNames.optional() }),
  pullRequestRefInput.extend({ reviewers: reviewerNames.optional(), teamReviewers: reviewerNames }),
]);

type ReviewerMutationInput = z.infer<typeof reviewerMutationInput>;

export async function selectedGitHubConnection(
  tenantId: string,
  selectedId: string | undefined,
  accessToken: string | undefined,
) {
  const accounts = await cloudRequest(
    tenantId,
    'github',
    '/connections',
    z.array(githubConnection),
    { accessToken },
  );
  if (selectedId) return accounts.find(({ id }) => id === selectedId);
  return accounts.length === 1 ? accounts[0] : undefined;
}

export function sourceAllowsPath(
  sources: ConversationSource | undefined,
  path: string,
  query?: Record<string, string>,
) {
  if (sources?.kind !== 'repositories') return true;
  const repositories = new Set(sources.repositories.map((name) => name.toLowerCase()));
  const match = /^\/repos\/([^/]+\/[^/]+)(?:\/|$)/.exec(path);
  if (match) return match[1] ? repositories.has(match[1].toLowerCase()) : false;
  if (path.startsWith('/search/')) {
    const searchQuery = query?.q ?? '';
    if (/\bor\b|[()"]/i.test(searchQuery)) return false;
    const repos = [...searchQuery.matchAll(/(?:^|\s)repo:([^\s]+)/gi)]
      .map((match) => match[1])
      .filter((repo): repo is string => Boolean(repo));
    return repos.length > 0 && repos.every((repo) => repositories.has(repo.toLowerCase()));
  }
  return false;
}

function operationInput(
  method: z.infer<typeof writeInput>['method'],
  input: z.infer<typeof writeInput>,
) {
  return githubApiOperation.parse({
    method,
    path: input.path,
    ...(input.query ? { query: input.query } : {}),
    ...(input.body ? { body: input.body } : {}),
  });
}

function pageData(response: unknown) {
  return z
    .object({ data: z.unknown(), nextPage: z.number().int().nullable(), truncated: z.boolean() })
    .parse(response);
}

function compactRows(response: unknown, fields: string[]) {
  const page = pageData(response);
  const rows = z.array(z.record(z.string(), z.unknown())).safeParse(page.data);
  return {
    items: rows.success
      ? rows.data.slice(0, 50).map((row) =>
          Object.fromEntries(
            fields.flatMap((field) => {
              const value = row[field];
              if (value === undefined) return [];
              if (typeof value === 'string') return [[field, value.slice(0, 4_000)]];
              return [[field, value]];
            }),
          ),
        )
      : [],
    nextPage: page.nextPage,
    truncated: page.truncated || (rows.success && rows.data.length > 50),
  };
}

function compactPullRequest(response: unknown) {
  const { data } = pageData(response);
  const parsed = z
    .object({
      number: z.number(),
      title: z.string(),
      body: z.string().nullable().optional(),
      state: z.string(),
      draft: z.boolean().optional(),
      mergeable: z.boolean().nullable().optional(),
      mergeable_state: z.string().optional(),
      html_url: z.string().optional(),
      head: z.object({ ref: z.string(), sha: z.string() }),
      base: z.object({ ref: z.string(), sha: z.string() }),
    })
    .safeParse(data);
  if (!parsed.success) return data;
  return { ...parsed.data, body: parsed.data.body?.slice(0, 20_000) ?? null };
}

function compactReviewerMutation(response: unknown, input: ReviewerMutationInput) {
  const envelope = z.object({ data: z.unknown() }).safeParse(response);
  if (!envelope.success) return response;
  const result = z
    .object({
      number: z.number().optional(),
      html_url: z.string().optional(),
      requested_reviewers: z.array(z.object({ login: z.string() })).optional(),
      requested_teams: z.array(z.object({ slug: z.string() })).optional(),
    })
    .passthrough()
    .safeParse(envelope.data.data);
  if (!result.success) return response;
  return {
    repository: input.repository,
    number: result.data.number ?? input.number,
    ...(result.data.html_url ? { url: result.data.html_url } : {}),
    requestedReviewers: result.data.requested_reviewers?.map(({ login }) => login) ?? [],
    requestedTeams: result.data.requested_teams?.map(({ slug }) => slug) ?? [],
  };
}

async function mutatePullRequestReviewers(
  context: ToolExecutionContext,
  input: ReviewerMutationInput,
  method: 'POST' | 'DELETE',
) {
  const path = `/repos/${input.repository}/pulls/${input.number}/requested_reviewers`;
  if (!sourceAllowsPath(context.sources, path))
    return { error: 'This conversation is scoped to different GitHub repositories.' };

  const accessToken = await context.cloudAccess?.();
  const account = await selectedGitHubConnection(context.tenantId, input.connectionId, accessToken);
  if (!account)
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

  const response = await runGitHubApiOperation(
    context.tenantId,
    account.id,
    githubApiOperation.parse({
      method,
      path,
      body: {
        ...(input.reviewers ? { reviewers: input.reviewers } : {}),
        ...(input.teamReviewers ? { team_reviewers: input.teamReviewers } : {}),
      },
    }),
    accessToken,
  );
  return compactReviewerMutation(response, input);
}

async function readPullRequestContext(
  tenantId: string,
  connection: z.infer<typeof githubConnection>,
  repository: string,
  number: number,
  includeDiff: boolean,
  accessToken?: string,
) {
  const root = `/repos/${repository}`;
  const pageQuery = { page: '1', per_page: '50' };
  const read = (path: string, accept?: z.infer<typeof acceptSchema>) =>
    runGitHubApiOperation(
      tenantId,
      connection.id,
      {
        method: 'GET',
        path,
        ...(path.endsWith('/files') ||
        path.endsWith('/reviews') ||
        path.endsWith('/comments') ||
        path.endsWith('/check-runs') ||
        path.endsWith('/status')
          ? { query: pageQuery }
          : {}),
        ...(accept ? { accept } : {}),
      },
      accessToken,
    );

  const pullRequest = await read(`${root}/pulls/${number}`);
  const head = z
    .object({ data: z.object({ head: z.object({ sha: z.string().min(1) }) }) })
    .safeParse(pullRequest);
  if (!head.success) return { error: 'GitHub did not return pull request metadata.', pullRequest };

  const [files, reviews, issueComments, inlineComments, checks, status, diff] =
    await Promise.allSettled([
      read(`${root}/pulls/${number}/files`),
      read(`${root}/pulls/${number}/reviews`),
      read(`${root}/issues/${number}/comments`),
      read(`${root}/pulls/${number}/comments`),
      read(`${root}/commits/${head.data.data.head.sha}/check-runs`),
      read(`${root}/commits/${head.data.data.head.sha}/status`),
      includeDiff
        ? read(`${root}/pulls/${number}`, 'application/vnd.github.diff')
        : Promise.resolve(undefined),
    ]);
  const unwrap = (result: PromiseSettledResult<unknown>) =>
    result.status === 'fulfilled' ? result.value : undefined;
  const diffResponse = unwrap(diff);
  const diffPage = diffResponse === undefined ? undefined : pageData(diffResponse);
  const diffText = typeof diffPage?.data === 'string' ? diffPage.data : '';
  const fileResult = unwrap(files);
  const reviewResult = unwrap(reviews);
  const issueCommentResult = unwrap(issueComments);
  const inlineCommentResult = unwrap(inlineComments);
  const checkResult = unwrap(checks);
  const statusResult = unwrap(status);
  const checkPage = checkResult === undefined ? undefined : pageData(checkResult);
  const checkRuns = checkPage
    ? z.object({ check_runs: z.array(z.record(z.string(), z.unknown())) }).safeParse(checkPage.data)
    : undefined;
  const statusPage = statusResult === undefined ? undefined : pageData(statusResult);
  const combinedStatus = statusPage
    ? z
        .object({ state: z.string(), statuses: z.array(z.record(z.string(), z.unknown())) })
        .safeParse(statusPage.data)
    : undefined;

  return {
    pullRequest: compactPullRequest(pullRequest),
    changedFiles:
      fileResult === undefined
        ? null
        : compactRows(fileResult, [
            'filename',
            'status',
            'additions',
            'deletions',
            'changes',
            'patch',
            'blob_url',
            'raw_url',
          ]),
    reviews:
      reviewResult === undefined
        ? null
        : compactRows(reviewResult, [
            'id',
            'node_id',
            'state',
            'body',
            'user',
            'submitted_at',
            'html_url',
          ]),
    issueComments:
      issueCommentResult === undefined
        ? null
        : compactRows(issueCommentResult, [
            'id',
            'body',
            'user',
            'created_at',
            'updated_at',
            'html_url',
          ]),
    inlineComments:
      inlineCommentResult === undefined
        ? null
        : compactRows(inlineCommentResult, [
            'id',
            'path',
            'line',
            'original_line',
            'body',
            'user',
            'created_at',
            'updated_at',
            'html_url',
          ]),
    checks:
      checkPage && checkRuns?.success
        ? compactRows({ ...checkPage, data: checkRuns.data.check_runs }, [
            'name',
            'status',
            'conclusion',
            'details_url',
            'started_at',
            'completed_at',
          ])
        : null,
    commitStatus: combinedStatus?.success
      ? {
          state: combinedStatus.data.state,
          statuses: compactRows({ ...(statusPage ?? {}), data: combinedStatus.data.statuses }, [
            'context',
            'state',
            'description',
            'target_url',
            'created_at',
            'updated_at',
          ]).items,
        }
      : null,
    diff: includeDiff
      ? { text: diffText.slice(0, 80_000), truncated: diffText.length > 80_000 }
      : undefined,
    incompleteSections: [
      files,
      reviews,
      issueComments,
      inlineComments,
      checks,
      status,
      diff,
    ].flatMap((result, index) =>
      result.status === 'rejected'
        ? [
            [
              'changedFiles',
              'reviews',
              'issueComments',
              'inlineComments',
              'checks',
              'commitStatus',
              'diff',
            ][index],
          ]
        : [],
    ),
  };
}

export const githubTools = [
  defineTool(
    'list_cloud_github_connections',
    'List GitHub installations connected through Jian Cloud. Use the returned connectionId with github_read and github_write when more than one is connected.',
    z.strictObject({}),
    false,
    async ({ tenantId, cloudAccess }) =>
      cloudRequest(tenantId, 'github', '/connections', z.array(githubConnection), {
        accessToken: await cloudAccess?.(),
      }),
  ),
  defineTool(
    'github_read',
    'Read an allowlisted GitHub REST resource through Jian Cloud. Use paths such as /repos/owner/name/pulls/12, /repos/owner/name/pulls/12/files, /repos/owner/name/contents/src/file.ts, /repos/owner/name/commits, /search/issues, or /user. Search requires exact repo:owner/name qualifiers. Add page and per_page query parameters to paginate. For diffs, set accept to application/vnd.github.diff or application/vnd.github.patch. Cloud rejects unlisted endpoints and repositories outside the selected installation.',
    readInput,
    false,
    async (context, input) => {
      if (!sourceAllowsPath(context.sources, input.path, input.query))
        return { error: 'This conversation is scoped to different GitHub repositories.' };
      const accessToken = await context.cloudAccess?.();
      const account = await selectedGitHubConnection(
        context.tenantId,
        input.connectionId,
        accessToken,
      );
      if (!account)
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
      return runGitHubApiOperation(
        context.tenantId,
        account.id,
        {
          method: 'GET',
          path: input.path,
          ...(input.query ? { query: input.query } : {}),
          ...(input.accept ? { accept: input.accept } : {}),
        },
        accessToken,
      );
    },
  ),
  defineTool(
    'github_pull_request_review_context',
    'Fetch a compact pull request review bundle: metadata, changed files, reviews, discussion comments, inline comments, checks, commit status, and optionally the diff. This is the main read tool for reviewing a PR. Use github_read for additional pages or one exact file patch.',
    reviewContextInput,
    false,
    async (context, input) => {
      const path = `/repos/${input.repository}/pulls/${input.number}`;
      if (!sourceAllowsPath(context.sources, path))
        return { error: 'This conversation is scoped to different GitHub repositories.' };
      const accessToken = await context.cloudAccess?.();
      const account = await selectedGitHubConnection(
        context.tenantId,
        input.connectionId,
        accessToken,
      );
      if (!account)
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
      return readPullRequestContext(
        context.tenantId,
        account,
        input.repository,
        input.number,
        input.includeDiff ?? true,
        accessToken,
      );
    },
  ),
  defineTool(
    'github_write',
    'Create or update allowlisted GitHub issues, pull requests, reviews, comments, labels, reactions, files, Git objects, refs, statuses, and workflow reruns through Jian Cloud. Use request_pull_request_reviewers or remove_pull_request_reviewers for reviewer changes. Every write requires Gateway authorization. Cloud returns a specific error for operations outside its catalog and rejects repositories outside the selected installation.',
    writeInput,
    true,
    async (context, input) => {
      if (!sourceAllowsPath(context.sources, input.path, input.query))
        return { error: 'This conversation is scoped to different GitHub repositories.' };
      const accessToken = await context.cloudAccess?.();
      const account = await selectedGitHubConnection(
        context.tenantId,
        input.connectionId,
        accessToken,
      );
      if (!account)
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
      return runGitHubApiOperation(
        context.tenantId,
        account.id,
        operationInput(input.method, input),
        accessToken,
      );
    },
  ),
  defineTool(
    'request_pull_request_reviewers',
    'Request GitHub review from user logins and/or team slugs on one pull request. Supply at least one of reviewers or teamReviewers. GitHub requires Pull requests: write, and requested users must be eligible collaborators. Requires authorization.',
    reviewerMutationInput,
    true,
    (context, input) => mutatePullRequestReviewers(context, input, 'POST'),
  ),
  defineTool(
    'remove_pull_request_reviewers',
    'Remove requested user reviewers and/or team reviewers from one pull request. Supply at least one of reviewers or teamReviewers. Jian Cloud returns GitHub’s reason if the operation is unavailable or rejected. Requires authorization.',
    reviewerMutationInput,
    true,
    (context, input) => mutatePullRequestReviewers(context, input, 'DELETE'),
  ),
];
