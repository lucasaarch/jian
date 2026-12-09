import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ProvisionTenantUseCase } from '../../../core/tenancy/provision-tenant.js';
import { InvalidTenantIdError } from '../../../core/tenancy/tenant.js';
import { httpError, tenantRouteErrorResponses } from '../schemas/common.js';

const requestSchema = z.object({ tenantId: z.string().min(1).max(48) });
const responseSchema = z.object({ tenantId: z.string(), token: z.string() });
function bearerMatches(authorization: string | undefined, expected: string): boolean {
  const match = authorization?.match(/^Bearer\s+([^\s]+)$/i);
  const token = match?.[1];
  if (!token) return false;

  const actual = Buffer.from(token);
  const secret = Buffer.from(expected);
  return actual.length === secret.length && timingSafeEqual(actual, secret);
}

export function registerTenantProvisioningRoute(
  app: FastifyInstance,
  provisionTenant: ProvisionTenantUseCase,
  provisioningToken: string,
): void {
  app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>().post(
    '/v1/internal/tenants',
    {
      config: { tenantProvisioning: true },
      schema: {
        hide: true,
        tags: ['Internal'],
        summary: 'Provision a tenant for the cloud control plane',
        body: requestSchema,
        response: { ...tenantRouteErrorResponses, 201: responseSchema },
      },
    },
    async (request, reply) => {
      if (!bearerMatches(request.headers.authorization, provisioningToken)) {
        return reply.code(401).send(httpError.unauthorized);
      }

      try {
        const provisioned = await provisionTenant.execute(request.body.tenantId);
        return reply.code(201).send(provisioned);
      } catch (error) {
        if (error instanceof InvalidTenantIdError) {
          return reply.code(400).send({ error: error.message });
        }
        throw error;
      }
    },
  );
}
