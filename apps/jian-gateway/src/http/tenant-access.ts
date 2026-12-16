/** Resolve a tenant before scoped HTTP routes run or replicas try to forward them. */
import type { FastifyInstance } from 'fastify';
import { config, type JianGatewayConfig } from '../config.js';
import { createTenantResolver } from '../features/tenants.js';
import { httpError } from './contracts.js';

export function registerTenantAccess(http: FastifyInstance, settings: JianGatewayConfig = config) {
  const resolveTenant = createTenantResolver(settings);
  http.decorateRequest('tenantId', null);

  http.addHook('onRequest', async (request, reply) => {
    if (!request.routeOptions.url?.startsWith('/v1/')) return;
    const tenantId = await resolveTenant(request.headers.authorization);
    if (!tenantId) return reply.code(401).send(httpError.unauthorized);
    request.tenantId = tenantId;
  });
}
