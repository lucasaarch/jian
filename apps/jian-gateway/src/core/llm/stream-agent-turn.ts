import { composeAgentInstructions } from '../agents/agent.js';
import type { ReadAgentsUseCase } from '../agents/read-agents.js';
import type { ProviderKind } from '../providers/provider.js';
import { ArchivedAgentError } from './complete-agent-chat.js';
import type { CompleteChat } from './complete-chat.js';
import type { LlmConversationRepository, StartedLlmTurn } from './conversation-ports.js';
import { LlmConversationNotFoundError } from './conversation-ports.js';
import type { ChatContentPart, ChatMessage, ChatUsage, LlmEvent, LlmToolSpec } from './ports.js';

export interface StreamAgentTurnCommand {
  tenantId: string;
  agentId: string;
  conversationId?: string;
  provider: ProviderKind;
  accountId?: string;
  modelId: string;
  messages: ChatMessage[];
  tools?: LlmToolSpec[];
  maxOutputTokens?: number;
  temperature?: number;
  abortSignal?: AbortSignal;
}

export class StreamAgentTurn {
  constructor({
    readAgents,
    completeChat,
    conversationRepository,
  }: {
    readAgents: ReadAgentsUseCase;
    completeChat: CompleteChat;
    conversationRepository: LlmConversationRepository;
  }) {
    this.readAgents = readAgents;
    this.completeChat = completeChat;
    this.conversationRepository = conversationRepository;
  }

  private readonly readAgents: ReadAgentsUseCase;
  private readonly completeChat: CompleteChat;
  private readonly conversationRepository: LlmConversationRepository;

  async start(
    command: StreamAgentTurnCommand,
  ): Promise<{ conversationId: string; events: AsyncIterable<LlmEvent> }> {
    const agent = await this.readAgents.find(command.tenantId, command.agentId);
    if (agent.archived) throw new ArchivedAgentError();
    const behavior = [
      `You are ${agent.name}.`,
      agent.description,
      composeAgentInstructions(agent.role, agent.instructions),
    ]
      .filter(Boolean)
      .join('\n\n');
    this.completeChat.validateCommand({
      ...command,
      messages: [{ role: 'system', content: behavior }, ...command.messages],
    });
    const started = await this.conversationRepository.startTurn(command);
    if (!started) throw new LlmConversationNotFoundError();
    try {
      this.completeChat.validateCommand({
        ...command,
        messages: [{ role: 'system', content: behavior }, ...started.messages],
      });
    } catch (error) {
      await this.conversationRepository.failTurn(
        command.tenantId,
        started.runId,
        'The conversation context exceeds the request limit.',
      );
      throw error;
    }
    return {
      conversationId: started.conversationId,
      events: this.run({ command, started, behavior }),
    };
  }

  private async *run({
    command,
    started,
    behavior,
  }: {
    command: StreamAgentTurnCommand;
    started: StartedLlmTurn;
    behavior: string;
  }): AsyncIterable<LlmEvent> {
    yield { type: 'conversation', conversationId: started.conversationId };
    let text = '';
    let usage: ChatUsage = {
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      cachedInputTokens: null,
      costUsd: null,
    };
    const contentParts: ChatContentPart[] = [];
    let finishReason: string | undefined;
    try {
      const stream = this.completeChat.stream({
        tenantId: command.tenantId,
        provider: command.provider,
        accountId: command.accountId,
        modelId: command.modelId,
        messages: [{ role: 'system', content: behavior }, ...started.messages],
        tools: command.tools,
        maxOutputTokens: command.maxOutputTokens,
        temperature: command.temperature,
        abortSignal: command.abortSignal,
      });
      for await (const event of stream) {
        if (event.type === 'text-delta') {
          text += event.text;
          const previous = contentParts.at(-1);
          if (previous?.type === 'text') previous.text += event.text;
          else contentParts.push({ type: 'text', text: event.text });
        } else if (event.type === 'tool-call') {
          contentParts.push({
            type: 'tool-call',
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            input: event.input,
          });
        } else if (event.type === 'tool-result') {
          contentParts.push({
            type: 'tool-result',
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            output: event.output,
          });
        } else if (event.type === 'usage') {
          usage = event.usage;
        } else if (event.type === 'finish') {
          finishReason = event.reason;
        }
        if (
          event.type !== 'reasoning-delta' &&
          event.type !== 'finish' &&
          event.type !== 'conversation'
        ) {
          yield event;
        }
      }
      if (!finishReason) throw new Error('The provider ended without a finish event.');
      const assistantMessage: ChatMessage = {
        role: 'assistant',
        content: contentParts.length ? contentParts : text,
      };
      await this.conversationRepository.completeTurn({
        tenantId: command.tenantId,
        agentId: command.agentId,
        conversationId: started.conversationId,
        runId: started.runId,
        assistantMessage,
        output: text,
        usage,
      });
      yield { type: 'finish', reason: finishReason };
    } catch (error) {
      await this.conversationRepository.failTurn(
        command.tenantId,
        started.runId,
        command.abortSignal?.aborted
          ? 'The model request was interrupted.'
          : 'The model request failed.',
        command.abortSignal?.aborted ? 'interrupted' : 'failed',
      );
      throw error;
    }
  }
}
