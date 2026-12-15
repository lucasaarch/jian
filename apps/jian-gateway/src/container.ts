import { dirname, join } from 'node:path';
import { asClass, asFunction, asValue, createContainer, InjectionMode, Lifetime } from 'awilix';
import { CreateAgent } from './core/agents/create-agent.js';
import { DeleteAgent } from './core/agents/delete-agent.js';
import { instructionTools } from './core/agents/instruction-tools.js';
import { ReadAgents } from './core/agents/read-agents.js';
import { UpdateAgent } from './core/agents/update-agent.js';
import { ReadGatewayCatalog } from './core/catalog/read-gateway-catalog.js';
import { peerTools } from './core/communications/agents.js';
import { FollowGatewayEvents } from './core/events/follow-gateway-events.js';
import { GenerateImage, generatedImageTypes } from './core/images/generate-image.js';
import { LocalImports } from './core/imports/local-imports.js';
import { JianGateway } from './core/jian-gateway.js';
import { CompleteAgentChat } from './core/llm/complete-agent-chat.js';
import { CompleteChat } from './core/llm/complete-chat.js';
import { GenerateConversationTitle } from './core/llm/generate-conversation-title.js';
import { ListProviderModels } from './core/llm/list-provider-models.js';
import { ReadLlmConversations } from './core/llm/read-llm-conversations.js';
import { ReadLlmUsage } from './core/llm/read-llm-usage.js';
import { StreamAgentTurn } from './core/llm/stream-agent-turn.js';
import { ConversationAudio, generatedAudioTypes } from './core/media/audio.js';
import { LiveConversation } from './core/media/live-conversation.js';
import { AgentMemories } from './core/memories/agent-memories.js';
import { Marketplace } from './core/plugins/marketplace.js';
import { CodexDeviceLogin } from './core/providers/codex-device-login.js';
import { ConnectProvider } from './core/providers/connect-provider.js';
import { ManageProviders } from './core/providers/manage-providers.js';
import { AgentRuntime } from './core/runtime/agent-runtime.js';
import { GatewayDefaults } from './core/settings/gateway-defaults.js';
import { AgentSkills } from './core/skills/agent-skills.js';
import { WorkspaceSkills } from './core/skills/workspace-skills.js';
import { EnsureLocalTenant } from './core/tenancy/ensure-local-tenant.js';
import { ProvisionTenant } from './core/tenancy/provision-tenant.js';
import { ResolveTenant } from './core/tenancy/resolve-tenant.js';
import { WebSearch } from './core/web-search/web-search.js';
import { createChannelFeature } from './platform/channels/channel-feature.js';
import type { JianGatewayConfig } from './platform/config/config.js';
import { PostgresAgentRepository } from './platform/database/postgres-agent-repository.js';
import { PostgresAgentSkillPreferences } from './platform/database/postgres-agent-skill-preferences.js';
import { PostgresAutonomyStore } from './platform/database/postgres-autonomy-store.js';
import { PostgresConversationFiles } from './platform/database/postgres-conversation-files.js';
import { PostgresDatabase } from './platform/database/postgres-database.js';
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
import { AgentsController } from './platform/http/controllers/agents-controller.js';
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
import { JianHttpServer } from './platform/http/jian-http-server.js';
import { LocalInstallationReader } from './platform/imports/local-installation-reader.js';
import { ProviderModelGatewayAdapter } from './platform/llm/provider-model-gateway.js';
import { JianLogger } from './platform/logging/jian-logger.js';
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

