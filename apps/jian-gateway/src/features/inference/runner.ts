/**
 * Resolves active provider accounts and runs tools-free provider streams. Callers pin
 * the account selected before run admission by passing the returned ID as `accountId`.
 * Message conversion and provider SDK setup live in the adjacent inference modules.
 */
import { streamText } from 'ai';
import type { JianDatabase } from '#gateway/database/default.js';
import type { ChatProvider } from '../models/contracts.js';
import {
  openProviderCredential,
  type ProviderCredentials,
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
import type {
  InferenceAccountSelection,
  InferenceEvent,
  InferenceInput,
  InferenceModelSelection,
  InferenceOptions,
  InferenceTitleInput,
  InferenceUsage,
} from './types.js';

const DEFAULT_OUTPUT_TOKENS = 8_192;
const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;
const DEFAULT_TITLE_TIMEOUT_MS = 5_000;
const MAX_STREAM_EVENTS = 32_000;
const MAX_STREAM_BYTES = 1_000_000;
const MAX_TITLE_OUTPUT_BYTES = 4_096;

type ConnectedAccount = Awaited<ReturnType<typeof selectActiveProvider>>;
type ProviderStreamPart =
  Awaited<ReturnType<typeof streamText>>['fullStream'] extends ReadableStream<infer Part>
    ? Part
    : never;

/** Resolves provider credentials and bounds stream and title generation requests. */
export function createInference(
  db: JianDatabase,
  credentials: ProviderCredentials,
  options: InferenceOptions,
) {
  const modelFactory =
    options.createModel ??
    ((selection: InferenceModelSelection, modelId: string, credential: string) =>
      createProviderModel(selection, modelId, credential, options.tenancyMode));
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const titleTimeoutMs = options.titleTimeoutMs ?? DEFAULT_TITLE_TIMEOUT_MS;
  const defaultMaxOutputTokens = options.defaultMaxOutputTokens ?? DEFAULT_OUTPUT_TOKENS;
  const maxStreamEvents = options.maxStreamEvents ?? MAX_STREAM_EVENTS;
  const maxStreamBytes = options.maxStreamBytes ?? MAX_STREAM_BYTES;

  async function selectAccount(
    tenantId: string,
    provider: ChatProvider,
    accountId?: string,
  ): Promise<InferenceAccountSelection> {
    const account = await selectActiveProvider(db, tenantId, provider, accountId);
    return { id: account.id, provider, mode: account.mode };
  }

  async function* stream(input: InferenceInput): AsyncIterable<InferenceEvent> {
    validateInput(input);
    const providerOptions = toProviderOptions(input);
    const stop = new AbortController();
    const deadline = AbortSignal.timeout(requestTimeoutMs);
    const signal = combineSignals(stop.signal, deadline, input.abortSignal);
    let reader: ReadableStreamDefaultReader<ProviderStreamPart> | undefined;
    const cancelRead = () => {
      void reader?.cancel().catch(() => {});
    };

    try {
      signal.throwIfAborted();
      const account = await selectActiveProvider(
        db,
        input.tenantId,
        input.provider,
        input.accountId,
      );
      signal.throwIfAborted();
      const credential = await credentialFor(account, db, credentials, signal);
      signal.throwIfAborted();
      const selection: InferenceModelSelection = {
        id: account.id,
        provider: input.provider,
        mode: account.mode,
        baseUrl: account.baseUrl,
      };
      const model = modelFactory(selection, input.modelId, credential);
      const instructions = instructionsFor(input.messages, {
        provider: input.provider,
        mode: account.mode,
      });
      const messages = toModelMessages(input.messages);
      const result = streamText({
        model,
        ...(instructions ? { instructions } : {}),
        messages,
        providerOptions,
        maxRetries: 2,
        maxOutputTokens: input.maxOutputTokens ?? defaultMaxOutputTokens,
        ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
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
        const { value: part, done } = await readWithAbort(reader, signal);
        signal.throwIfAborted();
        if (done) break;

        emittedEvents += 1;
        if (emittedEvents > maxStreamEvents) {
          throw new Error('The model exceeded the stream event limit.');
        }

        if (part.type === 'error' || part.type === 'abort') {
          throw new Error('The provider stream failed.');
        }
        if (part.type === 'tool-call') {
          throw new Error('Tool calls are not supported in plain chat.');
        }

        if (part.type === 'text-delta' || part.type === 'reasoning-delta') {
          const event: InferenceEvent = { type: part.type, text: part.text };
          emittedBytes += Buffer.byteLength(JSON.stringify(event));
          if (emittedBytes > maxStreamBytes) {
            throw new Error('The model exceeded the output byte limit.');
          }
          yield event;
          continue;
        }

        if (part.type === 'finish') {
          if (part.finishReason === 'error') throw new Error('The provider stream failed.');
          const usage = normalizeUsage(
            part.totalUsage,
            {
              provider: input.provider,
              modelId: input.modelId,
              mode: account.mode,
              fast: input.fast,
            },
            options.estimateCost,
          );
          yield { type: 'usage', usage };
          yield { type: 'finish', reason: part.finishReason };
          return;
        }
      }

      throw new Error('The provider ended without a finish event.');
    } finally {
      signal.removeEventListener('abort', cancelRead);
      stop.abort();
      cancelRead();
      reader?.releaseLock();
    }
  }

  async function generateTitle(input: InferenceTitleInput): Promise<string> {
    validateInput(input);
    const stop = new AbortController();
    const deadline = AbortSignal.timeout(titleTimeoutMs);
    const signal = combineSignals(stop.signal, deadline, input.abortSignal);

    try {
      signal.throwIfAborted();
      const account = await selectActiveProvider(
        db,
        input.tenantId,
        input.provider,
        input.accountId,
      );
      signal.throwIfAborted();
      const credential = await credentialFor(account, db, credentials, signal);
      signal.throwIfAborted();
      const model = modelFactory(
        {
          id: account.id,
          provider: input.provider,
          mode: account.mode,
          baseUrl: account.baseUrl,
        },
        input.modelId,
        credential,
      );
      const source = titleSource(input.messages);
      const result = streamText({
        model,
        instructions:
          'Write a short conversation title in the user’s language. Use at most eight words. Return only the title, without quotes, markdown, or a prefix.',
        messages: [{ role: 'user', content: source }],
        maxOutputTokens: 48,
        temperature: 0,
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

  return { selectAccount, stream, generateTitle };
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

async function credentialFor(
  account: ConnectedAccount,
  db: JianDatabase,
  credentials: ProviderCredentials,
  signal: AbortSignal,
) {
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
  },
  estimateCost?: InferenceOptions['estimateCost'],
): InferenceUsage {
  const inputTokens = tokenCount(usage.inputTokens);
  const outputTokens = tokenCount(usage.outputTokens);
  const cachedInputTokens = tokenCount(usage.inputTokenDetails?.cacheReadTokens);
  const cacheWriteInputTokens = tokenCount(usage.inputTokenDetails?.cacheWriteTokens);
  const costUsd =
    context.mode === 'api' && !context.fast && estimateCost
      ? safeCost(
          estimateCost({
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
  };
}

function tokenCount(value: number | undefined) {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function safeCost(value: number | null) {
  return value !== null && Number.isFinite(value) && value >= 0 ? value : null;
}
