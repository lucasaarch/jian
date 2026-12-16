/** Converts Gateway messages and model options to the provider SDK's request contract. */
import type { JSONValue, ModelMessage, streamText } from 'ai';
import { allowedReasoningEfforts, supportsFastModel } from '../models/capabilities.js';
import { chatModelProviders } from '../providers/accounts.js';
import { anthropicIdentity } from './provider-models.js';
import {
  type InferenceAccountSelection,
  type InferenceContentPart,
  type InferenceInput,
  type InferenceMessage,
  InferenceRequestError,
  type InferenceTitleInput,
  reasoningEffortSchema,
} from './types.js';

type ModelMessages = NonNullable<Parameters<typeof streamText>[0]['messages']>;
type ProviderOptions = Parameters<typeof streamText>[0]['providerOptions'];

export function validateInput(input: InferenceInput | InferenceTitleInput) {
  chatModelProviders.parse(input.provider);
  if (!input.tenantId || !input.modelId.trim() || input.modelId.length > 200) {
    throw new InferenceRequestError('Choose a valid provider model.');
  }
  if (!input.messages.some((message) => message.role === 'user')) {
    throw new InferenceRequestError('A user message is required.');
  }
  if ('maxOutputTokens' in input && input.maxOutputTokens !== undefined) {
    if (!Number.isSafeInteger(input.maxOutputTokens) || input.maxOutputTokens < 1) {
      throw new InferenceRequestError('Maximum output tokens must be a positive integer.');
    }
  }
  if ('temperature' in input && input.temperature !== undefined) {
    if (!Number.isFinite(input.temperature) || input.temperature < 0 || input.temperature > 2) {
      throw new InferenceRequestError('Temperature must be between 0 and 2.');
    }
  }
  if ('reasoningEffort' in input && input.reasoningEffort !== undefined) {
    reasoningEffortSchema.parse(input.reasoningEffort);
  }
}

export function instructionsFor(
  messages: InferenceMessage[],
  account: Pick<InferenceAccountSelection, 'provider' | 'mode'>,
) {
  const instructions = messages
    .filter((message) => message.role === 'system')
    .map((message) => {
      if (typeof message.content === 'string') return message.content.trim();
      return message.content
        .filter(
          (part): part is Extract<InferenceContentPart, { type: 'text' }> => part.type === 'text',
        )
        .map(({ text }) => text.trim())
        .filter(Boolean)
        .join('\n');
    })
    .filter(Boolean);

  if (account.provider === 'anthropic' && account.mode === 'subscription') {
    instructions.unshift(anthropicIdentity);
  }
  return instructions.join('\n\n');
}

export function toModelMessages(
  messages: InferenceMessage[],
  cacheAnthropicPrompt = false,
): ModelMessages {
  const converted: ModelMessages = [];
  for (const message of messages) {
    if (message.role === 'system') continue;
    if (typeof message.content === 'string') {
      if (message.role !== 'tool') converted.push({ role: message.role, content: message.content });
      continue;
    }

    const content = message.content.map((part) => {
      if (part.type === 'text') return part;
      if (part.type === 'tool-call') return part;
      if (part.type === 'tool-result') {
        return {
          type: part.type,
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          output: part.isError
            ? { type: 'error-json' as const, value: part.output as JSONValue }
            : { type: 'json' as const, value: part.output as JSONValue },
        };
      }
      if (part.type === 'file' && part.mediaType.startsWith('audio/') && part.transcript) {
        return {
          type: 'text' as const,
          text: `Audio transcript for ${part.filename ?? 'recording'}:\n${part.transcript}`,
        };
      }
      const data = Buffer.from(part.data, 'base64');
      if (message.role === 'user' && part.type === 'file' && part.mediaType.startsWith('text/')) {
        const label = part.filename || 'Text attachment';
        return { type: 'text' as const, text: `${label}\n\n${data.toString('utf8')}` };
      }
      return {
        type: 'file' as const,
        data,
        mediaType: part.mediaType,
        ...(part.filename ? { filename: part.filename } : {}),
      };
    });
    converted.push({ role: message.role, content } as ModelMessage);
  }
  const last = converted.at(-1);
  if (cacheAnthropicPrompt && last?.role === 'user') {
    last.providerOptions = {
      anthropic: { cacheControl: { type: 'ephemeral' } },
    };
  }
  return converted;
}

export function toProviderOptions(
  input: Pick<
    InferenceInput,
    'provider' | 'modelId' | 'reasoningEffort' | 'fast' | 'promptCacheKey'
  >,
): ProviderOptions {
  const { provider, modelId, fast } = input;
  const requestedEffort = input.reasoningEffort;
  if (requestedEffort === 'ultra') {
    throw new InferenceRequestError('Ultra reasoning requires the agent runtime.');
  }
  const reasoningEffort = requestedEffort === 'none' ? undefined : requestedEffort;
  if (!reasoningEffort && fast === undefined && !input.promptCacheKey) return undefined;

  if (reasoningEffort && !allowedReasoningEfforts(provider, modelId).includes(reasoningEffort)) {
    throw new InferenceRequestError('This reasoning effort is unavailable for the selected model.');
  }
  if (fast && !supportsFastModel(provider, modelId)) {
    throw new InferenceRequestError('Fast mode is unavailable for this model.');
  }

  switch (provider) {
    case 'openai':
      return {
        openai: {
          ...(reasoningEffort ? { reasoningEffort } : {}),
          ...(fast !== undefined ? { serviceTier: fast ? 'priority' : 'default' } : {}),
          ...(input.promptCacheKey ? { promptCacheKey: input.promptCacheKey } : {}),
        },
      };
    case 'anthropic':
      return {
        anthropic: {
          ...(reasoningEffort ? { effort: reasoningEffort } : {}),
          ...(reasoningEffort && /^claude-[a-z]+-(?:4-[6-9]|[5-9](?:-|$))/.test(modelId)
            ? { thinking: { type: 'adaptive' } }
            : {}),
          ...(fast !== undefined ? { speed: fast ? 'fast' : 'standard' } : {}),
        },
      };
    case 'google':
      return reasoningEffort
        ? { google: { thinkingConfig: { thinkingLevel: reasoningEffort } } }
        : undefined;
    case 'openai-compatible':
      return reasoningEffort ? { compatible: { reasoningEffort } } : undefined;
    default:
      return reasoningEffort ? { [provider]: { reasoningEffort } } : undefined;
  }
}

export function titleSource(messages: InferenceMessage[]) {
  const firstUserMessage = messages.find((message) => message.role === 'user');
  if (!firstUserMessage) throw new InferenceRequestError('A user message is required.');
  const text =
    typeof firstUserMessage.content === 'string'
      ? firstUserMessage.content
      : firstUserMessage.content
          .flatMap((part) => {
            if (part.type === 'text') return [part.text];
            if (part.type === 'file' || part.type === 'image')
              return [part.filename || `Attached ${part.mediaType || 'file'}`];
            return [];
          })
          .join('\n');
  return text.slice(0, MAX_TITLE_INPUT_CHARS);
}

const MAX_TITLE_INPUT_CHARS = 8_000;
const MAX_TITLE_CHARS = 100;

export function normalizeTitle(value: string) {
  const title = value
    .trim()
    .replace(/^(?:title\s*:\s*)/i, '')
    .replace(/^["'“‘`*_#\s]+|["'”’`*_#\s]+$/g, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!title) throw new Error('The provider returned an empty title.');
  return [...title].slice(0, MAX_TITLE_CHARS).join('');
}
