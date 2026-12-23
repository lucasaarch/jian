import type { AgentDefaultsPatch, LiveCallDefaults } from '@jian/contracts';
import type { Client } from './params';
import { result } from './result';
import type { DecisionsSettingsPatch, ModelDefaultsInput, NewProvider } from './types';

/**
 * A credential belongs to the installation, as an account of its vendor: several may be kept and
 * one is active, the one runs use. An agent overrides choices, never credentials.
 */
export const providerCalls = (client: Client) => ({
  providers: () => result(client.GET('/v1/providers')),
  createProvider: (body: NewProvider) => result(client.POST('/v1/providers', { body })),
  providerAccounts: () => result(client.GET('/v1/provider-accounts')),
  serviceProviderAccounts: () => result(client.GET('/v1/service-provider-accounts')),
  addServiceProviderAccount: (
    provider: 'tavily' | 'brave' | 'typesafe',
    name: string,
    apiKey: string,
  ) => result(client.POST('/v1/service-provider-accounts', { body: { provider, name, apiKey } })),
  renameServiceProviderAccount: (id: string, name: string) =>
    result(
      client.PATCH('/v1/service-provider-accounts/{id}', {
        params: { path: { id } },
        body: { name },
      }),
    ),
  activateServiceProviderAccount: (id: string) =>
    result(
      client.PUT('/v1/service-provider-accounts/{id}/active', {
        params: { path: { id } },
        body: {},
      }),
    ),
  removeServiceProviderAccount: (id: string) =>
    result(client.DELETE('/v1/service-provider-accounts/{id}', { params: { path: { id } } })),
  renameProviderAccount: (providerId: string, label: string) =>
    result(
      client.PATCH('/v1/providers/{providerId}', {
        params: { path: { providerId } },
        body: { label },
      }),
    ),
  activateProviderAccount: (providerId: string) =>
    result(
      client.POST('/v1/providers/{providerId}/activate', { params: { path: { providerId } } }),
    ),
  revokeProvider: (providerId: string) =>
    result(client.DELETE('/v1/providers/{providerId}', { params: { path: { providerId } } })),
  providerModels: (providerId: string) =>
    result(client.GET('/v1/providers/{providerId}/models', { params: { path: { providerId } } })),
  startCodexLogin: () => result(client.POST('/v1/providers/openai/oauth')),
  codexLogin: () => result(client.GET('/v1/providers/openai/oauth')),
  agentDefaults: (profileId: string) =>
    result(client.GET('/v1/profiles/{profileId}/defaults', { params: { path: { profileId } } })),
  patchAgentDefaults: (profileId: string, body: AgentDefaultsPatch) =>
    result(
      client.PATCH('/v1/profiles/{profileId}/defaults', { params: { path: { profileId } }, body }),
    ),
  modelDefaults: () => result(client.GET('/v1/model-defaults')),
  webSearch: () => result(client.GET('/v1/web-search')),
  setWebSearch: (apiKey: string) =>
    result(client.PUT('/v1/web-search', { body: { provider: 'tavily', apiKey } })),
  setBraveSearch: (apiKey: string) =>
    result(client.PUT('/v1/web-search', { body: { provider: 'brave', apiKey } })),
  chooseWebSearch: (provider: 'brave' | 'tavily' | 'auto') =>
    result(client.PATCH('/v1/web-search', { body: { provider } })),
  setWebSearchEnabled: (enabled: boolean) =>
    result(client.PATCH('/v1/web-search', { body: { enabled } })),
  removeWebSearch: (provider: 'tavily' | 'brave' = 'tavily') =>
    result(client.DELETE('/v1/web-search', { params: { query: { provider } } })),
  liveCallDefaults: () => result(client.GET('/v1/live-call-defaults')),
  setLiveCallDefaults: (body: LiveCallDefaults) =>
    result(client.PUT('/v1/live-call-defaults', { body })),
  decisions: () => result(client.GET('/v1/decisions')),
  setDecisions: (apiKey: string) =>
    result(client.PUT('/v1/decisions', { body: { provider: 'jev', apiKey } })),
  updateDecisions: (body: DecisionsSettingsPatch) =>
    result(client.PATCH('/v1/decisions', { body })),
  removeDecisions: () => result(client.DELETE('/v1/decisions')),
  setModelDefaults: (body: ModelDefaultsInput) =>
    result(client.PUT('/v1/model-defaults', { body })),
});
