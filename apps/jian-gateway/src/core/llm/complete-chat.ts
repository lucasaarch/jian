import type { ChatProviderKind as ProviderKind } from '#gateway/core/providers/provider.js';
import type {
  ChatCompletion,
  ChatMessage,
  LlmEvent,
  LlmToolSpec,
  ModelSelection,
  NativeToolDiscovery,
  ProviderModelGateway,
  ProviderReasoningEffort,
  TurnModelOptions,
} from './ports.js';

export interface CompleteChatCommand extends TurnModelOptions {
  tenantId: string;
  provider: ProviderKind;
  accountId?: string;
  modelId: string;
  messages: ChatMessage[];
  tools?: LlmToolSpec[];
  maxOutputTokens?: number;
  temperature?: number;
}

export class InvalidChatRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidChatRequestError';
  }
}

export class CompleteChat {
  constructor({ providerModelGateway }: { providerModelGateway: ProviderModelGateway }) {
    this.gateway = providerModelGateway;
  }

  private readonly gateway: ProviderModelGateway;

  execute(command: CompleteChatCommand): Promise<ChatCompletion> {
    return this.gateway.complete(this.validateCommand(command));
  }

  stream(command: CompleteChatCommand & { abortSignal?: AbortSignal }): AsyncIterable<LlmEvent> {
    return this.gateway.stream(this.validateCommand(command));
  }

  async nativeToolDiscovery(selection: ModelSelection): Promise<NativeToolDiscovery | undefined> {
    const session = await this.gateway.nativeToolDiscovery?.({
      tenantId: selection.tenantId,
      provider: selection.provider,
      accountId: selection.accountId,
      modelId: selection.modelId.trim(),
    });
    return (
      session && {
        stream: (command, deferredTools) =>
          session.stream(this.validateCommand(command), deferredTools),
      }
    );
  }

  knownModelLimits(provider: ProviderKind, modelId: string) {
    return this.gateway.knownModelLimits?.(provider, modelId);
  }

  async resolveUltraEffort(
    command: Pick<CompleteChatCommand, 'tenantId' | 'provider' | 'accountId' | 'modelId'>,
  ): Promise<ProviderReasoningEffort> {
    if (command.provider === 'openai') {
      const models = await this.gateway.listModels(
        command.tenantId,
        command.provider,
        command.accountId,
      );
      const effort = models.find(
        ({ id, reasoningEfforts }) => id === command.modelId && reasoningEfforts?.includes('ultra'),
      )?.ultraReasoningEffort;
      if (effort) return effort;
    }
    throw new InvalidChatRequestError(
      'Ultra is unavailable for the selected provider account and model.',
    );
  }

  validateCommand<T extends CompleteChatCommand>(
    command: T,
  ): T & { modelId: string; messageBytes: number } {
    const modelId = command.modelId.trim();
    if (!modelId || modelId.length > 200) {
      throw new InvalidChatRequestError('Model id must be between 1 and 200 characters.');
    }
    if (!command.messages.length || command.messages.length > 200) {
      throw new InvalidChatRequestError('A request must contain between 1 and 200 messages.');
    }
    if (!command.messages.some((message) => message.role !== 'system')) {
      throw new InvalidChatRequestError('At least one conversation message is required.');
    }
    let messageBytes = 2;
    for (const message of command.messages) {
      if (message.role === 'system' && typeof message.content !== 'string') {
        throw new InvalidChatRequestError('System instructions must be text.');
      }
      const bytes = Buffer.byteLength(JSON.stringify(message));
      messageBytes += bytes + 1;
      if (messageBytes > 25_000_000 || bytes > 20_000_000) {
        throw new InvalidChatRequestError('A message is too large.');
      }
    }
    if (command.tools && Buffer.byteLength(JSON.stringify(command.tools)) > 256_000) {
      throw new InvalidChatRequestError('Tool definitions are too large.');
    }
    if (
      command.maxOutputTokens !== undefined &&
      (!Number.isInteger(command.maxOutputTokens) ||
        command.maxOutputTokens < 1 ||
        command.maxOutputTokens > 64_000)
    ) {
      throw new InvalidChatRequestError('maxOutputTokens must be between 1 and 64000.');
    }
    if (
      command.temperature !== undefined &&
      (!Number.isFinite(command.temperature) || command.temperature < 0 || command.temperature > 2)
    ) {
      throw new InvalidChatRequestError('temperature must be between 0 and 2.');
    }
    if (command.tools && command.tools.length > 64) {
      throw new InvalidChatRequestError('A request can expose up to 64 tools.');
    }
    const names = command.tools?.map((tool) => tool.name) ?? [];
    if (new Set(names).size !== names.length) {
      throw new InvalidChatRequestError('Tool names must be unique within a request.');
    }
    return { ...command, modelId, messageBytes };
  }
}
