import { z } from 'zod';
import type { ToolContext } from '#gateway/features/runtime/tools.js';
import { defineTool } from '#gateway/features/runtime/tools.js';
import { cloudRequest, githubRepositories } from './cloud.js';
import { githubGitTools } from './github-git-tools.js';
import { githubGraphQLTools } from './github-graphql-tools.js';
import { githubTools } from './github-tools.js';
import { cloudPages, notionConnection } from './protocol.js';

const githubRepositoryListTool = defineTool(
  'list_cloud_github_repositories',
  'List repositories from linked GitHub installations. Use page while hasMore is true.',
  z.strictObject({ page: z.number().int().min(1).max(100).optional() }),
  false,
  async ({ tenantId, cloudAccess }, { page }) =>
    githubRepositories(tenantId, page ?? 1, await cloudAccess?.()),
);

const notionSearchTool = defineTool(
  'search_cloud_notion_pages',
  'Search pages shared with Jian Cloud by title. Choose a workspace when more than one is linked.',
  z.strictObject({
    query: z.string().max(200).optional(),
    cursor: z.string().min(1).max(2048).optional(),
    workspaceId: z.string().min(1).max(128).optional(),
  }),
  ({ query }) => Boolean(query),
  async ({ tenantId, cloudAccess }, { query, cursor, workspaceId }) => {
    const accessToken = await cloudAccess?.();
    const accounts = await cloudRequest(
      tenantId,
      'notion',
      '/connections',
      z.array(notionConnection),
      { accessToken },
    );
    const account = workspaceId
      ? accounts.find((row) => row.workspaceId === workspaceId)
      : accounts.length === 1
        ? accounts[0]
        : undefined;
    if (!account)
      return accounts.length
        ? {
            workspaces: accounts.map(({ workspaceId, workspaceName }) => ({
              workspaceId,
              workspaceName,
            })),
          }
        : { error: 'Connect a Notion workspace in Plugins first.' };
    return cloudRequest(tenantId, 'notion', `/connections/${account.id}/pages`, cloudPages, {
      accessToken,
      query: { ...(query === undefined ? {} : { query }), ...(cursor ? { cursor } : {}) },
    });
  },
);

export function cloudTools(context: ToolContext) {
  return [
    ...(context.sources?.kind === 'repositories' ? [] : [githubRepositoryListTool]),
    ...githubTools,
    ...githubGraphQLTools,
    ...githubGitTools(context),
    notionSearchTool,
  ];
}
