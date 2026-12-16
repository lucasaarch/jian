import type { Agents } from '#gateway/features/agents/management.js';
import type { LlmConversationRepository } from './conversation-ports.js';

export class ReadLlmUsage {
  constructor({
    readAgents,
    conversationRepository,
  }: {
    readAgents: Pick<Agents, 'find' | 'list'>;
    conversationRepository: LlmConversationRepository;
  }) {
    this.readAgents = readAgents;
    this.conversationRepository = conversationRepository;
  }

  private readonly readAgents: Pick<Agents, 'find' | 'list'>;
  private readonly conversationRepository: LlmConversationRepository;

  async execute(tenantId: string, days: number, agentId?: string) {
    if (!Number.isInteger(days) || days < 1 || days > 365)
      throw new Error('days must be between 1 and 365.');
    if (agentId) await this.readAgents.find(tenantId, agentId);
    return this.conversationRepository.usage({ tenantId, days, ...(agentId ? { agentId } : {}) });
  }
}
