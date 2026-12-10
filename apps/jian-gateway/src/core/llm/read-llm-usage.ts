import type { ReadAgentsUseCase } from '../agents/read-agents.js';
import type { LlmConversationRepository } from './conversation-ports.js';

export class ReadLlmUsage {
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

  async execute(tenantId: string, days: number, agentId?: string) {
    if (!Number.isInteger(days) || days < 1 || days > 365)
      throw new Error('days must be between 1 and 365.');
    if (agentId) await this.readAgents.find(tenantId, agentId);
    return this.conversationRepository.usage({ tenantId, days, ...(agentId ? { agentId } : {}) });
  }
}
