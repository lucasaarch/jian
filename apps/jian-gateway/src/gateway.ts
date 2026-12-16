/**
 * Assemble the server, workers, and the features that still use their existing controllers.
 *
 * App bootstrap supplies Agents, its route registrar, and the database. The
 * services and workers here share those instances. OpenAPI uses the same ordered route list
 * as the live server. Constructors prepare dependencies, then the Gateway lifecycle starts
 * migrations, listeners, and workers and releases them in shutdown order.
 */
import { dirname, join } from 'node:path';
import type { LegacyAgents } from '#gateway/platform/database/legacy-agents.js';
import type { LegacyDatabase } from '#gateway/platform/database/legacy-database.js';
import type { JianGatewayConfig } from './config.js';
import { instructionTools } from './core/agents/instruction-tools.js';
import { ReadGatewayCatalog } from './core/catalog/read-gateway-catalog.js';
import { peerTools } from './core/communications/agents.js';
import { FollowGatewayEvents } from './core/events/follow-gateway-events.js';
import {
  GenerateImage,
  generatedImageTypes,
  type ImageGenerationGateway,
} from './core/images/generate-image.js';
import { type LocalImportSourceReader, LocalImports } from './core/imports/local-imports.js';
import { JianGateway } from './core/jian-gateway.js';
import { CompleteAgentChat } from './core/llm/complete-agent-chat.js';
import { CompleteChat } from './core/llm/complete-chat.js';
import { GenerateConversationTitle } from './core/llm/generate-conversation-title.js';
import { ListProviderModels } from './core/llm/list-provider-models.js';
import type { ProviderModelGateway } from './core/llm/ports.js';
import { ReadLlmConversations } from './core/llm/read-llm-conversations.js';
import { ReadLlmUsage } from './core/llm/read-llm-usage.js';
import { StreamAgentTurn } from './core/llm/stream-agent-turn.js';
import { type AudioGateway, ConversationAudio, generatedAudioTypes } from './core/media/audio.js';
import { LiveConversation } from './core/media/live-conversation.js';
import { AgentMemories } from './core/memories/agent-memories.js';
import { Marketplace } from './core/plugins/marketplace.js';
import { CodexDeviceLogin } from './core/providers/codex-device-login.js';
import { ConnectProvider } from './core/providers/connect-provider.js';
import { ManageProviders } from './core/providers/manage-providers.js';
import type { CodexDeviceAuthenticator } from './core/providers/ports.js';
import { AgentRuntime } from './core/runtime/agent-runtime.js';
import { GatewayDefaults } from './core/settings/gateway-defaults.js';
import { AgentSkills } from './core/skills/agent-skills.js';
import { WorkspaceSkills } from './core/skills/workspace-skills.js';
import { EnsureLocalTenant } from './core/tenancy/ensure-local-tenant.js';
import { ProvisionTenant } from './core/tenancy/provision-tenant.js';
import { ResolveTenant, type ResolveTenantUseCase } from './core/tenancy/resolve-tenant.js';
import { WebSearch, type WebSearchGateway } from './core/web-search/web-search.js';
import { createChannelFeature } from './platform/channels/channel-feature.js';
import { PostgresAgentSkillPreferences } from './platform/database/postgres-agent-skill-preferences.js';
import { PostgresAutonomyStore } from './platform/database/postgres-autonomy-store.js';
import { PostgresConversationFiles } from './platform/database/postgres-conversation-files.js';
import { PostgresGatewayCatalogRepository } from './platform/database/postgres-gateway-catalog-repository.js';
import { PostgresGatewayDefaultsStore } from './platform/database/postgres-gateway-defaults-store.js';
import { PostgresGatewayEventRepository } from './platform/database/postgres-gateway-event-repository.js';
import { PostgresGeneratedMediaStore } from './platform/database/postgres-generated-media-store.js';
import { PostgresGroups } from './platform/database/postgres-groups.js';
import { PostgresJianCloudStore } from './platform/database/postgres-jian-cloud-store.js';
import { PostgresLiveCallHistory } from './platform/database/postgres-live-call-history.js';
import { PostgresLlmConversationRepository } from './platform/database/postgres-llm-conversation-repository.js';
import { PostgresLocalImportStore } from './platform/database/postgres-local-import-store.js';
import { PostgresMarketplaceSkills } from './platform/database/postgres-marketplace-skills.js';
import { PostgresMemoryRepository } from './platform/database/postgres-memory-repository.js';
import { PostgresProviderRepository } from './platform/database/postgres-provider-repository.js';
import { PostgresTenantRepository } from './platform/database/postgres-tenant-repository.js';
import { PostgresWebSearchStore } from './platform/database/postgres-web-search-store.js';
import { PostgresWorkspaceSkillStore } from './platform/database/postgres-workspace-skill-store.js';
import { communicationRunner } from './platform/database/run-communication.js';
import { AgentSkillsController } from './platform/http/controllers/agent-skills-controller.js';
import { AudioController } from './platform/http/controllers/audio-controller.js';
import { AutonomyController } from './platform/http/controllers/autonomy-controller.js';
import { ConversationFilesController } from './platform/http/controllers/conversation-files-controller.js';
import { GatewayCatalogController } from './platform/http/controllers/gateway-catalog-controller.js';
import { GatewayDefaultsController } from './platform/http/controllers/gateway-defaults-controller.js';
import { GatewayEventsController } from './platform/http/controllers/gateway-events-controller.js';
import { GeneratedImagesController } from './platform/http/controllers/generated-images-controller.js';
import { GroupsController } from './platform/http/controllers/groups-controller.js';
import { HealthController } from './platform/http/controllers/health-controller.js';
import { JianCloudController } from './platform/http/controllers/jian-cloud-controller.js';
import { LiveVoiceController } from './platform/http/controllers/live-voice-controller.js';
import { LlmController } from './platform/http/controllers/llm-controller.js';
import { LocalImportsController } from './platform/http/controllers/local-imports-controller.js';
import { MarketplaceController } from './platform/http/controllers/marketplace-controller.js';
import { MemoriesController } from './platform/http/controllers/memories-controller.js';
import { ProvidersController } from './platform/http/controllers/providers-controller.js';
import { TenantProvisioningController } from './platform/http/controllers/tenant-provisioning-controller.js';
import { WebSearchController } from './platform/http/controllers/web-search-controller.js';
import { WorkspaceSkillsController } from './platform/http/controllers/workspace-skills-controller.js';
import type { HttpController } from './platform/http/http-controller.js';
import { JianHttpServer } from './platform/http/jian-http-server.js';
import { LocalInstallationReader } from './platform/imports/local-installation-reader.js';
import { ProviderModelGatewayAdapter } from './platform/llm/provider-model-gateway.js';
import { LiveVoiceGatewayAdapter } from './platform/media/live/gateway.js';
import { JianPerformanceMonitor } from './platform/observability/jian-performance-monitor.js';
import { GitHubMarketplaceReader } from './platform/plugins/github-marketplace-reader.js';
import { JianCloud } from './platform/plugins/jian-cloud.js';
import { jianCloudTools } from './platform/plugins/jian-cloud-tools.js';
import { CodexDeviceAuthenticatorAdapter } from './platform/providers/codex-device-authenticator.js';
import { RedisShards } from './platform/redis/shards.js';
import { LocalCodingWorkspace } from './platform/runtime/coding/local-coding-workspace.js';
import { McpCatalog } from './platform/runtime/mcp-catalog.js';
import { QuickJsMcpProgram } from './platform/runtime/quickjs-mcp-program.js';
import { skillDocument } from './platform/runtime/skill-document.js';
import { registerSchedules } from './platform/schedules/register-schedules.js';
import { MasterKeyring } from './platform/security/master-keyring.js';
import { JianTenantTokenCodec } from './platform/tenancy/jian-tenant-token-codec.js';
import { SearchProviderAdapter } from './platform/web-search/search-provider-adapter.js';