export function createJianContainer(config: JianGatewayConfig) {
  const container = createContainer({ injectionMode: InjectionMode.PROXY });
  const authenticatedLocal = Boolean(config.JIAN_LOCAL_ACCESS_TOKEN);
  const localCoding =
    config.TENANCY_MODE === 'local' &&
    (authenticatedLocal || ['127.0.0.1', '::1', 'localhost'].includes(config.HOST));

  container.register({
    config: asValue(config),
    shards: asFunction(({ logger }) =>
      config.JIAN_REDIS_URL && config.JIAN_REPLICA_URL && config.JIAN_MASTER_KEY
        ? new RedisShards(
            config.JIAN_REDIS_URL,
            config.JIAN_REPLICA_URL,
            config.JIAN_MASTER_KEY,
            config.TENANCY_MODE,
            logger,
          )
        : undefined,
    ).singleton(),
    masterKeyring: asFunction(
      ({ config: gatewayConfig }: { config: JianGatewayConfig }) =>
        new MasterKeyring(gatewayConfig.JIAN_MASTER_KEY),
    ).singleton(),
    destination: asValue(undefined),
    logger: asClass(JianLogger).setLifetime(Lifetime.SINGLETON),
    performanceMonitor: asClass(JianPerformanceMonitor).setLifetime(Lifetime.SINGLETON),
    database: asClass(PostgresDatabase).setLifetime(Lifetime.SINGLETON),
    gatewayCatalogRepository: asClass(PostgresGatewayCatalogRepository).setLifetime(
      Lifetime.SINGLETON,
    ),
    readGatewayCatalog: asClass(ReadGatewayCatalog).setLifetime(Lifetime.SINGLETON),
    gatewayEventRepository: asClass(PostgresGatewayEventRepository).setLifetime(Lifetime.SINGLETON),
    followGatewayEvents: asClass(FollowGatewayEvents).setLifetime(Lifetime.SINGLETON),
    tenantRepository: asClass(PostgresTenantRepository).setLifetime(Lifetime.SINGLETON),
    tenantTokenCodec: asClass(JianTenantTokenCodec).setLifetime(Lifetime.SINGLETON),
    ensureLocalTenant: asClass(EnsureLocalTenant).setLifetime(Lifetime.SINGLETON),
    provisionTenant: asClass(ProvisionTenant).setLifetime(Lifetime.SINGLETON),
    resolveTenant: asClass(ResolveTenant).setLifetime(Lifetime.SINGLETON),
    providerRepository: asClass(PostgresProviderRepository).setLifetime(Lifetime.SINGLETON),
    connectProvider: asClass(ConnectProvider).setLifetime(Lifetime.SINGLETON),
    manageProviders: asClass(ManageProviders).setLifetime(Lifetime.SINGLETON),
    codexDeviceAuthenticator: asClass(CodexDeviceAuthenticatorAdapter).setLifetime(
      Lifetime.SINGLETON,
    ),
    codexDeviceLogin: asClass(CodexDeviceLogin).setLifetime(Lifetime.SINGLETON),
    tenancyMode: asValue(config.TENANCY_MODE),
    agentRepository: asClass(PostgresAgentRepository).setLifetime(Lifetime.SINGLETON),
    createAgent: asClass(CreateAgent).setLifetime(Lifetime.SINGLETON),
    readAgents: asClass(ReadAgents).setLifetime(Lifetime.SINGLETON),
    updateAgent: asClass(UpdateAgent).setLifetime(Lifetime.SINGLETON),
    deleteAgent: asClass(DeleteAgent).setLifetime(Lifetime.SINGLETON),
    providerModelGateway: asClass(ProviderModelGatewayAdapter).setLifetime(Lifetime.SINGLETON),
    conversationRepository: asClass(PostgresLlmConversationRepository).setLifetime(
      Lifetime.SINGLETON,
    ),
    marketplace: asFunction(
      ({ database }) =>
        new Marketplace(
          new GitHubMarketplaceReader(),
          new PostgresMarketplaceSkills(database),
          skillDocument,
        ),
    ).singleton(),
    marketplaceController: asClass(MarketplaceController).singleton(),
    memoryRepository: asClass(PostgresMemoryRepository).singleton(),
    agentMemories: asClass(AgentMemories).singleton(),
    memoriesController: asClass(MemoriesController).singleton(),
    completeChat: asClass(CompleteChat).setLifetime(Lifetime.SINGLETON),
    generateConversationTitle: asClass(GenerateConversationTitle).singleton(),
    completeAgentChat: asClass(CompleteAgentChat).setLifetime(Lifetime.SINGLETON),
    listProviderModels: asClass(ListProviderModels).setLifetime(Lifetime.SINGLETON),
    localImportStore: asClass(PostgresLocalImportStore).singleton(),
    workspaceSkills: asFunction(
      ({ database }) =>
        new WorkspaceSkills(new PostgresWorkspaceSkillStore(database), skillDocument),
    ).singleton(),
    agentSkillPreferences: asClass(PostgresAgentSkillPreferences).singleton(),
    agentSkills: asFunction(
      ({ agentSkillPreferences, database, channelFeature }) =>
        new AgentSkills(
          agentSkillPreferences,
          new PostgresWorkspaceSkillStore(database),
          channelFeature.hasPersonalWhatsApp,
        ),
    ).singleton(),
    agentSkillsController: asClass(AgentSkillsController).singleton(),
    codingWorkspace: asFunction(() =>
      localCoding
        ? new LocalCodingWorkspace(
            join(dirname(config.DATABASE_DIR), 'workspace'),
            config.JIAN_CODING_SHELL ?? authenticatedLocal,
            authenticatedLocal,
          )
        : undefined,
    )
      .singleton()
      .disposer((workspace) => workspace?.close()),
    localImportSourceReader: asFunction(() => new LocalInstallationReader()).singleton(),
    localImports: asClass(LocalImports).singleton(),
    jianCloudStore: asClass(PostgresJianCloudStore).singleton(),
    jianCloud: asFunction(
      ({ jianCloudStore }) =>
        new JianCloud(
          config.JIAN_CLOUD_URL ?? 'https://cloud.usejian.app',
          jianCloudStore,
          config.TENANCY_MODE === 'cloud' || !!config.JIAN_LOCAL_ACCESS_TOKEN,
        ),
    ).singleton(),
    jianCloudController: asClass(JianCloudController).singleton(),
    localImportsController: asClass(LocalImportsController).singleton(),
    workspaceSkillsController: asClass(WorkspaceSkillsController).singleton(),
    toolCatalog: asFunction(
      ({ localImportStore, logger, tenancyMode }) =>
        new McpCatalog(localImportStore, logger, tenancyMode),
    ).singleton(),
    mcpProgram: asFunction(() => new QuickJsMcpProgram()).singleton(),
    gatewayDefaultsStore: asClass(PostgresGatewayDefaultsStore).singleton(),
    gatewayDefaults: asClass(GatewayDefaults).singleton(),
    gatewayDefaultsController: asClass(GatewayDefaultsController).singleton(),
    webSearchStore: asClass(PostgresWebSearchStore).singleton(),
    webSearchGateway: asFunction(() => new SearchProviderAdapter()).singleton(),
    webSearch: asClass(WebSearch).singleton(),
    webSearchController: asClass(WebSearchController).singleton(),
    generatedImageStore: asFunction(
      ({ database }) => new PostgresGeneratedMediaStore(database.db, 'image', generatedImageTypes),
    ).singleton(),
    generatedAudioStore: asFunction(
      ({ database }) => new PostgresGeneratedMediaStore(database.db, 'audio', generatedAudioTypes),
    ).singleton(),
    audioGateway: asFunction(({ providerModelGateway }) => providerModelGateway).singleton(),
    conversationAudio: asClass(ConversationAudio).singleton(),
    audioController: asClass(AudioController).singleton(),
    liveVoiceGateway: asClass(LiveVoiceGatewayAdapter).singleton(),
    liveConversation: asClass(LiveConversation).singleton(),
    liveCallHistory: asClass(PostgresLiveCallHistory).singleton(),
    liveVoiceController: asClass(LiveVoiceController).singleton(),
    imageGenerationGateway: asFunction(
      ({ providerModelGateway }: { providerModelGateway: ProviderModelGatewayAdapter }) =>
        providerModelGateway,
    ).singleton(),
    generateImage: asClass(GenerateImage).singleton(),
    generatedImagesController: asClass(GeneratedImagesController).singleton(),
    runCommunication: asFunction(({ database, gatewayDefaults }) =>
      communicationRunner({
        database,
        gatewayDefaults,
        stream: () => container.resolve<StreamAgentTurn>('streamAgentTurn'),
      }),
    ).singleton(),
    groups: asClass(PostgresGroups).singleton(),
    scheduleFeature: asFunction(({ database, runCommunication, logger }) =>
      registerSchedules({ database, runner: runCommunication, logger }),
    ).singleton(),
    channelFeature: asFunction(createChannelFeature).singleton(),
    backgroundServices: asFunction(({ channelFeature, scheduleFeature }) => [
      channelFeature,
      scheduleFeature.worker,
    ]).singleton(),
    groupsController: asClass(GroupsController).singleton(),
    autonomyStore: asClass(PostgresAutonomyStore).singleton(),
    autonomyController: asClass(AutonomyController).singleton(),
    conversationFiles: asFunction(
      ({ database }) => new PostgresConversationFiles(database.db),
    ).singleton(),
    conversationFilesController: asClass(ConversationFilesController).singleton(),
    agentRuntime: asFunction(
      ({
        jianCloud,
        conversationFiles,
        completeChat,
        toolCatalog,
        localImportStore,
        mcpProgram,
        webSearch,
        generateImage,
        conversationAudio,
        agentMemories,
        workspaceSkills,
        codingWorkspace,
        autonomyStore,
        runCommunication,
        scheduleFeature,
        channelFeature,
        readAgents,
        agentRepository,
        updateAgent,
        agentSkills,
      }) =>
        new AgentRuntime(
          completeChat,
          toolCatalog,
          localImportStore,
          mcpProgram,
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
              instructionTools(agentRepository, updateAgent, tenantId, agentId, signal),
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
        ),
    ).singleton(),
    streamAgentTurn: asClass(StreamAgentTurn).setLifetime(Lifetime.SINGLETON),
    readLlmConversations: asClass(ReadLlmConversations).setLifetime(Lifetime.SINGLETON),
    readLlmUsage: asClass(ReadLlmUsage).setLifetime(Lifetime.SINGLETON),
    agentsController: asClass(AgentsController).setLifetime(Lifetime.SINGLETON),
    gatewayCatalogController: asClass(GatewayCatalogController).setLifetime(Lifetime.SINGLETON),
    gatewayEventsController: asClass(GatewayEventsController).setLifetime(Lifetime.SINGLETON),
    llmController: asClass(LlmController).setLifetime(Lifetime.SINGLETON),
    healthController: asClass(HealthController).setLifetime(Lifetime.SINGLETON),
    tenantProvisioningController: asClass(TenantProvisioningController).setLifetime(
      Lifetime.SINGLETON,
    ),
    providersController: asClass(ProvidersController).setLifetime(Lifetime.SINGLETON),
    controllers: asFunction(
      ({
        agentsController,
        autonomyController,
        groupsController,
        scheduleFeature,
        channelFeature,
        agentSkillsController,
        gatewayCatalogController,
        gatewayDefaultsController,
        gatewayEventsController,
        llmController,
        healthController,
        tenantProvisioningController,
        providersController,
        jianCloudController,
        localImportsController,
        workspaceSkillsController,
        webSearchController,
        generatedImagesController,
        conversationFilesController,
        audioController,
        liveVoiceController,
        marketplaceController,
        memoriesController,
      }) => [
        healthController,
        autonomyController,
        groupsController,
        ...channelFeature.controllers,
        scheduleFeature.controller,
        agentsController,
        agentSkillsController,
        gatewayCatalogController,
        gatewayDefaultsController,
        gatewayEventsController,
        tenantProvisioningController,
        providersController,
        llmController,
        jianCloudController,
        localImportsController,
        workspaceSkillsController,
        webSearchController,
        generatedImagesController,
        conversationFilesController,
        audioController,
        liveVoiceController,
        marketplaceController,
        memoriesController,
      ],
    ).singleton(),
    httpServer: asClass(JianHttpServer).setLifetime(Lifetime.SINGLETON),
    jianGateway: asClass(JianGateway).setLifetime(Lifetime.SINGLETON),
  });

  return container;
}
