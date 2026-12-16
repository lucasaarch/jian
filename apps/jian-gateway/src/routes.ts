/**
 * Route registration for Gateway features built from functions.
 *
 * `app.ts` builds the endpoints and passes them here. This file owns their HTTP methods, paths,
 * and shared metadata. Each feature supplies its request and response schemas and the handlers
 * that implement the operation.
 *
 * The HTTP server sets up Zod validation, serialization, Swagger, and tenant authentication.
 * The `bearerAuth` entry documents the credential in OpenAPI. The server resolves that
 * credential at request time.
 *
 * The running server and OpenAPI exporter share these definitions. The `gateway` value of
 * `x-jian-desktop` allows the Desktop renderer to proxy the operation to a selected gateway.
 * Changing the method, path, schema, operation ID, or proxy scope can affect Desktop callers.
 */
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type {
  ContextConfigDefault,
  FastifyInstance,
  FastifySchema,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
  RouteGenericInterface,
  RouteOptions,
} from 'fastify';
import { z } from 'zod';
import type { createAgentEndpoints } from './features/agents.js';
import type { createCatalogEndpoint } from './features/catalog.js';
import type { createDefaultsEndpoints } from './features/defaults.js';
import type { createEventEndpoint } from './features/events.js';
import type { createModelEndpoints } from './features/models.js';
import type { createDeviceLoginEndpoints } from './features/provider-device-login.js';
import type { createProviderEndpoints } from './features/providers.js';

declare module 'fastify' {
  interface FastifyRequest {
    tenantId: string | null;
  }

  interface FastifyContextConfig {
    tenantProvisioning?: boolean;
    useReplicaLease?: boolean;
  }
}

export const errorResponseSchema = z.object({ error: z.string() });
export const tenantRouteErrorResponses = {
  400: errorResponseSchema,
  401: errorResponseSchema,
} as const;

export const httpError = {
  unauthorized: { error: 'Unauthorized' },
  invalidRequest: { error: 'Invalid request' },
  notFound: { error: 'Not found' },
  replicaUnavailable: { error: 'The gateway replica is unavailable.' },
  internalServerError: { error: 'Internal server error' },
} as const;

const healthSchema = {
  tags: ['System'],
  operationId: 'checkGatewayHealth',
  summary: 'Check gateway health',
  response: { 200: z.object({ status: z.literal('ok') }) },
};

const tenantRoute = { security: [{ bearerAuth: [] }], 'x-jian-desktop': 'gateway' };

