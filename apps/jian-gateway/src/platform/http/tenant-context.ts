import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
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
  {
    mode,
    resolveTenant,
    localAccessToken,
    beforeParsing,
  }: {
    mode: 'local' | 'cloud';
    resolveTenant: ResolveTenantUseCase;
    localAccessToken?: string;
    beforeParsing?: boolean;
  },
): void {
  app.decorateRequest('tenantId', null);

  if (mode === 'local' && localAccessToken) {
    const expected = Buffer.from(`Bearer ${localAccessToken}`);
    app.addHook('onRequest', async (request, reply) => {
      if (!request.routeOptions.url?.startsWith('/v1/')) return;
      const received = Buffer.from(request.headers.authorization ?? '');
      if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
        return reply.code(401).send(httpError.unauthorized);
      }
    });
  }

  // Replicas must authenticate before deciding where to stream the raw body.
  const authenticate: onRequestAsyncHookHandler = async (request, reply) => {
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
  };
  if (beforeParsing) app.addHook('onRequest', authenticate);
  else app.addHook('preHandler', authenticate);
}
