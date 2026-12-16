import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { type Marketplace, MarketplaceError } from '#gateway/core/plugins/marketplace.js';
import type { HttpController } from '#gateway/platform/http/http-controller.js';
import { httpError, tenantRouteErrorResponses } from '#gateway/platform/http/schemas/common.js';

const repository = z.string().min(1).max(200);
const commit = z.string().regex(/^[0-9a-f]{40}$/);
const source = z.strictObject({ repository, commit, plugin: z.string().min(1).max(100) });
const schema = { tags: ['Marketplace'], security: [{ bearerAuth: [] }] };

async function withTenant<T>(
  tenantId: string | null,
  reply: FastifyReply,
  run: (tenant: string) => Promise<T>,
) {
  if (!tenantId) return reply.code(401).send(httpError.unauthorized);
  try {
    return await run(tenantId);
  } catch (error) {
    if (error instanceof MarketplaceError) return reply.code(400).send({ error: error.message });
    throw error;
  }
}

export class MarketplaceController implements HttpController {
  private readonly marketplace: Marketplace;

  constructor({ marketplace }: { marketplace: Marketplace }) {
    this.marketplace = marketplace;
  }

  register(app: FastifyInstance) {
    const routes = app.withTypeProvider<ZodTypeProvider>();
    routes.post(
      '/v1/marketplace/catalog',
      {
        schema: {
          ...schema,
          'x-jian-desktop': 'gateway',
          operationId: 'marketplaceCatalog',
          summary: 'Read a public GitHub marketplace',
          body: z.strictObject({ repository }),
          response: {
            200: z.object({
              repository,
              commit,
              name: z.string(),
              entries: z.array(
                z.object({
                  name: z.string(),
                  description: z.string().optional(),
                  category: z.string().optional(),
                  available: z.boolean(),
                  reason: z.string().optional(),
                }),
              ),
            }),
            ...tenantRouteErrorResponses,
          },
        },
      },
      (request, reply) =>
        withTenant(request.tenantId, reply, () =>
          this.marketplace.catalog(request.body.repository),
        ),
    );
    routes.post(
      '/v1/marketplace/preview',
      {
        schema: {
          ...schema,
          'x-jian-desktop': 'gateway',
          operationId: 'marketplacePreview',
          summary: 'Read skill contents at an exact commit',
          body: source,
          response: {
            200: z.object({
              name: z.string(),
              unsupported: z.array(z.string()),
              skills: z.array(
                z.object({
                  path: z.string(),
                  name: z.string(),
                  description: z.string(),
                  instructions: z.string(),
                }),
              ),
            }),
            ...tenantRouteErrorResponses,
          },
        },
      },
      (request, reply) =>
        withTenant(request.tenantId, reply, () => this.marketplace.preview(request.body)),
    );
    routes.post(
      '/v1/marketplace/install',
      {
        schema: {
          ...schema,
          'x-jian-desktop': 'gateway',
          operationId: 'marketplaceInstall',
          summary: 'Copy selected skills into the workspace',
          body: source.extend({ paths: z.array(z.string().min(1).max(400)).min(1).max(32) }),
          response: {
            200: z.object({
              installed: z.array(z.string()),
              skipped: z.array(z.string()),
            }),
            ...tenantRouteErrorResponses,
          },
        },
      },
      (request, reply) =>
        withTenant(request.tenantId, reply, (tenantId) => {
          const { paths, ...source } = request.body;
          return this.marketplace.install(tenantId, source, paths);
        }),
    );
  }
}
