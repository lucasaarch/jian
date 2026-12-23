import { providerInputSchema } from '@jian/contracts';
import type { FastifyInstance } from 'fastify';
import { GatewayError } from '../core/errors.js';

import type { CodexLogin } from './codex/login.js';
import type { ProviderModels } from './discovery.js';
import type { ProviderAdmin } from './port.js';
import type { Providers } from './service.js';

type ProviderRouteServices = {
  providers: ProviderAdmin &
    Pick<
      Providers,
      | 'agentDefaults'
      | 'patchAgentDefaults'
      | 'liveCallDefaults'
      | 'setLiveCallDefaults'
      | 'accounts'
      | 'createProvider'
      | 'activateAccount'
      | 'renameAccount'
      | 'revokeProvider'
      | 'modelDefaults'
      | 'setModelDefaults'
    >;
  codexLogin?: CodexLogin;
  providerModels?: Pick<ProviderModels, 'available'>;
};

export function registerProviderRoutes(app: FastifyInstance, deps: ProviderRouteServices): void {
  function codexLogin() {
    if (!deps.codexLogin) {
      throw new GatewayError(503, 'Codex login is unavailable');
    }

    return deps.codexLogin;
  }

  function providerModels() {
    if (!deps.providerModels) {
      throw new GatewayError(503, 'Model discovery is unavailable');
    }

    return deps.providerModels;
  }

  // Credentials belong to the installation; the model each profile picks with them does not.
  app.post('/v1/providers/openai/oauth', async () => codexLogin().start());

  app.get('/v1/providers/openai/oauth', async () => codexLogin().status());

  app.get<{ Params: { profileId: string } }>('/v1/profiles/:profileId/defaults', (req) =>
    deps.providers.agentDefaults(req.params.profileId),
  );
  app.patch<{ Params: { profileId: string } }>('/v1/profiles/:profileId/defaults', (req) =>
    deps.providers.patchAgentDefaults(req.params.profileId, req.body),
  );
  app.get('/v1/live-call-defaults', () => deps.providers.liveCallDefaults());
  app.put('/v1/live-call-defaults', (request) => deps.providers.setLiveCallDefaults(request.body));
  app.get('/v1/providers', async () => await deps.providers.providers());

  app.post('/v1/providers', async (request, reply) => {
    const input = providerInputSchema.parse(request.body);
    return reply.code(201).send(await deps.providers.createProvider(input));
  });

  // Every account, the ones runs do not use included, for the panel's list of them.
  app.get('/v1/provider-accounts', async () => await deps.providers.accounts());

  app.patch<{ Params: { providerId: string } }>('/v1/providers/:providerId', async (request) =>
    deps.providers.renameAccount(request.params.providerId, request.body),
  );

  app.post<{ Params: { providerId: string } }>(
    '/v1/providers/:providerId/activate',
    async (request) => deps.providers.activateAccount(request.params.providerId),
  );

  app.get<{ Params: { providerId: string } }>('/v1/providers/:providerId/models', async (request) =>
    providerModels().available(request.params.providerId),
  );

  app.delete<{ Params: { providerId: string } }>('/v1/providers/:providerId', async (request) =>
    deps.providers.revokeProvider(request.params.providerId),
  );

  app.get('/v1/model-defaults', async () => deps.providers.modelDefaults());

  app.put('/v1/model-defaults', async (request) => deps.providers.setModelDefaults(request.body));
}
