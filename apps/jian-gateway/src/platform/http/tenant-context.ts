import type { FastifyInstance } from 'fastify';
import type { ResolveTenantUseCase } from '../../core/tenancy/resolve-tenant.js';
import { LOCAL_TENANT_ID } from '../../core/tenancy/tenant.js';
import { httpError } from './schemas/common.js';

declare module 'fastify' {
  interface FastifyRequest {
    tenantId: string | null;
  }

  interface FastifyContextConfig {
    tenantProvisioning?: boolean;
  }
}

export function registerTenantContext(
  app: FastifyInstance,
  { mode, resolveTenant }: { mode: 'local' | 'cloud'; resolveTenant: ResolveTenantUseCase },
): void {
  app.decorateRequest('tenantId', null);

  app.addHook('preHandler', async (request, reply) => {
    if (!request.routeOptions.url?.startsWith('/v1/')) return;
    if (request.routeOptions.config.tenantProvisioning) return;

    if (mode === 'local') {
      request.tenantId = LOCAL_TENANT_ID;
      return;
    }

    const authorization = request.headers.authorization;
    const match = authorization?.match(/^Bearer\s+([^\s]+)$/i);
    const token = match?.[1];
    const tenantId = token ? await resolveTenant.execute(token) : null;
    if (!tenantId) return reply.code(401).send(httpError.unauthorized);
    request.tenantId = tenantId;
  });
}
