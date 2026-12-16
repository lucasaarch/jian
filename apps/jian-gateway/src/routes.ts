/**
 * Registers the Gateway's HTTP methods, paths, and shared route metadata.
 *
 * `app.ts` supplies the handlers and schemas that each feature owns. The OpenAPI exporter uses
 * the same registration. Compatibility fixtures also use it to mount only the Agents routes.
 *
 * The HTTP server sets up Zod validation, serialization, Swagger, and tenant authentication.
 * The `bearerAuth` entry documents the credential in OpenAPI. The server resolves that
 * credential at request time.
 *
 * The `gateway` value of `x-jian-desktop` allows the Desktop renderer to proxy the operation
 * to a selected gateway.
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
import type { createConversationEndpoints } from './features/conversations/history-http.js';
import type { createTurnHttpEndpoints } from './features/conversations/turn-http.js';
import type { createDefaultsEndpoints } from './features/defaults.js';
import type { createEventEndpoint } from './features/events.js';
import type { createModelEndpoints } from './features/models/catalog.js';
import type { createProviderEndpoints } from './features/providers/accounts.js';
import type { createDeviceLoginEndpoints } from './features/providers/device-login.js';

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
const chatBodyLimit = 30_000_000;

type AgentEndpoints = { agents: ReturnType<typeof createAgentEndpoints> };
type AppEndpoints = AgentEndpoints & {
  health: RouteHandler<typeof healthSchema>;
  catalog: ReturnType<typeof createCatalogEndpoint>;
  providers: ReturnType<typeof createProviderEndpoints>;
  deviceLogins: ReturnType<typeof createDeviceLoginEndpoints>;
  models: ReturnType<typeof createModelEndpoints>;
  defaults: ReturnType<typeof createDefaultsEndpoints>;
  events: ReturnType<typeof createEventEndpoint>['endpoint'];
  conversations: ReturnType<typeof createConversationEndpoints>;
  turns: ReturnType<typeof createTurnHttpEndpoints>;
};
type CompatibilityEndpoints = AgentEndpoints & { health?: never };

/** Mount the full Gateway or the Agents routes used by the compatibility fixtures. */
export function registerRoutes(
  app: FastifyInstance,
  endpoints: AppEndpoints | CompatibilityEndpoints,
) {
  const tenantGroup = (tag: string) => defineRoute(app, { ...tenantRoute, tags: [tag] });

  if (endpoints.health) {
    const system = defineRoute(app, {});
    system({ method: 'GET', url: '/health', schema: healthSchema, handler: endpoints.health });
  }

  const agents = tenantGroup('Agents');
  agents({ method: 'GET', url: '/v1/agents', ...endpoints.agents.listAgents });
  agents({ method: 'GET', url: '/v1/agents/:id', ...endpoints.agents.getAgent });
  agents({ method: 'PATCH', url: '/v1/agents/:id', ...endpoints.agents.updateAgent });
  agents({ method: 'DELETE', url: '/v1/agents/:id', ...endpoints.agents.deleteAgent });
  agents({ method: 'POST', url: '/v1/agents', ...endpoints.agents.createAgent });

  if (!endpoints.health) return;

  const catalog = tenantGroup('Catalog');
  catalog({ method: 'GET', url: '/v1/catalog', ...endpoints.catalog });

  const providers = tenantGroup('Providers');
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

  const llm = tenantGroup('LLM');
  llm({ method: 'GET', url: '/v1/llm/models', ...endpoints.models.listLlmModels });
  llm({ method: 'GET', url: '/v1/llm/usage', ...endpoints.conversations.getLlmUsage });
  llm({
    method: 'GET',
    url: '/v1/llm/agents/:id/conversations',
    ...endpoints.conversations.listConversations,
  });
  llm({
    method: 'GET',
    url: '/v1/llm/agents/:id/conversations/:conversationId',
    ...endpoints.conversations.getConversation,
  });
  llm({
    method: 'PATCH',
    url: '/v1/llm/agents/:id/conversations/:conversationId',
    ...endpoints.conversations.updateConversation,
  });
  llm({
    method: 'DELETE',
    url: '/v1/llm/agents/:id/conversations/:conversationId',
    ...endpoints.conversations.deleteConversation,
  });
  llm({
    method: 'POST',
    url: '/v1/llm/agents/:id/conversations/:conversationId/title',
    ...endpoints.conversations.suggestConversationTitle,
  });
  llm({
    method: 'POST',
    url: '/v1/llm/agents/:id/conversations/stream',
    bodyLimit: chatBodyLimit,
    ...endpoints.turns.streamConversation,
  });
  llm({
    method: 'DELETE',
    url: '/v1/llm/agents/:id/turns/:requestId',
    ...endpoints.turns.cancelConversationTurn,
  });
  llm({
    method: 'GET',
    url: '/v1/llm/agents/:id/turns/:runId/events',
    exposeHeadRoute: false,
    config: { useReplicaLease: false },
    ...endpoints.turns.followConversationTurn,
  });
  llm({
    method: 'POST',
    url: '/v1/llm/agents/:id/chat/stream',
    bodyLimit: chatBodyLimit,
    ...endpoints.turns.streamAgentChat,
  });
  llm({
    method: 'POST',
    url: '/v1/llm/agents/:id/chat',
    bodyLimit: chatBodyLimit,
    ...endpoints.turns.completeAgentChat,
  });
  llm({
    method: 'POST',
    url: '/v1/llm/chat',
    bodyLimit: chatBodyLimit,
    ...endpoints.turns.completeChat,
  });

  const control = tenantGroup('Conversations');
  control({
    method: 'GET',
    url: '/v1/agents/:agentId/conversations/:conversationId/control',
    ...endpoints.turns.readConversationControl,
  });
  control({
    method: 'POST',
    url: '/v1/agents/:agentId/conversations/:conversationId/control',
    ...endpoints.turns.updateConversationControl,
  });

  const images = tenantGroup('Images');
  images({ method: 'GET', url: '/v1/llm/image-models', ...endpoints.models.listImageModels });

  const settings = tenantGroup('Settings');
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

  const events = tenantGroup('Events');
  events({
    method: 'GET',
    url: '/v1/events',
    exposeHeadRoute: false,
    config: { useReplicaLease: false },
    ...endpoints.events,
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
