import type { Client } from './params';
import { result } from './result';
import type { GitHubMergeMethod, GitHubPullFilter, GitHubReviewSettings, McpServer } from './types';

export const integrationCalls = (client: Client) => ({
  githubIntegration: () => result(client.GET('/v1/integrations/github')),
  startGithubInstallation: (
    // Where the gateway sends the owner back, which the panel sends on to Plugins.
    returnPath: GithubReturnPath,
    // `authorize` skips installing, to connect installations the owner already reaches.
    mode?: 'install' | 'authorize',
  ) =>
    result(
      client.POST('/v1/integrations/github/install', {
        body: { returnPath, ...(mode ? { mode } : {}) },
      }),
    ),
  startGithubAppRegistration: (
    // Where the gateway sends the owner back, which the panel sends on to Plugins.
    returnPath: GithubReturnPath,
  ) => result(client.POST('/v1/integrations/github/manifest', { body: { returnPath } })),
  // Every connected account's, in one list; each item names the account it comes through.
  githubRepositories: () => result(client.GET('/v1/integrations/github/repositories')),
  disconnectGithubInstallation: (accountId: string) =>
    result(
      client.DELETE('/v1/integrations/github/installations/{accountId}', {
        params: { path: { accountId } },
      }),
    ),
  xIntegration: () => result(client.GET('/v1/integrations/x')),
  saveXApp: (body: { clientId: string; clientSecret: string }) =>
    result(client.PUT('/v1/integrations/x/app', { body })),
  startXConnection: () => result(client.POST('/v1/integrations/x/connect')),
  disconnectXAccount: (accountId: string) =>
    result(
      client.DELETE('/v1/integrations/x/accounts/{accountId}', {
        params: { path: { accountId } },
      }),
    ),
  // Read as the installation on the repository's account; one it cannot see is a 404.
  githubPull: (owner: string, repo: string, number: number) =>
    result(
      client.GET('/v1/integrations/github/pulls/{owner}/{repo}/{number}', {
        params: { path: { owner, repo, number } },
      }),
    ),
  githubPullFile: (owner: string, repo: string, number: number, path: string, sha: string) =>
    result(
      client.GET('/v1/integrations/github/pulls/{owner}/{repo}/{number}/file', {
        params: { path: { owner, repo, number }, query: { path, sha } },
      }),
    ),
  githubIssue: (owner: string, repo: string, number: number) =>
    result(
      client.GET('/v1/integrations/github/issues/{owner}/{repo}/{number}', {
        params: { path: { owner, repo, number } },
      }),
    ),
  // At most 20 at a time; each answers in order, unreachable when the App cannot see it.
  resolveGithubLinks: (urls: string[]) =>
    result(client.POST('/v1/integrations/github/links', { body: { urls } })),
  updateGithubPullBranch: (owner: string, repo: string, number: number, expectedHeadSha: string) =>
    result(
      client.POST('/v1/integrations/github/pulls/{owner}/{repo}/{number}/update-branch', {
        params: { path: { owner, repo, number } },
        body: { expectedHeadSha },
      }),
    ),
  markGithubPullReady: (owner: string, repo: string, number: number, expectedHeadSha: string) =>
    result(
      client.POST('/v1/integrations/github/pulls/{owner}/{repo}/{number}/ready-for-review', {
        params: { path: { owner, repo, number } },
        body: { expectedHeadSha },
      }),
    ),
  // The head the owner saw goes with it: GitHub refuses if the branch moved since.
  mergeGithubPull: (
    owner: string,
    repo: string,
    number: number,
    body: { method: GitHubMergeMethod; expectedHeadSha: string; profileId?: string },
  ) =>
    result(
      client.POST('/v1/integrations/github/pulls/{owner}/{repo}/{number}/merge', {
        params: { path: { owner, repo, number } },
        body,
      }),
    ),
  // One search per connected account, merged newest first; an account GitHub refused is named.
  githubPulls: (query: { filter?: GitHubPullFilter; repository?: string; q?: string }) =>
    result(client.GET('/v1/integrations/github/pulls', { params: { query } })),
  startGithubPullReview: (owner: string, repo: string, number: number, profileId: string) =>
    result(
      client.POST('/v1/integrations/github/pulls/{owner}/{repo}/{number}/review', {
        params: { path: { owner, repo, number } },
        body: { profileId },
      }),
    ),
  githubReviews: () => result(client.GET('/v1/integrations/github/reviews')),
  saveGithubReviews: (body: GitHubReviewSettings) =>
    result(client.PUT('/v1/integrations/github/reviews', { body })),
  // Points the App's webhook here with a new secret; the events are chosen on GitHub.
  setUpGithubWebhook: () => result(client.POST('/v1/integrations/github/reviews/webhook')),
  customConnectors: () => result(client.GET('/v1/custom-connectors')),
  customConnector: (name: string) =>
    result(client.GET('/v1/custom-connectors/{name}', { params: { path: { name } } })),
  addCustomConnector: (body: McpServer) => result(client.POST('/v1/custom-connectors', { body })),
  updateCustomConnector: (name: string, body: { enabled?: boolean; disabledTools?: string[] }) =>
    result(client.PATCH('/v1/custom-connectors/{name}', { params: { path: { name } }, body })),
  deleteCustomConnector: (name: string) =>
    result(client.DELETE('/v1/custom-connectors/{name}', { params: { path: { name } } })),
  mcpServers: () => result(client.GET('/v1/mcp-servers')),
  // The whole list at once: a value left out of a header keeps the stored one.
  replaceMcpServers: (servers: McpServer[]) =>
    result(client.PUT('/v1/mcp-servers', { body: { servers } })),
  // A server the form holds and has not saved; nothing it carries is stored.
  checkMcpDraft: (server: McpServer) =>
    result(client.POST('/v1/mcp-servers/check', { body: { server } })),
  checkMcpServer: (name: string) =>
    result(client.POST('/v1/mcp-servers/{name}/check', { params: { path: { name } } })),
  // Its sign-in and keys go with it, which saving the list under another name would drop.
  renameMcpServer: (name: string, to: string) =>
    result(
      client.POST('/v1/mcp-servers/{name}/rename', {
        params: { path: { name } },
        body: { name: to },
      }),
    ),
});

/**
 * The old Integrations addresses, on purpose: every gateway, old or new, accepts only these, and
 * both hosts send them on to Plugins. A new address here would break signing in through an older one.
 */
type GithubReturnPath = '/settings/integrations' | '/settings/integrations/github';
