import type { CommunicationRunner } from '#gateway/core/communications/runner.js';
import type { ConversationAudio } from '#gateway/core/media/audio.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { ChannelsController } from '#gateway/platform/http/controllers/channels-controller.js';
import { OpenAiChannelController } from '#gateway/platform/http/controllers/openai-channel-controller.js';
import type { MasterKeyring } from '#gateway/platform/security/master-keyring.js';
import { ChannelService } from './channel-service.js';

export function createChannelFeature({
  database,
  masterKeyring,
  runCommunication,
  conversationAudio,
}: {
  database: { db: LegacyJianDatabase };
  masterKeyring: MasterKeyring;
  runCommunication: CommunicationRunner;
  conversationAudio: ConversationAudio;
}) {
  const service = new ChannelService(database, masterKeyring, runCommunication, conversationAudio);
  return {
    controllers: [new ChannelsController(service), new OpenAiChannelController(service)],
    tools: service.tools.bind(service),
    personalTools: service.personalTools.bind(service),
    hasPersonalWhatsApp: (tenantId: string, agentId: string) =>
      service.personalWhatsApp.hasLinkedAccount({ tenantId, agentId }),
    start: service.start.bind(service),
    stop: service.stop.bind(service),
  };
}
