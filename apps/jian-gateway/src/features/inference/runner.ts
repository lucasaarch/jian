/**
 * Resolves active provider accounts and streams model text and tool proposals. Callers pin
 * the account selected before run admission by passing the returned ID as `accountId`.
 * Message conversion and provider SDK setup live in the adjacent inference modules.
 */
import { type JSONSchema7, jsonSchema, streamText, tool } from 'ai';
import { config } from '#gateway/config.js';
import { credentials } from '#gateway/credentials.js';
import { db } from '#gateway/database/default.js';
import { estimateModelCost, supportsTemperature } from '#gateway/features/models/capabilities.js';
import { listChatCatalog } from '#gateway/features/models/catalog.js';
import type { ChatProvider } from '../models/contracts.js';
import {
  openProviderCredential,
  refreshCodexAccount,
  selectActiveProvider,
} from '../providers/accounts.js';
import { refreshCodexCredential } from '../providers/codex-auth.js';
import {
  instructionsFor,
  normalizeTitle,
  titleSource,
  toModelMessages,
  toProviderOptions,
  validateInput,
} from './messages.js';
import { createProviderModel } from './provider-models.js';
import { InferenceStreamInterrupted } from './retry.js';
import type {
  ContextTokenBreakdown,
  InferenceAccountSelection,
  InferenceEvent,
  InferenceInput,
  InferenceModelSelection,
  InferenceTitleInput,
  InferenceUsage,
} from './types.js';

const DEFAULT_OUTPUT_TOKENS = 8_192;
// Match the v1 stalled-stream behavior: allow a long quiet period, but do not
// cut off a healthy response just because the whole request took a while.
export const PROVIDER_IDLE_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_TITLE_TIMEOUT_MS = 5_000;
const MAX_STREAM_EVENTS = 32_000;
const MAX_STREAM_BYTES = 1_000_000;
const MAX_TITLE_OUTPUT_BYTES = 4_096;

type ConnectedAccount = Awaited<ReturnType<typeof selectActiveProvider>>;
type ProviderStreamPart =
  Awaited<ReturnType<typeof streamText>>['fullStream'] extends ReadableStream<infer Part>
    ? Part
    : never;

/** Resolve the effective account. The caller can pin its ID on subsequent provider requests. */
export async function selectInferenceAccount(
  tenantId: string,
  provider: ChatProvider,
  accountId?: string,
): Promise<InferenceAccountSelection> {
  const account = await selectActiveProvider(db, tenantId, provider, accountId);
  return { id: account.id, provider, mode: account.mode };
}

