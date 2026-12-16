import type { streamText } from 'ai';
import { InvalidChatRequestError } from '#gateway/core/llm/complete-chat.js';
import {
  type ModelSummary,
  type ProviderReasoningEffort,
  reasoningEfforts,
  type TurnModelOptions,
} from '#gateway/core/llm/ports.js';
import type { ProviderKind } from '#gateway/core/providers/provider.js';

const providerEfforts = reasoningEfforts.filter((level) => level !== 'ultra');

function supportsFast(provider: ProviderKind, model: string) {
  if (provider === 'openai') {
    return [
      'gpt-6.2-astra',
      'gpt-6.2-sol',
      'gpt-6-astra',
      'gpt-6-sol',
      'gpt-6.1-sol',
      'gpt-6.1-terra',
      'gpt-6-luna',
      'gpt-5.6-sol',
      'gpt-5.5',
      'gpt-5.4',
      'gpt-5.3-codex',
      'gpt-5.2',
    ].some((id) => model === id || model.startsWith(`${id}-20`));
  }
  return (
    provider === 'anthropic' &&
    ['claude-opus-5-5', 'claude-fable-5-2', 'claude-mythos-5-2'].some(
      (id) => model === id || model.startsWith(`${id}-20`),
    )
  );
}

function effortOptions(provider: ProviderKind, model: string): readonly ProviderReasoningEffort[] {
  switch (provider) {
    case 'openai':
      return providerEfforts;
    case 'anthropic':
      return ['low', 'medium', 'high', 'xhigh', 'max'];
    case 'google':
      return model.startsWith('gemini-3') ? ['minimal', 'low', 'medium', 'high'] : [];
    case 'groq':
    case 'replicate':
    case 'xai':
    case 'openrouter':
    case 'openai-compatible':
      return providerEfforts;
  }
}

export function withTurnCapabilities(provider: ProviderKind, model: ModelSummary): ModelSummary {
  const options = effortOptions(provider, model.id);
  const ultraReasoningEffort =
    provider === 'openai' && model.tools !== false ? model.ultraReasoningEffort : undefined;
  return {
    ...model,
    ultraReasoningEffort,
    fast: supportsFast(provider, model.id),
    reasoningEfforts: model.reasoningEfforts?.filter(
      (level) =>
        options.some((supported) => supported === level) ||
        (level === 'ultra' && ultraReasoningEffort !== undefined),
    ),
  };
}

export function toProviderOptions(
  provider: ProviderKind,
  model: string,
  { reasoningEffort, fast }: TurnModelOptions,
): Parameters<typeof streamText>[0]['providerOptions'] {
  if (!reasoningEffort && fast === undefined) return undefined;
  if (fast && !supportsFast(provider, model)) {
    throw new InvalidChatRequestError('Fast mode is unavailable for this model.');
  }
  if (
    reasoningEffort &&
    !effortOptions(provider, model).some((level) => level === reasoningEffort)
  ) {
    throw new InvalidChatRequestError(
      'This reasoning effort is unavailable for the selected model.',
    );
  }

  switch (provider) {
    case 'openai':
      return {
        openai: {
          reasoningEffort,
          ...(fast !== undefined ? { serviceTier: fast ? 'priority' : 'default' } : {}),
        },
      };
    case 'anthropic':
      return {
        anthropic: {
          effort: reasoningEffort,
          ...(reasoningEffort && /^claude-[a-z]+-(?:4-[6-9]|[5-9](?:-|$))/.test(model)
            ? { thinking: { type: 'adaptive' } }
            : {}),
          ...(fast !== undefined ? { speed: fast ? 'fast' : 'standard' } : {}),
        },
      };
    case 'google':
      return { google: { thinkingConfig: { thinkingLevel: reasoningEffort } } };
    case 'openai-compatible':
      return { compatible: { reasoningEffort } };
    default:
      return { [provider]: { reasoningEffort } };
  }
}
