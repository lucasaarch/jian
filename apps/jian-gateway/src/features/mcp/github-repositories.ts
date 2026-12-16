/** List repositories granted to locally connected GitHub accounts using the official API. */
import { z } from 'zod';
import { providerFetch } from '#gateway/features/providers/transport.js';
import { listMcpConnections, readMcpConnection } from './connections.js';
import { officialPlugins } from './official-plugins.js';

const repositories = z.array(
  z.object({
    full_name: z.string().regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/),
    private: z.boolean(),
  }),
);

async function listPage(tenantId: string, name: string, page: number) {
  const connection = await readMcpConnection(tenantId, name);
  if (
    connection?.officialPlugin !== 'github' ||
    !('url' in connection) ||
    connection.url !== officialPlugins[0].endpoint ||
    !connection.bearerToken
  ) {
    throw new Error('The GitHub account is unavailable.');
  }

  const url = new URL('https://api.github.com/user/repos');
  url.search = new URLSearchParams({
    page: String(page),
    per_page: '100',
    sort: 'full_name',
    affiliation: 'owner,collaborator,organization_member',
  }).toString();
  const response = await providerFetch(url, {
    signal: AbortSignal.timeout(8_000),
    headers: {
      authorization: `Bearer ${connection.bearerToken}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'Jian',
    },
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error('GitHub rejected the repository request.');
  }
  return {
    hasMore: response.headers.get('link')?.includes('rel="next"') ?? false,
    repositories: repositories.parse(await response.json()).map((repo) => ({
      name: repo.full_name,
      private: repo.private,
    })),
  };
}

export async function listMcpGitHubRepositories(tenantId: string, page: number) {
  const accounts = (await listMcpConnections(tenantId)).filter(
    ({ officialPlugin }) => officialPlugin === 'github',
  );
  const results = await Promise.allSettled(
    accounts.map(({ name }) => listPage(tenantId, name, page)),
  );
  return {
    connected: accounts.length > 0,
    incomplete: results.some((result) => result.status === 'rejected'),
    hasMore: results.some((result) => result.status === 'fulfilled' && result.value.hasMore),
    repositories: results.flatMap((result) =>
      result.status === 'fulfilled' ? result.value.repositories : [],
    ),
  };
}
