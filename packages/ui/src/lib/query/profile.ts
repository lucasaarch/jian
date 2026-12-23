import { queryOptions, useQuery } from '@tanstack/react-query';
import type { ProviderModelList } from '../api';
import { panelApi } from './client';
import { keys } from './keys';

/**
 * The options of every query the open profile is read through, so a section that needs one
 * slice asks for exactly that slice and shares its cache with everyone else who reads it.
 */
export const queries = {
  /** Also the session check: without a valid cookie this is the first call to fail. */
  profiles: () =>
    queryOptions({ queryKey: keys.profiles, queryFn: () => panelApi().profiles(), retry: false }),
  providers: (api = panelApi()) =>
    queryOptions({ queryKey: keys.providers, queryFn: () => api.providers() }),
  providerAccounts: (api = panelApi()) =>
    queryOptions({ queryKey: keys.providerAccounts, queryFn: () => api.providerAccounts() }),
  /**
   * A provider that is down answers with an empty, stale list instead of failing, so one
   * unreachable vendor cannot blank the panel. Recheck the account catalog on focus after five minutes so
   * long-lived desktop sessions can discover newly available models without polling.
   */
  providerModels: (providerId: string, codex = false, api = panelApi()) =>
    queryOptions({
      queryKey: keys.providerModels(providerId),
      queryFn: () =>
        api.providerModels(providerId).catch(
          (error): ProviderModelList => ({
            providerId,
            models: [],
            fetchedAt: new Date().toISOString(),
            stale: true,
            reason: error instanceof Error ? error.message : 'The list is unavailable.',
          }),
        ),
      staleTime: codex ? 5 * 60_000 : Number.POSITIVE_INFINITY,
      refetchOnWindowFocus: codex,
    }),
  groups: () => queryOptions({ queryKey: keys.groups, queryFn: () => panelApi().groups() }),
  /** The installation's X app and the accounts connected through it. */
  xIntegration: () =>
    queryOptions({
      queryKey: keys.xIntegration,
      queryFn: () => panelApi().xIntegration(),
    }),
  /**
   * The installation's GitHub App and the accounts it is installed on. While a request waits for
   * an organization owner, it is read again every half minute: the approval connects on the
   * gateway, through GitHub's webhook, and no event of the gateway tells the panel.
   */
  githubIntegration: () =>
    queryOptions({
      queryKey: keys.githubIntegration,
      queryFn: () => panelApi().githubIntegration(),
      refetchInterval: (query) => (query.state.data?.pending?.length ? 30_000 : false),
    }),
  // Every connected account's repositories, read from GitHub: kept for a few minutes so each
  // new chat's composer opens its list at once instead of asking GitHub again.
  githubRepositories: () =>
    queryOptions({
      queryKey: keys.githubRepositories,
      queryFn: () => panelApi().githubRepositories(),
      staleTime: 5 * 60_000,
    }),
  /**
   * What this installation runs and what changed. It only moves with an update, so it is read
   * once a visit and again each time the event stream opens, which a gateway restarted on an
   * update makes it do. A panel that cannot say what changed still works: a failure stays quiet.
   */
  releases: () =>
    queryOptions({
      queryKey: keys.releases,
      queryFn: () => panelApi().releases(),
      staleTime: Number.POSITIVE_INFINITY,
      retry: false,
    }),
  /** Jian's repository on GitHub, for the star count in the sidebar. Never retried. */
  repository: () =>
    queryOptions({
      queryKey: keys.repository,
      queryFn: () => panelApi().repository(),
      staleTime: Number.POSITIVE_INFINITY,
      retry: false,
    }),
  /** What kind of gateway this is; it does not change while the panel runs. */
  gateway: () =>
    queryOptions({
      queryKey: keys.gateway,
      queryFn: () => panelApi().health(),
      staleTime: Number.POSITIVE_INFINITY,
    }),
  devices: () => queryOptions({ queryKey: keys.devices, queryFn: () => panelApi().devices() }),
  remoteMachines: () =>
    queryOptions({ queryKey: keys.remoteMachines, queryFn: () => panelApi().remoteMachines() }),
  mcpServers: () =>
    queryOptions({ queryKey: keys.mcpServers, queryFn: () => panelApi().mcpServers() }),
  sessions: (profileId: string) =>
    queryOptions({
      queryKey: keys.sessions(profileId),
      queryFn: () => panelApi().sessions(profileId),
    }),
  projects: (profileId: string) =>
    queryOptions({
      queryKey: keys.projects(profileId),
      queryFn: () => panelApi().projects(profileId),
    }),
  channels: (profileId: string) =>
    queryOptions({
      queryKey: keys.channels(profileId),
      queryFn: () => panelApi().channels(profileId),
    }),
  contacts: (profileId: string) =>
    queryOptions({
      queryKey: keys.contacts(profileId),
      queryFn: () => panelApi().contacts(profileId),
    }),
  sessionContext: (profileId: string, sessionId: string) =>
    queryOptions({
      queryKey: keys.sessionContext(profileId, sessionId),
      queryFn: () => panelApi().context(profileId, sessionId),
    }),
  activities: (profileId: string) =>
    queryOptions({
      queryKey: keys.activities(profileId),
      queryFn: () => panelApi().activities(profileId),
    }),
  /** Read again every two minutes: the windows move with work on any agent, even elsewhere. */
  subscriptionUsage: (api = panelApi()) =>
    queryOptions({
      queryKey: keys.subscriptionUsage,
      queryFn: () => api.subscriptionUsage(),
      refetchInterval: 120_000,
    }),
  modelDefaults: (api = panelApi()) =>
    queryOptions({
      queryKey: keys.modelDefaults,
      queryFn: () => api.modelDefaults(),
    }),
};

export function useProfiles() {
  return useQuery(queries.profiles());
}
