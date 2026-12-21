/**
 * Registers the Gateway's HTTP methods, paths, and shared route metadata.
 *
 * HTTP handlers and schemas are imported directly. The OpenAPI exporter uses the same
 * registration used by the running Gateway.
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
import { agentEndpoints } from './http/handlers/agents.js';
import { artifactEndpoints } from './http/handlers/artifacts.js';
import {
  answerBrowserEndpoint,
  channelBrowserEndpoints,
  claimBrowserEndpoint,
} from './http/handlers/browser.js';
import { catalogEndpoint } from './http/handlers/catalog.js';
import { channelEndpoints } from './http/handlers/channels.js';
import { cloudEndpoints } from './http/handlers/cloud.js';
import { conversationEndpoints } from './http/handlers/conversations.js';
import { defaultsEndpoints } from './http/handlers/defaults.js';
import { deviceLoginEndpoints } from './http/handlers/device-login.js';
import { eventEndpoint } from './http/handlers/events.js';
import { healthEndpoint } from './http/handlers/health.js';
import { liveEndpoints } from './http/handlers/live-voice.js';
import { mcpEndpoints } from './http/handlers/mcp.js';
import { mediaEndpoints } from './http/handlers/media.js';
import { memoryEndpoints } from './http/handlers/memories.js';
import { modelEndpoints } from './http/handlers/models.js';
import { personalWhatsAppEndpoints } from './http/handlers/plugins-whatsapp.js';
import { providerEndpoints } from './http/handlers/providers.js';
import { scheduleEndpoints } from './http/handlers/schedules.js';
import { searchEndpoints } from './http/handlers/search.js';
import { skillEndpoints } from './http/handlers/skills.js';
import { turnEndpoints } from './http/handlers/turns.js';

const tenantRoute = { security: [{ bearerAuth: [] }], 'x-jian-desktop': 'gateway' };
const chatBodyLimit = 30_000_000;

export function registerRoutes(app: FastifyInstance) {
  const tenantGroup = (tag: string) => defineRoute(app, { ...tenantRoute, tags: [tag] });

  const system = defineRoute(app, {});
  system({ method: 'GET', url: '/health', ...healthEndpoint });

  const agents = tenantGroup('Agents');
  agents({ method: 'GET', url: '/v1/agents', ...agentEndpoints.listAgents });
  agents({ method: 'GET', url: '/v1/agents/:id', ...agentEndpoints.getAgent });
  agents({ method: 'PATCH', url: '/v1/agents/:id', ...agentEndpoints.updateAgent });
  agents({ method: 'DELETE', url: '/v1/agents/:id', ...agentEndpoints.deleteAgent });
  agents({ method: 'POST', url: '/v1/agents', ...agentEndpoints.createAgent });

  const channels = tenantGroup('Channels');
  const channel = '/v1/agents/:agentId/channels/:channelId';
  const communicationConnections = '/v1/agents/:agentId/channels';
  const connection = `${channel}/connection`;
  const contacts = '/v1/agents/:agentId/contacts';
  channels({ method: 'GET', url: communicationConnections, ...channelEndpoints.list });
  channels({ method: 'POST', url: communicationConnections, ...channelEndpoints.connect });
  channels({ method: 'PATCH', url: channel, ...channelEndpoints.patch });
  channels({ method: 'DELETE', url: channel, ...channelEndpoints.remove });
  channels({ method: 'GET', url: connection, ...channelEndpoints.get });
  channels({ method: 'POST', url: connection, ...channelEndpoints.restart });
  channels({ method: 'DELETE', url: connection, ...channelEndpoints.stop });
  channels({ method: 'GET', url: contacts, ...channelEndpoints.contacts });
  channels({ method: 'PATCH', url: `${contacts}/:contactId`, ...channelEndpoints.changeContact });
  channels({ method: 'GET', url: `${contacts}/:contactId/avatar`, ...channelEndpoints.avatar });
  const channelBrowser = '/v1/agents/:agentId/conversations/:conversationId/channel-browser';
  channels({
    method: 'POST',
    url: channelBrowser,
    config: { useReplicaLease: false },
    ...channelBrowserEndpoints.claim,
  });
  channels({
    method: 'POST',
    url: `${channelBrowser}/results`,
    config: { useReplicaLease: false },
    ...channelBrowserEndpoints.answer,
  });
  defineRoute(
    app,
    {},
  )({
    method: 'POST',
    url: '/hooks/telegram/:channelId',
    bodyLimit: 256_000,
    ...channelEndpoints.telegram,
  });

  const schedules = tenantGroup('Schedules');
  const agentSchedules = '/v1/agents/:agentId/schedules';
  const schedule = `${agentSchedules}/:scheduleId`;
  schedules({ method: 'GET', url: agentSchedules, ...scheduleEndpoints.list });
  schedules({ method: 'POST', url: agentSchedules, ...scheduleEndpoints.create });
  schedules({ method: 'GET', url: schedule, ...scheduleEndpoints.get });
  schedules({ method: 'PATCH', url: schedule, ...scheduleEndpoints.update });
  schedules({ method: 'DELETE', url: schedule, ...scheduleEndpoints.remove });
  schedules({ method: 'GET', url: `${schedule}/history`, ...scheduleEndpoints.history });
  schedules({ method: 'POST', url: `${schedule}/run`, ...scheduleEndpoints.run });

  const media = tenantGroup('Media');
  media({ method: 'GET', url: '/v1/media/images/:id', ...mediaEndpoints.image });
  media({ method: 'GET', url: '/v1/media/audio/:id', ...mediaEndpoints.audio });
  media({ method: 'GET', url: '/v1/media/voices', ...mediaEndpoints.voices });
  media({ method: 'GET', url: '/v1/media/live/options', ...liveEndpoints.options });
  media({ method: 'POST', url: '/v1/media/live', ...liveEndpoints.start });
  media({
    method: 'POST',
    url: '/v1/media/live/:sessionId/audio',
    bodyLimit: 30_000,
    ...liveEndpoints.audio,
  });
  media({
    method: 'POST',
    url: '/v1/media/live/:sessionId/message',
    bodyLimit: 14_100_000,
    ...liveEndpoints.message,
  });
  media({ method: 'DELETE', url: '/v1/media/live/:sessionId', ...liveEndpoints.end });
  media({
    method: 'POST',
    url: '/v1/media/transcriptions',
    bodyLimit: 14_100_000,
    ...mediaEndpoints.transcribe,
  });
  media({
    method: 'GET',
    url: '/v1/agents/:agentId/conversations/:conversationId/files/:fileId',
    ...mediaEndpoints.file,
  });

  const memories = tenantGroup('Memories');
  const memoryPath = '/v1/agents/:agentId/memories';
  const memoryItemPath = `${memoryPath}/:key`;
  const memoryLinkPath = `${memoryItemPath}/links/:linkedKey`;
  memories({ method: 'GET', url: memoryPath, ...memoryEndpoints.list });
  memories({ method: 'GET', url: memoryItemPath, ...memoryEndpoints.read });
  memories({ method: 'PUT', url: memoryItemPath, bodyLimit: 32_768, ...memoryEndpoints.save });
  memories({ method: 'DELETE', url: memoryItemPath, ...memoryEndpoints.delete });
  memories({ method: 'PUT', url: memoryLinkPath, ...memoryEndpoints.link });
  memories({ method: 'DELETE', url: memoryLinkPath, ...memoryEndpoints.unlink });

  const skills = tenantGroup('Skills');
  skills({ method: 'GET', url: '/v1/agents/:agentId/skills', ...skillEndpoints.list });
  skills({ method: 'PUT', url: '/v1/agents/:agentId/skills/:name', ...skillEndpoints.set });
  skills({
    method: 'POST',
    url: '/v1/workspace/skills',
    bodyLimit: 70_000,
    ...skillEndpoints.manage,
  });

  const search = tenantGroup('Web Search');
  search({ method: 'GET', url: '/v1/web-search', ...searchEndpoints.get });
  search({ method: 'PUT', url: '/v1/web-search', bodyLimit: 2048, ...searchEndpoints.connect });
  search({ method: 'DELETE', url: '/v1/web-search/:provider', ...searchEndpoints.disconnect });

  const cloud = tenantGroup('Jian Cloud');
  cloud({ method: 'GET', url: '/v1/cloud/account', ...cloudEndpoints.account });
  cloud({ method: 'POST', url: '/v1/cloud/account', ...cloudEndpoints.link });
  cloud({ method: 'DELETE', url: '/v1/cloud/account', ...cloudEndpoints.unlink });
  cloud({ method: 'POST', url: '/v1/cloud/plugins/:plugin/flows', ...cloudEndpoints.start });
  cloud({ method: 'GET', url: '/v1/cloud/plugins/:plugin/flows/:id', ...cloudEndpoints.flow });
  cloud({
    method: 'POST',
    url: '/v1/cloud/plugins/:plugin/flows/:id/complete',
    ...cloudEndpoints.complete,
  });
  cloud({ method: 'GET', url: '/v1/cloud/plugins/:plugin/connections', ...cloudEndpoints.list });
  cloud({
    method: 'DELETE',
    url: '/v1/cloud/plugins/:plugin/connections/:id',
    ...cloudEndpoints.disconnect,
  });
  cloud({
    method: 'GET',
    url: '/v1/cloud/plugins/github/connections/:id/repositories',
    ...cloudEndpoints.repos,
  });
  cloud({
    method: 'POST',
    url: '/v1/cloud/plugins/github/connections/:id/operations',
    ...cloudEndpoints.githubOperation,
  });
  cloud({
    method: 'POST',
    url: '/v1/cloud/plugins/github/connections/:id/graphql',
    ...cloudEndpoints.githubGraphQLOperation,
  });
  cloud({
    method: 'GET',
    url: '/v1/cloud/plugins/notion/connections/:id/pages',
    ...cloudEndpoints.pages,
  });
  cloud({ method: 'GET', url: '/v1/projects/github/repositories', ...cloudEndpoints.projects });

  const mcp = tenantGroup('MCP');
  mcp({ method: 'GET', url: '/v1/local/mcp/servers', ...mcpEndpoints.list });
  mcp({ method: 'POST', url: '/v1/local/mcp/servers', ...mcpEndpoints.connect });
  mcp({ method: 'DELETE', url: '/v1/local/mcp/servers/:name', ...mcpEndpoints.disconnect });
  mcp({ method: 'GET', url: '/v1/mcp/servers', ...mcpEndpoints.tenantList });
  mcp({ method: 'POST', url: '/v1/mcp/servers', ...mcpEndpoints.tenantConnect });
  mcp({ method: 'DELETE', url: '/v1/mcp/servers/:name', ...mcpEndpoints.tenantDisconnect });
  mcp({ method: 'GET', url: '/v1/mcp/capabilities', ...mcpEndpoints.capabilities });
  mcp({ method: 'POST', url: '/v1/mcp/oauth', bodyLimit: 4096, ...mcpEndpoints.startOAuth });
  mcp({
    method: 'POST',
    url: '/v1/mcp/oauth/:id/complete',
    bodyLimit: 12000,
    ...mcpEndpoints.completeOAuth,
  });

  const plugins = tenantGroup('Plugins');
  const personalWhatsApp = '/v1/agents/:agentId/plugins/personal-whatsapp';
  plugins({ method: 'GET', url: personalWhatsApp, ...personalWhatsAppEndpoints.get });
  plugins({ method: 'POST', url: personalWhatsApp, ...personalWhatsAppEndpoints.connect });
  plugins({ method: 'DELETE', url: personalWhatsApp, ...personalWhatsAppEndpoints.disconnect });
  plugins({ method: 'GET', url: '/v1/local/plugins', ...mcpEndpoints.official });
  plugins({ method: 'POST', url: '/v1/local/plugins/:plugin', ...mcpEndpoints.connectOfficial });
  plugins({
    method: 'GET',
    url: '/v1/local/plugins/:plugin/accounts/:name/tools',
    ...mcpEndpoints.tools,
  });

  const imports = tenantGroup('Local Imports');
  imports({ method: 'GET', url: '/v1/local/imports/:source', ...mcpEndpoints.preview });
  imports({ method: 'POST', url: '/v1/local/imports/:source', ...mcpEndpoints.apply });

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
  llm({
    method: 'POST',
    url: '/v1/agents/:id/conversations/:conversationId/browser-claims',
    config: { useReplicaLease: false },
    ...claimBrowserEndpoint,
  });
  llm({
    method: 'POST',
    url: '/v1/agents/:id/conversations/:conversationId/browser-results',
    bodyLimit: 128_000,
    config: { useReplicaLease: false },
    ...answerBrowserEndpoint,
  });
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
    method: 'GET',
    url: '/v1/agents/:agentId/conversations/:conversationId/diff',
    ...conversationEndpoints.readDiff,
  });

  control({
    method: 'POST',
    url: '/v1/agents/:agentId/conversations/:conversationId/control',
    ...turnEndpoints.updateConversationControl,
  });

  const artifacts = tenantGroup('Artifacts');
  const conversationArtifacts = '/v1/agents/:agentId/conversations/:conversationId/artifacts';
  artifacts({ method: 'GET', url: conversationArtifacts, ...artifactEndpoints.list });
  artifacts({
    method: 'GET',
    url: `${conversationArtifacts}/:artifactId/versions/:version`,
    ...artifactEndpoints.version,
  });
  artifacts({
    method: 'GET',
    url: `${conversationArtifacts}/:artifactId/versions/:version/document`,
    ...artifactEndpoints.document,
  });
  artifacts({
    method: 'PATCH',
    url: `${conversationArtifacts}/:artifactId`,
    ...artifactEndpoints.visibility,
  });
  system({
    method: 'GET',
    url: '/v1/public-artifacts/:token',
    config: { publicAccess: true },
    ...artifactEndpoints.published,
  });
  artifacts({
    method: 'GET',
    url: `${conversationArtifacts}/:artifactId/versions/:version/preview`,
    ...artifactEndpoints.preview,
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