/** Stream a single bounded provider request, with credentials read for the selected account. */
export async function* streamInference(input: InferenceInput): AsyncIterable<InferenceEvent> {
  validateInput(input);
  const providerOptions = toProviderOptions(input);
  const stop = new AbortController();
  const signal = combineSignals(stop.signal, input.abortSignal);
  let reader: ReadableStreamDefaultReader<ProviderStreamPart> | undefined;
  const cancelRead = () => {
    void reader?.cancel().catch(() => {});
  };

  try {
    signal.throwIfAborted();
    const account = await selectActiveProvider(db, input.tenantId, input.provider, input.accountId);
    signal.throwIfAborted();
    const credential = await credentialFor(account, signal);
    signal.throwIfAborted();
    const includeTemperature =
      input.temperature !== undefined && (await canUseTemperature(input, account.id));
    const selection: InferenceModelSelection = {
      id: account.id,
      provider: input.provider,
      mode: account.mode,
      baseUrl: account.baseUrl,
    };
    const model = createProviderModel(selection, input.modelId, credential, config.TENANCY_MODE);
    const instructions = instructionsFor(input.messages, {
      provider: input.provider,
      mode: account.mode,
    });
    const messages = toModelMessages(input.messages, input.provider === 'anthropic');
    const tools = input.tools?.length
      ? Object.fromEntries(
          input.tools.map((definition) => [
            definition.name,
            tool({
              description: definition.description,
              inputSchema: jsonSchema(definition.inputSchema as JSONSchema7),
            }),
          ]),
        )
      : undefined;
    const result = streamText({
      model,
      ...(instructions ? { instructions } : {}),
      messages,
      providerOptions,
      ...(tools && { tools }),
      maxRetries: input.maxRetries ?? 2,
      maxOutputTokens: input.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS,
      ...(includeTemperature ? { temperature: input.temperature } : {}),
      abortSignal: signal,
      // Provider exceptions can include private prompt or credential details.
      onError: () => {},
    });

    reader = result.fullStream.getReader();
    signal.addEventListener('abort', cancelRead, { once: true });

    let emittedEvents = 0;
    let emittedBytes = 0;
    while (true) {
      signal.throwIfAborted();
      const readSignal = AbortSignal.any([signal, AbortSignal.timeout(PROVIDER_IDLE_TIMEOUT_MS)]);
      const { value: part, done } = await readWithAbort(reader, readSignal);
      signal.throwIfAborted();
      if (done) break;

      emittedEvents += 1;
      if (emittedEvents > MAX_STREAM_EVENTS) {
        throw new Error('The model exceeded the stream event limit.');
      }

      if (part.type === 'error') throw part.error;
      if (part.type === 'abort') throw new InferenceStreamInterrupted();
      if (part.type === 'tool-call') {
        if (part.providerExecuted) continue;
        yield {
          type: part.type,
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          input: part.input,
        };
        continue;
      }

      if (part.type === 'text-delta' || part.type === 'reasoning-delta') {
        const event: InferenceEvent = { type: part.type, text: part.text };
        emittedBytes += Buffer.byteLength(JSON.stringify(event));
        if (emittedBytes > MAX_STREAM_BYTES) {
          throw new Error('The model exceeded the output byte limit.');
        }
        yield event;
        continue;
      }

      if (part.type === 'finish') {
        if (part.finishReason === 'error') throw new Error('The provider stream failed.');
        const usage = normalizeUsage(part.totalUsage, {
          provider: input.provider,
          modelId: input.modelId,
          mode: account.mode,
          fast: input.fast,
          messages: input.messages,
          tools: input.tools,
          skillInstructions: input.contextSkillInstructions,
          memoryInstructions: input.contextMemoryInstructions,
        });
        yield { type: 'usage', usage };
        yield { type: 'finish', reason: part.finishReason };
        return;
      }
    }

    throw new InferenceStreamInterrupted('The provider ended without a finish event.');
  } finally {
    signal.removeEventListener('abort', cancelRead);
    stop.abort();
    cancelRead();
    reader?.releaseLock();
  }
}

/** Generate a short title from the first user message using the selected chat model. */
export async function generateTitle(input: InferenceTitleInput): Promise<string> {
  validateInput(input);
  const stop = new AbortController();
  const deadline = AbortSignal.timeout(DEFAULT_TITLE_TIMEOUT_MS);
  const signal = combineSignals(stop.signal, deadline, input.abortSignal);

  try {
    signal.throwIfAborted();
    const account = await selectActiveProvider(db, input.tenantId, input.provider, input.accountId);
    signal.throwIfAborted();
    const credential = await credentialFor(account, signal);
    signal.throwIfAborted();
    const model = createProviderModel(
      {
        id: account.id,
        provider: input.provider,
        mode: account.mode,
        baseUrl: account.baseUrl,
      },
      input.modelId,
      credential,
      config.TENANCY_MODE,
    );
    const includeTemperature =
      input.provider !== 'openai' || (await canUseTemperature(input, account.id));
    const source = titleSource(input.messages);
    const result = streamText({
      model,
      instructions:
        'Write a short conversation title in the user’s language. Use at most eight words. Return only the title, without quotes, markdown, or a prefix.',
      messages: [{ role: 'user', content: source }],
      maxOutputTokens: 48,
      ...(includeTemperature ? { temperature: 0 } : {}),
      maxRetries: 0,
      abortSignal: signal,
      onError: () => {},
    });
    const reader = result.fullStream.getReader();
    const cancelRead = () => {
      void reader.cancel().catch(() => {});
    };
    signal.addEventListener('abort', cancelRead, { once: true });
    let title = '';
    let outputBytes = 0;
    try {
      while (true) {
        signal.throwIfAborted();
        const { value: part, done } = await readWithAbort(reader, signal);
        signal.throwIfAborted();
        if (done) break;
        if (part.type === 'error' || part.type === 'abort' || part.type === 'tool-call') {
          throw new Error('The provider could not generate a title.');
        }
        if (part.type === 'text-delta') {
          outputBytes += Buffer.byteLength(part.text);
          if (outputBytes > MAX_TITLE_OUTPUT_BYTES) {
            throw new Error('The provider returned an oversized title.');
          }
          title += part.text;
        }
        if (part.type === 'finish') {
          if (part.finishReason === 'error') {
            throw new Error('The provider could not generate a title.');
          }
          return normalizeTitle(title);
        }
      }
      throw new Error('The provider ended without a title.');
    } finally {
      signal.removeEventListener('abort', cancelRead);
      cancelRead();
      reader.releaseLock();
    }
  } finally {
    stop.abort();
  }
}

