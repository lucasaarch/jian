import type { CommunicationRunner } from '../../core/communications/runner.js';
import type { ConversationAudio } from '../../core/media/audio.js';
import type { Logger } from '../../core/ports/index.js';
import type { JianDatabase } from '../database/postgres-database.js';
import { ChannelsController } from '../http/controllers/channels-controller.js';
import { OpenAiChannelController } from '../http/controllers/openai-channel-controller.js';
import type { MasterKeyring } from '../security/master-keyring.js';
import { ChannelService } from './channel-service.js';

export function createChannelFeature({
  database,
  masterKeyring,
  runCommunication,
  conversationAudio,
  logger,
}: {
  database: { db: JianDatabase };
  masterKeyring: MasterKeyring;
  runCommunication: CommunicationRunner;
  conversationAudio: ConversationAudio;
  logger: Logger;
}) {
  const service = new ChannelService(
    database,
    masterKeyring,
    runCommunication,
    logger,
    conversationAudio,
  );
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