export type GatewayOverrides = {
  providerModelGateway?: ProviderModelGateway;
  audioGateway?: AudioGateway;
  imageGenerationGateway?: ImageGenerationGateway;
  webSearchGateway?: WebSearchGateway;
  localImportSourceReader?: LocalImportSourceReader;
  resolveTenant?: ResolveTenantUseCase;
  readGatewayCatalog?: Pick<ReadGatewayCatalog, 'execute'>;
  codexDeviceAuthenticator?: CodexDeviceAuthenticator;
  liveConversation?: Pick<LiveConversation, 'connect'>;
  createAgentRuntime?: (chat: CompleteChat) => AgentRuntime;
};

type GatewayDependencies = GatewayOverrides & {
  database: LegacyDatabase;
  ownsDatabase: boolean;
  readAgents: LegacyAgents;
  registerAppRoutes: HttpController['register'];
};

/**
 * Assemble the Gateway features and lifecycle around the database and Agents operations
 * supplied by app.ts. Borrowed databases remain open when this Gateway shuts down.
 */
export function createGateway(
  config: JianGatewayConfig,
  { database, ownsDatabase, readAgents, registerAppRoutes, ...overrides }: GatewayDependencies,
) {
  const masterKeyring = new MasterKeyring(config.JIAN_MASTER_KEY);
  const { db } = database;
  const performanceMonitor = new JianPerformanceMonitor();
  const shards =
    config.JIAN_REDIS_URL && config.JIAN_REPLICA_URL && config.JIAN_MASTER_KEY
      ? new RedisShards(
          config.JIAN_REDIS_URL,
          config.JIAN_REPLICA_URL,
          config.JIAN_MASTER_KEY,
          config.TENANCY_MODE,
        )
      : undefined;

  // Tenancy and provider access.
  const tenantRepository = new PostgresTenantRepository({ database });
  const tenantTokenCodec = new JianTenantTokenCodec();
  const ensureLocalTenant = new EnsureLocalTenant({ tenantRepository });
  const provisionTenant = new ProvisionTenant({ tenantRepository, tenantTokenCodec });
  const resolveTenant =
    overrides.resolveTenant ?? new ResolveTenant({ tenantRepository, tenantTokenCodec });
  const readGatewayCatalog =
    overrides.readGatewayCatalog ??
    new ReadGatewayCatalog({
      gatewayCatalogRepository: new PostgresGatewayCatalogRepository({ database }),
    });
  const followGatewayEvents = new FollowGatewayEvents({
    gatewayEventRepository: new PostgresGatewayEventRepository({ database }),
  });
  const providerRepository = new PostgresProviderRepository({ database, masterKeyring });
  const connectProvider = new ConnectProvider({ providerRepository });
  const manageProviders = new ManageProviders({ providerRepository });
  const codexDeviceLogin = new CodexDeviceLogin({
    codexDeviceAuthenticator:
      overrides.codexDeviceAuthenticator ?? new CodexDeviceAuthenticatorAdapter(),
    providerRepository,
  });

  // Conversation storage, provider adapters and media.
  const conversationRepository = new PostgresLlmConversationRepository({ database });
  const conversationFiles = new PostgresConversationFiles(db);
  const liveCallHistory = new PostgresLiveCallHistory({ database });
  const autonomyStore = new PostgresAutonomyStore({ database });
  const agentMemories = new AgentMemories({
    memoryRepository: new PostgresMemoryRepository({ database }),
    readAgents,
  });
  const modelAdapter = new ProviderModelGatewayAdapter({ database, masterKeyring });
  const providerModelGateway = overrides.providerModelGateway ?? modelAdapter;
  const completeChat = new CompleteChat({ providerModelGateway });
  const completeAgentChat = new CompleteAgentChat({ readAgents, completeChat, agentMemories });
  const generateConversationTitle = new GenerateConversationTitle({
    conversationRepository,
    completeChat,
  });
  const listProviderModels = new ListProviderModels({ providerModelGateway });
  const readLlmConversations = new ReadLlmConversations({ readAgents, conversationRepository });
  const readLlmUsage = new ReadLlmUsage({ readAgents, conversationRepository });
  const gatewayDefaultsStore = new PostgresGatewayDefaultsStore({ database });
  const webSearch = new WebSearch({
    webSearchStore: new PostgresWebSearchStore({ database, masterKeyring }),
    gatewayDefaultsStore,
    webSearchGateway: overrides.webSearchGateway ?? new SearchProviderAdapter(),
  });
  const gatewayDefaults = new GatewayDefaults({
    gatewayDefaultsStore,
    providerRepository,
    webSearch,
  });
  const generatedAudioStore = new PostgresGeneratedMediaStore(db, 'audio', generatedAudioTypes);
  const audioGateway = overrides.audioGateway ?? modelAdapter;
  const conversationAudio = new ConversationAudio({
    gatewayDefaults,
    audioGateway,
    generatedAudioStore,
  });
  const generatedImageStore = new PostgresGeneratedMediaStore(db, 'image', generatedImageTypes);
  const imageGenerationGateway = overrides.imageGenerationGateway ?? modelAdapter;
  const generateImage = new GenerateImage({
    gatewayDefaults,
    imageGenerationGateway,
    generatedImageStore,
  });

  // Integrations and agent tools.
  const authenticatedLocal = Boolean(config.JIAN_LOCAL_ACCESS_TOKEN);
  const localCoding =
    config.TENANCY_MODE === 'local' &&
    (authenticatedLocal || ['127.0.0.1', '::1', 'localhost'].includes(config.HOST));
  const codingWorkspace = localCoding
    ? new LocalCodingWorkspace(
        join(dirname(config.DATABASE_DIR), 'workspace'),
        config.JIAN_CODING_SHELL ?? authenticatedLocal,
        authenticatedLocal,
      )
    : undefined;
  const localImportStore = new PostgresLocalImportStore({ database, masterKeyring });
  const localImports = new LocalImports({
    localImportSourceReader: overrides.localImportSourceReader ?? new LocalInstallationReader(),
    localImportStore,
  });
  const jianCloud = new JianCloud(
    config.JIAN_CLOUD_URL ?? 'https://cloud.usejian.app',
    new PostgresJianCloudStore({ database, masterKeyring }),
    config.TENANCY_MODE === 'cloud' || authenticatedLocal,
  );
  const marketplace = new Marketplace(
    new GitHubMarketplaceReader(),
    new PostgresMarketplaceSkills(database),
    skillDocument,
  );
  const toolCatalog = new McpCatalog(localImportStore, config.TENANCY_MODE);
  const workspaceSkillStore = new PostgresWorkspaceSkillStore(database);
  const workspaceSkills = new WorkspaceSkills(workspaceSkillStore, skillDocument);

  // Channels and schedules invoke the same turn runner that supplies their tools.
  // Resolve that reference only when handling work, after app composition has finished.
  const runCommunication = communicationRunner({
    database,
    gatewayDefaults,
    stream: () => streamAgentTurn,
  });
  const channelFeature = createChannelFeature({
    database,
    masterKeyring,
    runCommunication,
    conversationAudio,
  });
  const scheduleFeature = registerSchedules({ database, runner: runCommunication });
  const groups = new PostgresGroups({ database, runCommunication });
  const agentSkills = new AgentSkills(
    new PostgresAgentSkillPreferences({ database }),
    workspaceSkillStore,
    channelFeature.hasPersonalWhatsApp,
  );
  const agentRuntime =
    overrides.createAgentRuntime?.(completeChat) ??
    new AgentRuntime(
      completeChat,
      toolCatalog,
      localImportStore,
      new QuickJsMcpProgram(),
      webSearch,
      generateImage,
      conversationAudio,
      agentMemories,
      {
        workspaceSkills,
        agentSkills,
        coding: codingWorkspace,
        autonomyStore,
        conversationFiles,
        audioReader: conversationAudio,
        instructions: ({ tenantId, agentId }, signal) =>
          instructionTools(readAgents, tenantId, agentId, signal),
        communications: async (scope, signal, attach) => {
          const { tenantId, agentId, source } = scope;
          return [
            ...(tenantId === 'local' && !source
              ? await channelFeature.personalTools({ tenantId, agentId }, signal, {
                  attach,
                  read: (id: string) => conversationFiles.read(scope, id),
                })
              : []),
            ...(!source ? await jianCloudTools(jianCloud, tenantId) : []),
            ...scheduleFeature.forAgent(tenantId, agentId, signal),
            ...channelFeature.tools(tenantId, agentId, signal),
            ...peerTools(readAgents, runCommunication, tenantId, agentId, signal),
          ];
        },
      },
    );
  const streamAgentTurn = new StreamAgentTurn({
    readAgents,
    completeChat,
    conversationRepository,
    generateConversationTitle,
    agentRuntime,
    gatewayDefaults,
  });
  const liveConversation =
    overrides.liveConversation ??
    new LiveConversation({
      readAgents,
      readLlmConversations,
      gatewayDefaults,
      streamAgentTurn,
      liveVoiceGateway: new LiveVoiceGatewayAdapter({ providerModelGateway: modelAdapter }),
      liveCallHistory,
      completeChat,
    });

  // Register the same routes for the live server and the exported API contract.
  const httpServer = new JianHttpServer({
    config,
    shards,
    resolveTenant,
    controllers: [
      new HealthController(),
      new AutonomyController({ autonomyStore }),
      new GroupsController({ groups }),
      ...channelFeature.controllers,
      scheduleFeature.controller,
      { register: registerAppRoutes },
      new AgentSkillsController({ agentSkills }),
      new GatewayCatalogController({ readGatewayCatalog }),
      new GatewayDefaultsController({ gatewayDefaults }),
      new GatewayEventsController({ followGatewayEvents }),
      new TenantProvisioningController({ config, provisionTenant }),
      new ProvidersController({ connectProvider, manageProviders, codexDeviceLogin }),
      new LlmController({
        completeChat,
        completeAgentChat,
        streamAgentTurn,
        generateConversationTitle,
        listProviderModels,
        readLlmConversations,
        readLlmUsage,
      }),
      new JianCloudController({ jianCloud }),
      new LocalImportsController({
        localImports,
        jianCloud,
        tenancyMode: config.TENANCY_MODE,
        toolCatalog,
      }),
      new WorkspaceSkillsController({ workspaceSkills }),
      new WebSearchController({ webSearch }),
      new GeneratedImagesController({ generatedImageStore, imageGenerationGateway }),
      new ConversationFilesController({ conversationFiles }),
      new AudioController({ readAgents, audioGateway, conversationAudio, generatedAudioStore }),
      new LiveVoiceController({ liveConversation }),
      new MarketplaceController({ marketplace }),
      new MemoriesController({ agentMemories }),
    ],
  });
  const gateway = new JianGateway({
    database: ownsDatabase
      ? database
      : { migrate: () => database.migrate(), close: async () => {} },
    httpServer,
    performanceMonitor,
    ensureLocalTenant,
    tenancyMode: config.TENANCY_MODE,
    codingWorkspace,
    backgroundServices: [channelFeature, scheduleFeature.worker],
  });

  return {
    gateway,
    httpServer,
    database,
    masterKeyring,
    provisionTenant,
    readAgents,
    resolveTenant,
    modelAdapter,
    gatewayDefaults,
    providerRepository,
    conversationRepository,
    localImportStore,
    runCommunication,
  };
}