async function canUseTemperature(
  input: Pick<InferenceInput, 'tenantId' | 'provider' | 'modelId'> & {
    reasoningEffort?: InferenceInput['reasoningEffort'];
  },
  accountId: string,
) {
  if (input.provider !== 'openai') return true;
  if (input.reasoningEffort && input.reasoningEffort !== 'none') return false;

  try {
    const models = await listChatCatalog(input.tenantId, input.provider, accountId);
    return supportsTemperature(
      input.provider,
      models.find(({ id }) => id === input.modelId),
      input.reasoningEffort,
    );
  } catch {
    // Skip the optional sampling control if capability metadata is unavailable.
    return false;
  }
}

function combineSignals(...signals: (AbortSignal | undefined)[]): AbortSignal {
  const active = signals.filter((signal): signal is AbortSignal => signal !== undefined);
  const only = active[0];
  return active.length === 1 && only ? only : AbortSignal.any(active);
}

function readWithAbort<Value>(
  reader: ReadableStreamDefaultReader<Value>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Value>> {
  signal.throwIfAborted();
  const read = reader.read();
  return new Promise((resolve, reject) => {
    let settled = false;
    const removeAbortListener = () => signal.removeEventListener('abort', onAbort);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      removeAbortListener();
      reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });

    read.then(
      (result) => {
        if (settled) return;
        settled = true;
        removeAbortListener();
        resolve(result);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        removeAbortListener();
        reject(error);
      },
    );
    if (signal.aborted) onAbort();
  });
}

async function credentialFor(account: ConnectedAccount, signal: AbortSignal) {
  if (account.kind === 'openai' && account.mode === 'subscription') {
    const { token } = await refreshCodexAccount(db, credentials, account, (credential) =>
      refreshCodexCredential(credential, signal),
    );
    return token;
  }
  return openProviderCredential(credentials, account);
}

function normalizeUsage(
  usage: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number };
  },
  context: {
    provider: ChatProvider;
    modelId: string;
    mode: 'api' | 'subscription';
    fast: boolean | undefined;
    messages: InferenceInput['messages'];
    tools?: InferenceInput['tools'];
    skillInstructions?: string;
    memoryInstructions?: string;
  },
): InferenceUsage {
  const inputTokens = tokenCount(usage.inputTokens);
  const outputTokens = tokenCount(usage.outputTokens);
  const cachedInputTokens = tokenCount(usage.inputTokenDetails?.cacheReadTokens);
  const cacheWriteInputTokens = tokenCount(usage.inputTokenDetails?.cacheWriteTokens);
  const costUsd =
    context.mode === 'api' && !context.fast
      ? safeCost(
          estimateModelCost({
            provider: context.provider,
            modelId: context.modelId,
            inputTokens,
            outputTokens,
            cachedInputTokens,
            cacheWriteInputTokens,
          }),
        )
      : null;

  return {
    inputTokens,
    outputTokens,
    totalTokens: tokenCount(usage.totalTokens),
    contextInputTokens: inputTokens,
    cachedInputTokens,
    cacheWriteInputTokens,
    costUsd,
    ...(inputTokens !== null
      ? {
          contextBreakdown: estimateContextBreakdown(
            context.messages,
            context.tools,
            context.skillInstructions,
            context.memoryInstructions,
            inputTokens,
          ),
        }
      : {}),
  };
}

