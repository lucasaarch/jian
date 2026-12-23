import { webSearchProviderSchema } from '@jian/contracts';
import type { FastifyInstance } from 'fastify';
import type { WebSearch } from './service.js';

export function registerWebRoutes(
  app: FastifyInstance,
  deps: { web: Pick<WebSearch, 'status' | 'configure' | 'choose' | 'remove'> },
): void {
  // The key goes in and never comes back out: the answer says only whether one is set.
  app.get('/v1/web-search', async () => deps.web.status());

  app.put('/v1/web-search', async (request) => deps.web.configure(request.body));

  app.patch('/v1/web-search', async (request) => deps.web.choose(request.body));
  app.delete<{ Querystring: { provider?: string } }>('/v1/web-search', async (request) =>
    deps.web.remove(webSearchProviderSchema.optional().parse(request.query.provider)),
  );
}
