import type { AgentMemories } from '#gateway/core/memories/agent-memories.js';
import type { ChatProviderKind as ProviderKind } from '#gateway/core/providers/provider.js';
import type { Agents } from '#gateway/features/agents/management.js';
import type { Agent } from '#gateway/features/agents/profile.js';
import type { CompleteChat } from './complete-chat.js';
import type { ChatCompletion, ChatMessage, LlmEvent, LlmToolSpec } from './ports.js';

export interface CompleteAgentChatCommand {
  tenantId: string;
  agentId: string;
  provider: ProviderKind;
  accountId?: string;
  modelId: string;
  messages: ChatMessage[];
  tools?: LlmToolSpec[];
  maxOutputTokens?: number;
  temperature?: number;
}

export function agentBehavior(agent: Agent): string {
  const identity = `You are ${agent.name}.`;
  const instructions = agent.instructions.trim();

  return instructions
    ? `${identity}\n\nAdditional instructions from the owner:\n${instructions}`
    : identity;
}

export class ArchivedAgentError extends Error {
  constructor() {
    super('Archived agents cannot be run.');
    this.name = 'ArchivedAgentError';
  }
}

export class CompleteAgentChat {
  constructor({
    readAgents,
    completeChat,
    agentMemories,
  }: {
    readAgents: Pick<Agents, 'find' | 'list'>;
    completeChat: CompleteChat;
    agentMemories?: AgentMemories;
  }) {
    this.readAgents = readAgents;
    this.completeChat = completeChat;
    this.agentMemories = agentMemories;
  }

  private readonly readAgents: Pick<Agents, 'find' | 'list'>;
  private readonly completeChat: CompleteChat;
  private readonly agentMemories: AgentMemories | undefined;

  async execute(command: CompleteAgentChatCommand): Promise<ChatCompletion> {
    const prepared = await this.prepare(command);
    return this.completeChat.execute(prepared);
  }

  async stream(
    command: CompleteAgentChatCommand & { abortSignal?: AbortSignal },
  ): Promise<AsyncIterable<LlmEvent>> {
    const prepared = await this.prepare(command);
    return this.completeChat.stream({ ...prepared, abortSignal: command.abortSignal });
  }

  private async prepare<T extends CompleteAgentChatCommand>(command: T): Promise<T> {
    const agent = await this.readAgents.find(command.tenantId, command.agentId);
    if (agent.archived) throw new ArchivedAgentError();
    const recall = await this.agentMemories?.recall(command, command.messages);
    const content = [agentBehavior(agent), recall].filter(Boolean).join('\n\n');
    return {
      ...command,
      messages: [{ role: 'system' as const, content }, ...command.messages],
    };
  }
}