function estimateContextBreakdown(
  messages: InferenceInput['messages'],
  tools: InferenceInput['tools'],
  skillInstructions: string | undefined,
  memoryInstructions: string | undefined,
  totalTokens: number,
): ContextTokenBreakdown {
  const estimates = {
    conversation: 0,
    tools: 0,
    skills: 0,
    memories: 0,
    instructions: 0,
    other: 0,
  };
  const skillText = skillInstructions?.trim() ?? '';
  const memoryText = memoryInstructions?.trim() ?? '';
  const skillToolNames = new Set(['search_skills', 'load_skill', 'workspace_skills']);
  const tokenEstimate = (value: string) => Math.ceil(Buffer.byteLength(value, 'utf8') / 4);

  for (const message of messages) {
    if (message.contextKind === 'tools') {
      estimates.tools += tokenEstimate(
        typeof message.content === 'string' ? message.content : JSON.stringify(message.content),
      );
      continue;
    }

    if (message.role === 'system') {
      const systemText =
        typeof message.content === 'string'
          ? message.content
          : message.content
              .filter((part) => part.type === 'text')
              .map((part) => part.text)
              .join('\n');
      const includedSkills = skillText && systemText.includes(skillText) ? skillText : '';
      const withoutSkills = includedSkills ? systemText.replace(includedSkills, '') : systemText;
      const includedMemories = memoryText && withoutSkills.includes(memoryText) ? memoryText : '';
      estimates.skills += tokenEstimate(includedSkills);
      estimates.memories += tokenEstimate(includedMemories);
      estimates.instructions += tokenEstimate(
        includedMemories ? withoutSkills.replace(includedMemories, '') : withoutSkills,
      );
      continue;
    }

    estimates.other += 4;
    if (typeof message.content === 'string') {
      estimates.conversation += tokenEstimate(message.content);
      continue;
    }
    for (const part of message.content) {
      if (part.type === 'text') estimates.conversation += tokenEstimate(part.text);
      else if (part.type === 'tool-call' || part.type === 'tool-result') {
        const category = skillToolNames.has(part.toolName) ? 'skills' : 'tools';
        estimates[category] += tokenEstimate(JSON.stringify(part));
      } else estimates.other += 256;
    }
  }

  for (const definition of tools ?? []) {
    const category = skillToolNames.has(definition.name) ? 'skills' : 'tools';
    estimates[category] += tokenEstimate(JSON.stringify(definition));
  }

  const estimateTotal = Object.values(estimates).reduce((sum, value) => sum + value, 0);
  if (!estimateTotal)
    return {
      conversation: 0,
      tools: 0,
      skills: 0,
      memories: 0,
      instructions: 0,
      other: totalTokens,
    };

  const portions = Object.entries(estimates).map(([category, value]) => {
    const exact = (value / estimateTotal) * totalTokens;
    return {
      category: category as keyof ContextTokenBreakdown,
      tokens: Math.floor(exact),
      remainder: exact % 1,
    };
  });
  const unassigned = totalTokens - portions.reduce((sum, part) => sum + part.tokens, 0);
  portions.sort((a, b) => b.remainder - a.remainder);
  for (let index = 0; index < unassigned; index += 1) {
    const part = portions[index % portions.length];
    if (part) part.tokens += 1;
  }
  const breakdown = {
    conversation: 0,
    tools: 0,
    skills: 0,
    memories: 0,
    instructions: 0,
    other: 0,
  };
  for (const { category, tokens } of portions) breakdown[category] = tokens;
  return breakdown;
}

function tokenCount(value: number | undefined) {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function safeCost(value: number | null) {
  return value !== null && Number.isFinite(value) && value >= 0 ? value : null;
}
