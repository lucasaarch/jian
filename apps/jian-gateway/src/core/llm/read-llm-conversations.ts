import type { ReadAgentsUseCase } from '../agents/read-agents.js';
import type { LlmConversationRepository } from './conversation-ports.js';
import { LlmConversationNotFoundError } from './conversation-ports.js';

export class ReadLlmConversations {
  constructor({
    readAgents,
    conversationRepository,
  }: {
    readAgents: ReadAgentsUseCase;
    conversationRepository: LlmConversationRepository;
  }) {
    this.readAgents = readAgents;
    this.conversationRepository = conversationRepository;
  }

  private readonly readAgents: ReadAgentsUseCase;
  private readonly conversationRepository: LlmConversationRepository;

  async list(tenantId: string, agentId: string) {
    await this.readAgents.find(tenantId, agentId);
    return this.conversationRepository.list(tenantId, agentId);
  }

  async read(tenantId: string, agentId: string, conversationId: string, before?: string) {
    await this.readAgents.find(tenantId, agentId);
    const messages = await this.conversationRepository.read(
      tenantId,
      agentId,
      conversationId,
      before,
    );
    if (!messages) throw new LlmConversationNotFoundError();
    return messages;
  }

  async delete(tenantId: string, agentId: string, conversationId: string) {
    await this.readAgents.find(tenantId, agentId);
    const removed = await this.conversationRepository.delete(tenantId, agentId, conversationId);
    if (!removed) throw new LlmConversationNotFoundError();
  }
}
