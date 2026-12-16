import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { JianGatewayConfig } from '#gateway/config.js';
import type { ProvisionTenantUseCase } from '#gateway/core/tenancy/provision-tenant.js';
import { InvalidTenantIdError } from '#gateway/core/tenancy/tenant.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import { httpError, tenantRouteErrorResponses } from '#gateway/platform/http/schemas/common.js';

const requestSchema = z.object({ tenantId: z.string().min(1).max(48) });
const responseSchema = z.object({ tenantId: z.string(), token: z.string() });

export class TenantProvisioningController implements HttpController {
  constructor({
    config,
    provisionTenant,
  }: {
    config: JianGatewayConfig;
    provisionTenant: ProvisionTenantUseCase;
  }) {
    this.config = config;
    this.provisionTenant = provisionTenant;
  }

  private readonly config: JianGatewayConfig;
  private readonly provisionTenant: ProvisionTenantUseCase;

  register(app: FastifyInstance): void {
    if (this.config.TENANCY_MODE !== 'cloud') return;
    const token = this.config.CLOUD_PROVISIONING_TOKEN;
    if (!token) throw new Error('CLOUD_PROVISIONING_TOKEN is required when TENANCY_MODE is cloud.');
    app.withTypeProvider<import('@fastify/type-provider-zod').ZodTypeProvider>().post(
      '/v1/internal/tenants',
      {
        config: { tenantProvisioning: true },
        schema: {
          hide: true,
          tags: ['Internal'],
          summary: 'Provision a tenant or rotate its gateway token',
          body: requestSchema,
          response: { ...tenantRouteErrorResponses, 201: responseSchema },
        },
      },
      async (request, reply) => {
        const match = request.headers.authorization?.match(/^Bearer\s+([^\s]+)$/i);
        const provided = Buffer.from(match?.[1] ?? '');
        const expected = Buffer.from(token);
        if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
          return reply.code(401).send(httpError.unauthorized);
        }
        try {
          return reply.code(201).send(await this.provisionTenant.execute(request.body.tenantId));
        } catch (error) {
          if (error instanceof InvalidTenantIdError)
            return reply.code(400).send({ error: error.message });
          throw error;
        }
      },
    );
  }
}
