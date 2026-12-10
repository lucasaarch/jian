import { type Agent, composeAgentInstructions } from '../agents/agent.js';
import type { ReadAgentsUseCase } from '../agents/read-agents.js';
import type { ProviderKind } from '../providers/provider.js';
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
  return [
    `You are ${agent.name}.`,
    agent.description,
    composeAgentInstructions(agent.role, agent.instructions),
  ]
    .filter(Boolean)
    .join('\n\n');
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
  }: { readAgents: ReadAgentsUseCase; completeChat: CompleteChat }) {
    this.readAgents = readAgents;
    this.completeChat = completeChat;
  }

  private readonly readAgents: ReadAgentsUseCase;
  private readonly completeChat: CompleteChat;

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
    return {
      ...command,
      messages: [{ role: 'system' as const, content: agentBehavior(agent) }, ...command.messages],
    };
  }
}
