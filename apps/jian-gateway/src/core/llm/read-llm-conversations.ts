import type { Agents } from '#gateway/features/agents/management.js';
import type { LlmConversationChanges, LlmConversationRepository } from './conversation-ports.js';
import { LlmConversationNotFoundError } from './conversation-ports.js';

export class ReadLlmConversations {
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

  async list(tenantId: string, agentId: string, includeArchived?: boolean) {
    await this.readAgents.find(tenantId, agentId);
    return this.conversationRepository.list(tenantId, agentId, includeArchived);
  }

  async update(
    tenantId: string,
    agentId: string,
    conversationId: string,
    changes: LlmConversationChanges,
  ) {
    await this.readAgents.find(tenantId, agentId);
    if (!(await this.conversationRepository.update(tenantId, agentId, conversationId, changes)))
      throw new LlmConversationNotFoundError();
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
