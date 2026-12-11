import type { ReadAgentsUseCase } from '../agents/read-agents.js';
import type { ProviderKind } from '../providers/provider.js';
import type { AgentRuntime } from '../runtime/agent-runtime.js';
import type { RuntimeToolName } from '../runtime/runtime-tools.js';
import { ArchivedAgentError, agentBehavior } from './complete-agent-chat.js';
import { type CompleteChat, InvalidChatRequestError } from './complete-chat.js';
import type { LlmConversationRepository, StartedLlmTurn } from './conversation-ports.js';
import { LlmConversationNotFoundError } from './conversation-ports.js';
import type { GenerateConversationTitle } from './generate-conversation-title.js';
import type {
  ChatMessage,
  ChatUsage,
  LlmEvent,
  LlmToolSpec,
  ProviderReasoningEffort,
  TurnModelOptions,
} from './ports.js';

export interface StreamAgentTurnCommand extends TurnModelOptions {
  tenantId: string;
  agentId: string;
  conversationId?: string;
  requestId?: string;
  provider: ProviderKind;
  accountId?: string;
  modelId: string;
  messages: ChatMessage[];
  tools?: LlmToolSpec[];
  runtimeTools?: RuntimeToolName[];
  maxOutputTokens?: number;
  temperature?: number;
  abortSignal?: AbortSignal;
}

export class StreamAgentTurn {
  constructor({
    readAgents,
    completeChat,
    conversationRepository,
    generateConversationTitle,
    agentRuntime,
  }: {
    readAgents: ReadAgentsUseCase;
    completeChat: CompleteChat;
    conversationRepository: LlmConversationRepository;
    generateConversationTitle: Pick<GenerateConversationTitle, 'saveInitial'>;
    agentRuntime: AgentRuntime;
  }) {
    this.readAgents = readAgents;
    this.completeChat = completeChat;
    this.conversationRepository = conversationRepository;
    this.generateConversationTitle = generateConversationTitle;
    this.agentRuntime = agentRuntime;
  }

  private readonly readAgents: ReadAgentsUseCase;
  private readonly agentRuntime: AgentRuntime;
  private readonly completeChat: CompleteChat;
  private readonly conversationRepository: LlmConversationRepository;
  private readonly generateConversationTitle: Pick<GenerateConversationTitle, 'saveInitial'>;

  async start(
    command: StreamAgentTurnCommand,
  ): Promise<{ conversationId: string; events: AsyncIterable<LlmEvent> }> {
    const agent = await this.readAgents.find(command.tenantId, command.agentId);
    if (agent.archived) throw new ArchivedAgentError();
    const behavior = agentBehavior(agent);
    if (command.tools?.length && command.runtimeTools?.length) {
      throw new InvalidChatRequestError(
        'Choose either runtime tools or client tools for this turn.',
      );
    }
    if (command.requestId && command.tools?.length) {
      throw new InvalidChatRequestError('Resumable turns require gateway-managed tools.');
    }
    const messages = [{ role: 'system' as const, content: behavior }, ...command.messages];
    const validated = this.completeChat.validateCommand({ ...command, messages });
    command.abortSignal?.throwIfAborted();
    let ultraEffort: ProviderReasoningEffort | undefined;
    if (command.reasoningEffort === 'ultra') {
      if (command.tools?.length) {
        throw new InvalidChatRequestError('Ultra cannot be combined with client tools.');
      }
      ultraEffort = await this.completeChat.resolveUltraEffort(validated);
      command.abortSignal?.throwIfAborted();
    }
    const started = await this.conversationRepository.startTurn({
      ...command,
      modelId: validated.modelId,
      request: command.requestId
        ? {
            id: command.requestId,
            fingerprintInput: JSON.stringify([
              command.provider,
              command.accountId,
              validated.modelId,
              command.messages,
              command.tools,
              command.runtimeTools,
              command.maxOutputTokens,
              command.temperature,
              command.reasoningEffort,
              ultraEffort,
              command.fast,
            ]),
          }
        : undefined,
      historyBudget: {
        bytes: Math.max(0, 20_000_000 - validated.messageBytes),
        messages: Math.max(0, 190 - messages.length),
      },
    });
    if (!started) throw new LlmConversationNotFoundError();
    if (started.newConversation) {
      void this.generateConversationTitle.saveInitial({
        tenantId: command.tenantId,
        agentId: command.agentId,
        conversationId: started.conversationId,
      });
    }
    return {
      conversationId: started.conversationId,
      events: this.run({
        command: { ...command, modelId: validated.modelId },
        started,
        behavior,
        ultraEffort,
      }),
    };
  }

  private async *run({
    command,
    started,
    behavior,
    ultraEffort,
  }: {
    command: StreamAgentTurnCommand;
    started: StartedLlmTurn;
    behavior: string;
    ultraEffort?: ProviderReasoningEffort;
  }): AsyncIterable<LlmEvent> {
    let completed = false;
    let interrupted = true;
    let partialUsage: ChatUsage | undefined;
    try {
      yield { type: 'conversation', conversationId: started.conversationId };
      const limits = this.completeChat.knownModelLimits(command.provider, command.modelId);
      const result = yield* this.agentRuntime.run(
        {
          tenantId: command.tenantId,
          provider: command.provider,
          accountId: command.accountId,
          modelId: command.modelId,
          messages: [{ role: 'system', content: behavior }, ...started.messages],
          tools: command.tools,
          maxOutputTokens: command.maxOutputTokens,
          temperature: command.temperature,
          reasoningEffort: ultraEffort ?? command.reasoningEffort,
          fast: command.fast,
          abortSignal: command.abortSignal,
        },
        command.runtimeTools,
        ultraEffort !== undefined,
        limits || started.checkpointSource?.previous || started.previousProgress?.checkpoint
          ? {
              limits: limits ?? {},
              historyRunLengths: started.historyRunLengths,
              checkpointSource: started.checkpointSource,
            }
          : undefined,
        (usage) => {
          partialUsage = usage;
        },
        command.requestId
          ? {
              previous: started.previousProgress,
              save: (progress) =>
                this.conversationRepository.saveProgress({
                  tenantId: command.tenantId,
                  runId: started.runId,
                  attemptId: started.attemptId,
                  progress,
                }),
            }
          : undefined,
      );
      command.abortSignal?.throwIfAborted();
      const output = result.messages
        .flatMap((message) =>
          message.role !== 'assistant'
            ? []
            : typeof message.content === 'string'
              ? [message.content]
              : message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])),
        )
        .join('');
      await this.conversationRepository.completeTurn({
        tenantId: command.tenantId,
        agentId: command.agentId,
        conversationId: started.conversationId,
        runId: started.runId,
        attemptId: started.attemptId,
        generatedMessages: result.messages,
        ...(result.checkpoint
          ? {
              checkpoint: {
                ...result.checkpoint,
                previousThroughMessageId: started.checkpointSource?.previous?.throughMessageId,
              },
            }
          : {}),
        output,
        usage: result.usage,
      });
      completed = true;
      yield { type: 'usage', usage: result.usage };
      yield { type: 'finish', reason: result.reason };
    } catch (error) {
      interrupted = command.abortSignal?.aborted === true;
      throw error;
    } finally {
      // Returning from the SSE iterator skips catch, but still has to close the saved run.
      if (!completed) {
        await this.conversationRepository.failTurn(
          command.tenantId,
          started.runId,
          started.attemptId,
          interrupted ? 'The model request was interrupted.' : 'The model request failed.',
          interrupted ? 'interrupted' : 'failed',
          ...(partialUsage ? [partialUsage] : []),
        );
      }
    }
  }
}
