import { z } from 'zod';
import { type RuntimeTool, toolInputSchema } from '#gateway/core/runtime/runtime-tools.js';
import { cloudConnection, cloudPages, type JianCloud, JianCloudError } from './jian-cloud.js';

const githubInput = z.strictObject({ page: z.number().int().min(1).max(100).optional() });
const notionInput = z.strictObject({
  query: z.string().max(200).optional(),
  cursor: z.string().min(1).max(2048).optional(),
  workspaceId: z.string().min(1).max(128).optional(),
});

export async function jianCloudTools(cloud: JianCloud, tenantId: string): Promise<RuntimeTool[]> {
  if (!(await cloud.configured(tenantId))) return [];
  return [
    {
      spec: {
        name: 'list_cloud_github_repositories',
        description:
          'List repositories from linked Jian Cloud GitHub installations. Use page to continue while hasMore is true.',
        inputSchema: toolInputSchema(githubInput),
      },
      async execute(input) {
        const parsed = githubInput.safeParse(input);
        if (!parsed.success) return { error: 'Provide a valid page number.' };
        return cloud.githubRepositories(tenantId, parsed.data.page ?? 1);
      },
    },
    {
      spec: {
        name: 'search_cloud_notion_pages',
        description:
          'Search pages shared with Jian Cloud by title. If several Notion workspaces are linked, choose a workspaceId from the returned list before searching or using a cursor.',
        inputSchema: toolInputSchema(notionInput),
      },
      async execute(input) {
        const parsed = notionInput.safeParse(input);
        if (!parsed.success)
          return { error: 'Provide a valid Notion title query, workspace, or cursor.' };
        const { query, cursor, workspaceId } = parsed.data;
        try {
          const accounts = (
            await cloud.request(tenantId, 'notion', '/connections', z.array(cloudConnection))
          ).filter((account) => 'workspaceId' in account);
          const account = workspaceId
            ? accounts.find((item) => item.workspaceId === workspaceId)
            : accounts.length === 1
              ? accounts[0]
              : undefined;
          if (!account) {
            if (!accounts.length) return { error: 'Connect a Notion workspace in Plugins first.' };
            return {
              workspaces: accounts.map(({ workspaceId, workspaceName }) => ({
                workspaceId,
                workspaceName,
              })),
            };
          }
          return await cloud.request(
            tenantId,
            'notion',
            `/connections/${account.id}/pages`,
            cloudPages,
            {
              query: { ...(query === undefined ? {} : { query }), ...(cursor ? { cursor } : {}) },
            },
          );
        } catch (error) {
          if (!(error instanceof JianCloudError)) throw error;
          return { error: error.message };
        }
      },
    },
  ];
}
