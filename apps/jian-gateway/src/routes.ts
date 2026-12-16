/**
 * Registers the Gateway's HTTP methods, paths, and shared route metadata.
 *
 * HTTP handlers and schemas are imported directly. The OpenAPI exporter uses the same
 * registration. The archived composition mounts only the Agents routes.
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
  RouteGenericInterface,
} from 'fastify';
import type { ZodRoute } from './http/contracts.js';
import { agentEndpoints, type createAgentEndpoints } from './http/handlers/agents.js';
import { catalogEndpoint } from './http/handlers/catalog.js';
import { conversationEndpoints } from './http/handlers/conversations.js';
import { defaultsEndpoints } from './http/handlers/defaults.js';
import { deviceLoginEndpoints } from './http/handlers/device-login.js';
import { eventEndpoint } from './http/handlers/events.js';
import { healthEndpoint } from './http/handlers/health.js';
import { modelEndpoints } from './http/handlers/models.js';
import { providerEndpoints } from './http/handlers/providers.js';
import { turnEndpoints } from './http/handlers/turns.js';

const tenantRoute = { security: [{ bearerAuth: [] }], 'x-jian-desktop': 'gateway' };
const chatBodyLimit = 30_000_000;

type LegacyRoutes = { agents: ReturnType<typeof createAgentEndpoints> };

/** Mount the full Gateway or the Agents routes needed by the archived protocol. */
export function registerRoutes(app: FastifyInstance, legacy?: LegacyRoutes) {
  const tenantGroup = (tag: string) => defineRoute(app, { ...tenantRoute, tags: [tag] });

  if (!legacy) {
    const system = defineRoute(app, {});
    system({ method: 'GET', url: '/health', ...healthEndpoint });
  }

  const agents = tenantGroup('Agents');
  const mountedAgents = legacy?.agents ?? agentEndpoints;
  agents({ method: 'GET', url: '/v1/agents', ...mountedAgents.listAgents });
  agents({ method: 'GET', url: '/v1/agents/:id', ...mountedAgents.getAgent });
  agents({ method: 'PATCH', url: '/v1/agents/:id', ...mountedAgents.updateAgent });
  agents({ method: 'DELETE', url: '/v1/agents/:id', ...mountedAgents.deleteAgent });
  agents({ method: 'POST', url: '/v1/agents', ...mountedAgents.createAgent });

  if (legacy) return;

  const catalog = tenantGroup('Catalog');
  catalog({ method: 'GET', url: '/v1/catalog', ...catalogEndpoint });

  const providers = tenantGroup('Providers');
  providers({ method: 'GET', url: '/v1/providers', ...providerEndpoints.listProviders });
  providers({ method: 'POST', url: '/v1/providers', ...providerEndpoints.connectProvider });
  providers({
    method: 'POST',
    url: '/v1/providers/:id/reconnect',
    ...providerEndpoints.reconnectProvider,
  });
  providers({ method: 'PATCH', url: '/v1/providers/:id', ...providerEndpoints.updateProvider });
  providers({
    method: 'POST',
    url: '/v1/providers/:id/activate',
    ...providerEndpoints.activateProvider,
  });
  providers({ method: 'DELETE', url: '/v1/providers/:id', ...providerEndpoints.revokeProvider });
  providers({
    method: 'POST',
    url: '/v1/providers/openai/device-login',
    ...deviceLoginEndpoints.startCodexLogin,
  });
  providers({
    method: 'GET',
    url: '/v1/providers/openai/device-login/:id',
    ...deviceLoginEndpoints.getCodexLogin,
  });

  const llm = tenantGroup('LLM');
  llm({ method: 'GET', url: '/v1/llm/models', ...modelEndpoints.listLlmModels });
  llm({ method: 'GET', url: '/v1/llm/usage', ...conversationEndpoints.getLlmUsage });
  llm({
    method: 'GET',
    url: '/v1/llm/agents/:id/conversations',
    ...conversationEndpoints.listConversations,
  });
  llm({
    method: 'GET',
    url: '/v1/llm/agents/:id/conversations/:conversationId',
    ...conversationEndpoints.getConversation,
  });
  llm({
    method: 'PATCH',
    url: '/v1/llm/agents/:id/conversations/:conversationId',
    ...conversationEndpoints.updateConversation,
  });
  llm({
    method: 'DELETE',
    url: '/v1/llm/agents/:id/conversations/:conversationId',
    ...conversationEndpoints.deleteConversation,
  });
  llm({
    method: 'POST',
    url: '/v1/llm/agents/:id/conversations/:conversationId/title',
    ...conversationEndpoints.suggestConversationTitle,
  });
  llm({
    method: 'POST',
    url: '/v1/llm/agents/:id/conversations/stream',
    bodyLimit: chatBodyLimit,
    ...turnEndpoints.streamConversation,
  });
  llm({
    method: 'DELETE',
    url: '/v1/llm/agents/:id/turns/:requestId',
    ...turnEndpoints.cancelConversationTurn,
  });
  llm({
    method: 'GET',
    url: '/v1/llm/agents/:id/turns/:runId/events',
    exposeHeadRoute: false,
    config: { useReplicaLease: false },
    ...turnEndpoints.followConversationTurn,
  });
  llm({
    method: 'POST',
    url: '/v1/llm/agents/:id/chat/stream',
    bodyLimit: chatBodyLimit,
    ...turnEndpoints.streamAgentChat,
  });
  llm({
    method: 'POST',
    url: '/v1/llm/agents/:id/chat',
    bodyLimit: chatBodyLimit,
    ...turnEndpoints.completeAgentChat,
  });
  llm({
    method: 'POST',
    url: '/v1/llm/chat',
    bodyLimit: chatBodyLimit,
    ...turnEndpoints.completeChat,
  });

  const control = tenantGroup('Conversations');
  control({
    method: 'GET',
    url: '/v1/agents/:agentId/conversations/:conversationId/control',
    ...turnEndpoints.readConversationControl,
  });
  control({
    method: 'POST',
    url: '/v1/agents/:agentId/conversations/:conversationId/control',
    ...turnEndpoints.updateConversationControl,
  });

  const images = tenantGroup('Images');
  images({ method: 'GET', url: '/v1/llm/image-models', ...modelEndpoints.listImageModels });

  const settings = tenantGroup('Settings');
  settings({ method: 'GET', url: '/v1/settings/defaults', ...defaultsEndpoints.getTenant });
  settings({
    method: 'PATCH',
    url: '/v1/settings/defaults',
    bodyLimit: 2048,
    ...defaultsEndpoints.patchTenant,
  });
  settings({ method: 'GET', url: '/v1/agents/:agentId/defaults', ...defaultsEndpoints.getAgent });
  settings({
    method: 'PATCH',
    url: '/v1/agents/:agentId/defaults',
    bodyLimit: 2048,
    ...defaultsEndpoints.patchAgent,
  });

  const events = tenantGroup('Events');
  events({
    method: 'GET',
    url: '/v1/events',
    exposeHeadRoute: false,
    config: { useReplicaLease: false },
    ...eventEndpoint,
  });
}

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
