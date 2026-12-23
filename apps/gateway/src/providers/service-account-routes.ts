import { serviceAccountInputSchema, serviceAccountRenameSchema } from '@jian/contracts';
import type { FastifyInstance } from 'fastify';
import type { ServiceAccounts } from './service-accounts.js';

export function registerServiceAccountRoutes(app: FastifyInstance, accounts: ServiceAccounts) {
  app.get('/v1/service-provider-accounts', async () => accounts.list());
  app.post('/v1/service-provider-accounts', async (request) => {
    const input = serviceAccountInputSchema.parse(request.body);
    return accounts.add(input.provider, input.name, input.apiKey);
  });
  app.patch<{ Params: { id: string } }>('/v1/service-provider-accounts/:id', async (request) => {
    await accounts.rename(request.params.id, serviceAccountRenameSchema.parse(request.body).name);
    return {};
  });
  app.put<{ Params: { id: string } }>(
    '/v1/service-provider-accounts/:id/active',
    async (request) => {
      await accounts.activate(request.params.id);
      return {};
    },
  );
  app.delete<{ Params: { id: string } }>('/v1/service-provider-accounts/:id', async (request) => {
    await accounts.remove(request.params.id);
    return {};
  });
}