/** Mount the application health check and the feature routes. */
export function registerAppRoutes(
  app: FastifyInstance,
  endpoints: Parameters<typeof registerRoutes>[1] & {
    health: RouteHandler<typeof healthSchema>;
    catalog: ReturnType<typeof createCatalogEndpoint>;
    providers: ReturnType<typeof createProviderEndpoints>;
    deviceLogins: ReturnType<typeof createDeviceLoginEndpoints>;
    models: ReturnType<typeof createModelEndpoints>;
    defaults: ReturnType<typeof createDefaultsEndpoints>;
    events: ReturnType<typeof createEventEndpoint>['endpoint'];
  },
) {
  const systemRoute = defineRoute(app, {});
  systemRoute({
    method: 'GET',
    url: '/health',
    schema: healthSchema,
    handler: endpoints.health,
  });
  registerRoutes(app, endpoints);

  const catalog = defineRoute(app, { ...tenantRoute, tags: ['Catalog'] });
  catalog({ method: 'GET', url: '/v1/catalog', ...endpoints.catalog });

  const providers = defineRoute(app, { ...tenantRoute, tags: ['Providers'] });
  providers({ method: 'GET', url: '/v1/providers', ...endpoints.providers.listProviders });
  providers({ method: 'POST', url: '/v1/providers', ...endpoints.providers.connectProvider });
  providers({
    method: 'POST',
    url: '/v1/providers/:id/reconnect',
    ...endpoints.providers.reconnectProvider,
  });
  providers({ method: 'PATCH', url: '/v1/providers/:id', ...endpoints.providers.updateProvider });
  providers({
    method: 'POST',
    url: '/v1/providers/:id/activate',
    ...endpoints.providers.activateProvider,
  });
  providers({ method: 'DELETE', url: '/v1/providers/:id', ...endpoints.providers.revokeProvider });
  providers({
    method: 'POST',
    url: '/v1/providers/openai/device-login',
    ...endpoints.deviceLogins.startCodexLogin,
  });
  providers({
    method: 'GET',
    url: '/v1/providers/openai/device-login/:id',
    ...endpoints.deviceLogins.getCodexLogin,
  });

  const llm = defineRoute(app, { ...tenantRoute, tags: ['LLM'] });
  llm({ method: 'GET', url: '/v1/llm/models', ...endpoints.models.listLlmModels });

  const images = defineRoute(app, { ...tenantRoute, tags: ['Images'] });
  images({ method: 'GET', url: '/v1/llm/image-models', ...endpoints.models.listImageModels });

  const settings = defineRoute(app, { ...tenantRoute, tags: ['Settings'] });
  settings({ method: 'GET', url: '/v1/settings/defaults', ...endpoints.defaults.getTenant });
  settings({
    method: 'PATCH',
    url: '/v1/settings/defaults',
    bodyLimit: 2048,
    ...endpoints.defaults.patchTenant,
  });
  settings({ method: 'GET', url: '/v1/agents/:agentId/defaults', ...endpoints.defaults.getAgent });
  settings({
    method: 'PATCH',
    url: '/v1/agents/:agentId/defaults',
    bodyLimit: 2048,
    ...endpoints.defaults.patchAgent,
  });

  const events = defineRoute(app, { ...tenantRoute, tags: ['Events'] });
  events({
    method: 'GET',
    url: '/v1/events',
    exposeHeadRoute: false,
    config: { useReplicaLease: false },
    ...endpoints.events,
  });
}

/** Mount the supplied feature endpoints on the configured Fastify instance. */
export function registerRoutes(
  app: FastifyInstance,
  { agents }: { agents: ReturnType<typeof createAgentEndpoints> },
) {
  const route = defineRoute(app, {
    ...tenantRoute,
    tags: ['Agents'],
  });

  route({
    method: 'GET',
    url: '/v1/agents',
    ...agents.listAgents,
  });

  route({
    method: 'GET',
    url: '/v1/agents/:id',
    ...agents.getAgent,
  });

  route({
    method: 'PATCH',
    url: '/v1/agents/:id',
    ...agents.updateAgent,
  });

  route({
    method: 'DELETE',
    url: '/v1/agents/:id',
    ...agents.deleteAgent,
  });

  route({
    method: 'POST',
    url: '/v1/agents',
    ...agents.createAgent,
  });
}

type ZodRoute<Schema extends FastifySchema> = RouteOptions<
  RawServerDefault,
  RawRequestDefaultExpression<RawServerDefault>,
  RawReplyDefaultExpression<RawServerDefault>,
  RouteGenericInterface,
  ContextConfigDefault,
  Schema,
  ZodTypeProvider
>;

/**
 * The handler contract shared with feature modules. Its concrete schema determines which
 * request fields the handler receives and which payloads it can send for each status code.
 */
export type RouteHandler<Schema extends FastifySchema> = ZodRoute<Schema>['handler'];

/**
 * Bind a route group to Fastify's Zod type provider. Keep the concrete schema for each call
 * so Fastify can infer path params, request bodies and status-specific replies through registration.
 *
 * The shared schema carries group metadata such as auth declarations, tags and Desktop scope.
 * The merge is shallow and each endpoint's top-level keys take precedence. For example, an
 * endpoint that supplies its own tags replaces the group's tags. Each endpoint defines the
 * full shape of any request or response schema it supplies.
 */
function defineRoute<Metadata extends FastifySchema>(app: FastifyInstance, commonSchema: Metadata) {
  const router = app.withTypeProvider<ZodTypeProvider>();

  return function register<const Schema extends FastifySchema>(
    route: ZodRoute<Schema> & { schema: Schema },
  ) {
    router.route<RouteGenericInterface, ContextConfigDefault, Schema>({
      ...route,
      schema: { ...commonSchema, ...route.schema },
    });
  };
}
