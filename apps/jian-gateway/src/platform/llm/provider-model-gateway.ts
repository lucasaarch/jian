import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { jsonSchema, type ModelMessage, streamText, tool } from 'ai';
import { and, eq, isNull } from 'drizzle-orm';
import type { ImageGenerationGateway } from '#gateway/core/images/generate-image.js';
import type { ImageProvider } from '#gateway/core/images/image-models.js';
import {
  type ChatCompletion,
  type ChatMessage,
  type ChatStreamInput,
  type ChatUsage,
  type LlmEvent,
  type LlmToolSpec,
  type ModelSelection,
  type ModelSummary,
  type NativeToolDiscovery,
  ProviderAccountSelectionError,
  type ProviderModelGateway,
  type RuntimeModelLimits,
} from '#gateway/core/llm/ports.js';
import type { AudioGateway, AudioInput } from '#gateway/core/media/audio.js';
import {
  type SpeechProvider,
  type SpeechSelection,
  transcriptionProviders,
} from '#gateway/core/media/speech-selection.js';
import type { ChatProviderKind, ProviderKind } from '#gateway/core/providers/provider.js';
import { DEFAULT_OUTPUT_TOKENS } from '#gateway/core/runtime/context-budget.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { gatewaySecrets, providers } from '#gateway/platform/database/schema.js';
import { boundedFetch } from '#gateway/platform/http-client/bounded-fetch.js';
import {
  generateProviderImage,
  listImageModels,
} from '#gateway/platform/images/provider-images.js';
import {
  listDocumentedVoices,
  listOpenRouterVoices,
  speakFromCatalog,
} from '#gateway/platform/media/catalog-speech.js';
import { listGeminiVoices, speakGemini } from '#gateway/platform/media/gemini-speech.js';
import { speakOpenAi } from '#gateway/platform/media/openai-speech.js';
import { transcribeFile, transcribeGemini } from '#gateway/platform/media/transcription.js';
import { listXaiVoices, speakXai, transcribeXai } from '#gateway/platform/media/xai-audio.js';
import type { CipherEnvelope, MasterKeyring } from '#gateway/platform/security/master-keyring.js';
import { createCodexModel, listCodexModels } from './codex-model.js';
import { ModelMetadata } from './model-metadata.js';
import { toProviderOptions, withTurnCapabilities } from './model-options.js';
import {
  NativeToolSearchHistory,
  nativeToolSearch,
  rejectedNativeToolSearch,
} from './native-tool-search.js';
import { prepareCacheablePrompt } from './prompt-cache.js';

const ANTHROPIC_IDENTITY = "You are Claude Code, Anthropic's official CLI for Claude.";
const ANTHROPIC_HEADERS = {
  'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20',
  'x-app': 'cli',
  'user-agent': 'claude-code/2.1.290 (external, cli)',
};
const claudeSubscriptionFetch: typeof fetch = async (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set('user-agent', 'claude-code/2.1.290 (external, cli)');
  let body = init?.body;
  if (typeof body === 'string') {
    try {
      const payload = JSON.parse(body) as { system?: unknown };
      const system =
        typeof payload.system === 'string'
          ? payload.system
          : Array.isArray(payload.system) && payload.system.length === 1
            ? (payload.system[0] as { text?: unknown }).text
            : undefined;
      if (typeof system === 'string' && system.startsWith(ANTHROPIC_IDENTITY)) {
        const rest = system.slice(ANTHROPIC_IDENTITY.length).trim();
        body = JSON.stringify({
          ...payload,
          system: [
            { type: 'text', text: ANTHROPIC_IDENTITY },
            ...(rest ? [{ type: 'text', text: rest }] : []),
          ],
        });
      }
    } catch {
      // Leave malformed payloads to the provider SDK's normal error handling.
    }
  }
  return boundedFetch(input, { ...init, headers, ...(body !== undefined ? { body } : {}) });
};
const API_BASES: Record<Exclude<ProviderKind, 'openai-compatible' | 'replicate'>, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  openrouter: 'https://openrouter.ai/api/v1',
  groq: 'https://api.groq.com/openai/v1',
  xai: 'https://api.x.ai/v1',
};
const MAX_MODEL_CACHE_ENTRIES = 64;
const PROVIDER_MODELS_TTL_MS = 5 * 60 * 1000;

type ListedModel = {
  id?: string;
  name?: string;
  display_name?: string;
  capabilities?: {
    effort?: Record<string, { supported?: boolean }>;
    image_input?: { supported?: boolean };
    pdf_input?: { supported?: boolean };
  };
};

function listedModel(item: ListedModel): ModelSummary[] {
  if (!item.id) return [];
  const { capabilities } = item;
  return [
    {
      id: item.id,
      displayName: item.display_name ?? item.name,
      ...(capabilities
        ? {
            inputModalities: [
              'text',
              ...(capabilities.image_input?.supported ? ['image'] : []),
              ...(capabilities.pdf_input?.supported ? ['pdf'] : []),
            ],
            reasoningEfforts: capabilities.effort
              ? Object.entries(capabilities.effort).flatMap(([level, info]) =>
                  info?.supported ? [level] : [],
                )
              : undefined,
          }
        : {}),
    },
  ];
}

function toModelMessage(message: ChatMessage): ModelMessage {
  if (typeof message.content === 'string')
    return { role: message.role, content: message.content } as ModelMessage;
  const parts = message.content.map((part) => {
    switch (part.type) {
      case 'text':
        return part;
      case 'image':
        return {
          type: 'file',
          data: Buffer.from(part.data, 'base64'),
          mediaType: part.mediaType,
        };
      case 'file':
        if (message.role === 'user' && part.mediaType.startsWith('text/')) {
          const text = Buffer.from(part.data, 'base64').toString('utf8');
          return { type: 'text', text: `${part.filename ?? 'Text attachment'}\n\n${text}` };
        }
        return {
          type: 'file',
          data: Buffer.from(part.data, 'base64'),
          mediaType: part.mediaType,
          ...(part.filename ? { filename: part.filename } : {}),
        };
      case 'tool-call':
        return {
          type: 'tool-call',
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          input: part.input,
        };
      case 'tool-result':
        return {
          type: 'tool-result',
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          output: part.isError
            ? {
                type: 'error-text',
                value: typeof part.output === 'string' ? part.output : JSON.stringify(part.output),
              }
            : { type: 'json', value: part.output },
        };
      default:
        return part;
    }
  });
  return { role: message.role, content: parts } as ModelMessage;
}

function usageFrom(value: {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  totalTokens?: number | undefined;
  inputTokenDetails?:
    | {
        cacheReadTokens?: number | undefined;
        cacheWriteTokens?: number | undefined;
      }
    | undefined;
}): ChatUsage {
  const count = (tokens: number | undefined) =>
    tokens !== undefined && Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : null;
  return {
    inputTokens: count(value.inputTokens),
    outputTokens: count(value.outputTokens),
    totalTokens: count(value.totalTokens),
    cachedInputTokens: count(value.inputTokenDetails?.cacheReadTokens),
    cacheWriteInputTokens: count(value.inputTokenDetails?.cacheWriteTokens),
    costUsd: null,
  };
}

interface ConnectedProvider {
  id: string;
  kind: ProviderKind;
  mode: 'api' | 'subscription';
  credentialKind: string;
  baseUrl: string | null;
  credential: string;
}

interface ProviderDiscovery {
  search: NonNullable<ReturnType<typeof nativeToolSearch>>;
  tools: readonly LlmToolSpec[];
  history: NativeToolSearchHistory;
}

class NativeToolSearchRejected extends Error {}

const tokensShape = (value: string): { access_token: string; refresh_token: string } => {
  const parsed: unknown = JSON.parse(value);
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !('access_token' in parsed) ||
    typeof parsed.access_token !== 'string' ||
    !('refresh_token' in parsed) ||
    typeof parsed.refresh_token !== 'string'
  ) {
    throw new Error('ChatGPT sign-in must be renewed.');
  }
  return { access_token: parsed.access_token, refresh_token: parsed.refresh_token };
};

function accessTokenExpiresAt(token: string): number {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as { exp?: number };
    return payload.exp ?? 0;
  } catch {
    return 0;
  }
}

export class ProviderModelGatewayAdapter implements ProviderModelGateway, AudioGateway {
  constructor({
    database,
    masterKeyring,
  }: {
    database: { db: LegacyJianDatabase };
    masterKeyring: MasterKeyring;
  }) {
    this.db = database.db;
    this.masterKeyring = masterKeyring;
  }

  private readonly db: LegacyJianDatabase;
  private readonly masterKeyring: MasterKeyring;
  private readonly modelCache = new Map<string, { expiresAt: number; models: ModelSummary[] }>();
  private readonly metadata = new ModelMetadata();

  private cacheModels(key: string, models: ModelSummary[]): void {
    this.modelCache.delete(key);
    this.modelCache.set(key, { expiresAt: Date.now() + PROVIDER_MODELS_TTL_MS, models });
    while (this.modelCache.size > MAX_MODEL_CACHE_ENTRIES) {
      const oldestKey = this.modelCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.modelCache.delete(oldestKey);
    }
  }

  private async connection(
    tenantId: string,
    kind: ProviderKind,
    accountId?: string,
  ): Promise<ConnectedProvider> {
    const accounts = await this.db
      .select()
      .from(providers)
      .where(
        and(
          eq(providers.tenantId, tenantId),
          eq(providers.kind, kind),
          eq(providers.active, true),
          isNull(providers.revokedAt),
          ...(accountId ? [eq(providers.id, accountId)] : []),
        ),
      )
      .limit(2);
    if (accounts.length === 0)
      throw new ProviderAccountSelectionError(`No active ${kind} account is connected.`);
    if (accounts.length > 1)
      throw new ProviderAccountSelectionError(`Choose an active ${kind} account.`);
    const account = accounts[0];
    if (!account)
      throw new ProviderAccountSelectionError(`No active ${kind} account is connected.`);
    const [stored] = await this.db
      .select({ envelope: gatewaySecrets.envelope })
      .from(gatewaySecrets)
      .where(
        and(
          eq(gatewaySecrets.tenantId, tenantId),
          eq(gatewaySecrets.name, `provider:${account.id}`),
        ),
      )
      .limit(1);
    if (!stored) throw new Error(`The active ${kind} account needs to be connected again.`);
    const clear = this.masterKeyring.decryptCredential(
      tenantId,
      account.id,
      stored.envelope as CipherEnvelope,
    );
    try {
      return {
        id: account.id,
        kind: account.kind as ProviderKind,
        mode:
          account.authMode === 'subscription' || account.authMode === 'codex'
            ? 'subscription'
            : 'api',
        credentialKind: account.credential ?? 'api-key',
        baseUrl: account.baseUrl,
        credential: clear.toString('utf8'),
      };
    } finally {
      clear.fill(0);
    }
  }

  async complete(input: {
    tenantId: string;
    provider: ChatProviderKind;
    accountId?: string;
    modelId: string;
    messages: ChatMessage[];
    tools?: import('#gateway/core/llm/ports.js').LlmToolSpec[];
    maxOutputTokens?: number;
    temperature?: number;
  }): Promise<ChatCompletion> {
    let text = '';
    let usage: ChatUsage = {
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      cachedInputTokens: null,
      costUsd: null,
    };
    let finishReason: string | undefined;
    const toolCalls: ChatCompletion['toolCalls'] = [];
    for await (const event of this.stream(input)) {
      if (event.type === 'text-delta') text += event.text;
      if (event.type === 'usage') usage = event.usage;
      if (event.type === 'finish') finishReason = event.reason;
      if (event.type === 'tool-call') toolCalls.push(event);
    }
    if (!finishReason) throw new Error('The provider ended without a finish event.');
    return {
      provider: input.provider,
      modelId: input.modelId,
      text,
      finishReason,
      toolCalls,
      usage,
    };
  }

  knownModelLimits(provider: ProviderKind, modelId: string): RuntimeModelLimits | undefined {
    return this.metadata.knownModelLimits(provider, modelId);
  }

  async nativeToolDiscovery(selection: ModelSelection): Promise<NativeToolDiscovery | undefined> {
    const { tenantId, provider, accountId, modelId } = selection;
    const search = nativeToolSearch(provider, modelId);
    if (!search) return undefined;
    const { mode, id } = await this.connection(tenantId, provider, accountId);
    if (mode !== 'api') return undefined;

    const gateway = this;
    const history = new NativeToolSearchHistory(search.name);
    let nativeRejected = false;
    return {
      async *stream(input, deferredTools) {
        if (
          input.tenantId !== tenantId ||
          input.provider !== provider ||
          input.modelId !== modelId ||
          input.accountId !== accountId
        )
          throw new Error('The tool discovery session belongs to a different model selection.');

        const scoped = { ...input, accountId: id };
        if (!nativeRejected && deferredTools.length) {
          let emitted = false;
          try {
            for await (const event of gateway.streamCompletion(scoped, {
              search,
              tools: deferredTools,
              history,
            })) {
              emitted = true;
              yield event;
            }
            return;
          } catch (error) {
            // Retrying an explicit request rejection is safe before a gateway tool call escapes.
            if (emitted || !(error instanceof NativeToolSearchRejected)) throw error;
            nativeRejected = true;
          }
        }
        yield* gateway.stream(scoped);
      },
    };
  }

  private async imageCredential(tenantId: string, provider: ImageProvider, accountId: string) {
    const account = await this.connection(tenantId, provider, accountId);
    if (account.mode !== 'api') {
      throw new ProviderAccountSelectionError('Image generation requires an API account.');
    }
    return account.credential;
  }

  async audioCredential(tenantId: string, provider: SpeechProvider, accountId: string) {
    const account = await this.connection(tenantId, provider, accountId);
    if (account.mode !== 'api') {
      throw new ProviderAccountSelectionError('Audio requires an API account.');
    }
    return account.credential;
  }

  async transcribe(tenantId: string, accountId: string, input: AudioInput, signal?: AbortSignal) {
    const [account] = await this.db
      .select({ kind: providers.kind })
      .from(providers)
      .where(and(eq(providers.tenantId, tenantId), eq(providers.id, accountId)))
      .limit(1);
    const provider = transcriptionProviders.find((kind) => kind === account?.kind);
    if (!provider)
      throw new ProviderAccountSelectionError('Choose a supported transcription account.');
    const credential = await this.audioCredential(tenantId, provider, accountId);
    const timeout = AbortSignal.timeout(60_000);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    if (provider === 'xai') return transcribeXai(credential, input, requestSignal);
    if (provider === 'google') return transcribeGemini(credential, input, requestSignal);
    return transcribeFile(provider, credential, input, requestSignal);
  }

  async listVoices(tenantId: string, provider: SpeechProvider, accountId: string) {
    const credential = await this.audioCredential(tenantId, provider, accountId);
    const signal = AbortSignal.timeout(15_000);
    if (provider === 'google') return listGeminiVoices(credential, signal);
    if (provider === 'xai') return listXaiVoices(credential, signal);
    if (provider === 'openrouter') return listOpenRouterVoices(credential, signal);
    return listDocumentedVoices(provider);
  }

  async speak(tenantId: string, selection: SpeechSelection, text: string, signal?: AbortSignal) {
    const { provider, accountId, voiceId } = selection;
    const credential = await this.audioCredential(tenantId, provider, accountId);
    const timeout = AbortSignal.timeout(60_000);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const language = selection.language ?? 'auto';
    if (provider === 'google')
      return speakGemini(credential, text, voiceId, requestSignal, language);
    if (provider === 'xai') return speakXai(credential, text, voiceId, requestSignal, language);
    if (provider === 'openai')
      return speakOpenAi(credential, text, voiceId, language, requestSignal);
    return speakFromCatalog(credential, selection, text, requestSignal);
  }

  async generate({
    tenantId,
    selection,
    prompt,
    signal,
  }: Parameters<ImageGenerationGateway['generate']>[0]) {
    const credential = await this.imageCredential(
      tenantId,
      selection.provider,
      selection.accountId,
    );
    return generateProviderImage(selection, credential, prompt, signal);
  }

  async listImageModels(tenantId: string, provider: ImageProvider, accountId: string) {
    return listImageModels(provider, await this.imageCredential(tenantId, provider, accountId));
  }

  async listModels(
    tenantId: string,
    kind: ProviderKind,
    accountId?: string,
  ): Promise<ModelSummary[]> {
    if (kind === 'replicate')
      throw new ProviderAccountSelectionError('Replicate is available for image generation only.');
    const connection = await this.connection(tenantId, kind, accountId);
    const cacheKey = `${tenantId}:${connection.id}`;
    const cached = this.modelCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.models;
    if (cached) this.modelCache.delete(cacheKey);
    const credential = await this.accessCredentialForTenant(connection, tenantId);
    if (kind === 'openai' && connection.mode === 'subscription') {
      const models = await listCodexModels(credential);
      const enriched = await this.metadata.enrich(kind, models);
      const options = enriched.map((model) => withTurnCapabilities(kind, model));
      this.cacheModels(cacheKey, options);
      return options;
    }
    const base =
      connection.baseUrl?.replace(/\/+$/, '') ??
      (kind === 'openai-compatible' ? undefined : API_BASES[kind]);
    if (!base) throw new Error(`Model listing is not supported for ${kind}.`);
    const headers: Record<string, string> = { accept: 'application/json' };
    if (kind === 'anthropic' && connection.mode === 'subscription') {
      headers.authorization = `Bearer ${credential}`;
      Object.assign(headers, ANTHROPIC_HEADERS);
    } else if (kind === 'anthropic') {
      headers['x-api-key'] = credential;
      headers['anthropic-version'] = '2023-06-01';
    } else if (kind === 'google') {
      headers['x-goog-api-key'] = credential;
    } else {
      headers.authorization = `Bearer ${credential}`;
    }
    const rows: ModelSummary[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10 && rows.length < 1000; page += 1) {
      const url = new URL(`${base}/models`);
      if (kind === 'google') {
        url.searchParams.set('pageSize', '1000');
        if (cursor) url.searchParams.set('pageToken', cursor);
      } else if (kind === 'anthropic') {
        url.searchParams.set('limit', '1000');
        if (cursor) url.searchParams.set('after_id', cursor);
      } else if (kind === 'openai') {
        url.searchParams.set('limit', '100');
        if (cursor) url.searchParams.set('after', cursor);
      } else if (kind === 'openrouter') {
        url.searchParams.set('output_modalities', 'all');
      }
      const response = await boundedFetch(url, { headers, signal: AbortSignal.timeout(15_000) });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new Error(`${kind} model catalog request failed (${response.status}).`);
      }
      const payload = (await response.json()) as {
        data?: ListedModel[];
        models?: Array<{
          name?: string;
          displayName?: string;
          inputTokenLimit?: number;
          outputTokenLimit?: number;
        }>;
        has_more?: boolean;
        last_id?: string;
        nextPageToken?: string;
      };
      if (kind === 'google') {
        rows.push(
          ...(payload.models ?? []).slice(0, 1000 - rows.length).flatMap((item) => {
            const id = item.name?.replace(/^models\//, '');
            return id
              ? [
                  {
                    id,
                    ...(item.displayName ? { displayName: item.displayName } : {}),
                    ...(item.inputTokenLimit ? { contextWindow: item.inputTokenLimit } : {}),
                    ...(item.outputTokenLimit ? { maxOutputTokens: item.outputTokenLimit } : {}),
                  },
                ]
              : [];
          }),
        );
        cursor = payload.nextPageToken;
      } else {
        rows.push(...(payload.data ?? []).slice(0, 1000 - rows.length).flatMap(listedModel));
        cursor = payload.has_more && payload.last_id ? payload.last_id : undefined;
      }
      if (!cursor) break;
    }
    const enriched = await this.metadata.enrich(kind, rows.slice(0, 1000));
    const options = enriched.map((model) => withTurnCapabilities(kind, model));
    this.cacheModels(cacheKey, options);
    return options;
  }

  stream(input: ChatStreamInput): AsyncIterable<LlmEvent> {
    return this.streamCompletion(input);
  }

  private async *streamCompletion(
    input: ChatStreamInput,
    discovery?: ProviderDiscovery,
  ): AsyncIterable<LlmEvent> {
    const providerOptions = toProviderOptions(input.provider, input.modelId, input);
    const stop = new AbortController();
    const deadline = AbortSignal.timeout(120_000);
    const signal = AbortSignal.any([
      stop.signal,
      deadline,
      ...(input.abortSignal ? [input.abortSignal] : []),
    ]);
    signal.throwIfAborted();
    if (input.provider !== 'openai-compatible') void this.metadata.load();
    const connection = await this.connection(input.tenantId, input.provider, input.accountId);
    if (connection.mode !== 'api') discovery = undefined;
    signal.throwIfAborted();
    const credential = await this.accessCredentialForTenant(connection, input.tenantId, signal);
    signal.throwIfAborted();
    const instructions: import('ai').SystemModelMessage[] = [];
    if (input.provider === 'anthropic' && connection.mode === 'subscription') {
      instructions.push({ role: 'system', content: ANTHROPIC_IDENTITY });
    }
    const messages: ModelMessage[] = [];
    for (const message of input.messages) {
      if (message.role !== 'system') {
        const modelMessage = toModelMessage(message);
        messages.push(discovery?.history.replay(modelMessage) ?? modelMessage);
      } else if (typeof message.content === 'string')
        instructions.push({ role: 'system', content: message.content });
    }
    const result = streamText({
      model: this.model(connection, input.modelId, credential),
      ...prepareCacheablePrompt({
        provider: input.provider,
        mode: connection.mode,
        instructions,
        messages,
      }),
      providerOptions:
        discovery?.search.provider === 'openai'
          ? {
              ...providerOptions,
              openai: { ...providerOptions?.openai, store: false, parallelToolCalls: false },
            }
          : providerOptions,
      // Error events are handled below. The SDK's default logger can print provider payloads.
      onError: () => {},
      tools: {
        ...this.tools(input.tools),
        ...(discovery && {
          ...this.tools(discovery.tools, discovery.search.provider),
          ...discovery.search.tools,
        }),
      },
      ...(discovery && {
        onStepEnd: ({ response }) => discovery.history.remember(response.messages),
      }),
      maxRetries: 2,
      maxOutputTokens: input.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS,
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      abortSignal: signal,
    });
    const reader = result.fullStream.getReader();
    const cancelRead = () => {
      void reader.cancel().catch(() => {});
    };
    signal.addEventListener('abort', cancelRead, { once: true });
    let bytes = 0;
    let events = 0;
    try {
      while (true) {
        signal.throwIfAborted();
        const { value: part, done } = await reader.read();
        signal.throwIfAborted();
        if (done) break;
        events += 1;
        if (events > 32_000) throw new Error('The model exceeded the stream event limit.');
        if (discovery && part.type === 'error' && rejectedNativeToolSearch(part.error))
          throw new NativeToolSearchRejected('The provider rejected native tool search.');
        if (discovery && 'providerExecuted' in part && part.providerExecuted) continue;
        const event = this.toEvent(part);
        if (event) {
          bytes += Buffer.byteLength(JSON.stringify(event));
          if (bytes > 1_000_000) throw new Error('The model exceeded the output byte limit.');
          yield event;
        }
        if (part.type === 'finish') {
          const usage = usageFrom(part.totalUsage);
          usage.costUsd =
            input.fast || connection.mode === 'subscription'
              ? null
              : this.metadata.estimateCost(input.provider, input.modelId, usage);
          yield { type: 'usage', usage };
          yield { type: 'finish', reason: part.finishReason };
          return;
        }
      }
      throw new Error('The provider ended without a finish event.');
    } finally {
      // The SDK tees fullStream internally. Abort upstream before cancelling just our branch.
      signal.removeEventListener('abort', cancelRead);
      stop.abort();
      cancelRead();
      reader.releaseLock();
    }
  }

  private toEvent(part: import('ai').TextStreamPart<import('ai').ToolSet>): LlmEvent | undefined {
    switch (part.type) {
      case 'text-delta':
        return { type: part.type, text: part.text };
      case 'tool-call':
        return {
          type: part.type,
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          input: part.input,
        };
      case 'tool-result':
        return {
          type: part.type,
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          output: part.output,
        };
      case 'error':
      case 'abort':
        throw new Error('The provider stream failed.');
      default:
        return undefined;
    }
  }

  private tools(
    specs: readonly LlmToolSpec[] = [],
    deferred?: ProviderDiscovery['search']['provider'],
  ) {
    return Object.fromEntries(
      specs
        .toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        .map((spec) => [
          spec.name,
          tool({
            description: spec.description,
            inputSchema: jsonSchema(spec.inputSchema as import('ai').JSONSchema7),
            ...(deferred && { providerOptions: { [deferred]: { deferLoading: true } } }),
          }),
        ]),
    );
  }

  private async accessCredentialForTenant(
    connection: ConnectedProvider,
    tenantId: string,
    signal?: AbortSignal,
  ): Promise<string> {
    if (connection.kind !== 'openai' || connection.mode !== 'subscription')
      return connection.credential;
    const tokens = tokensShape(connection.credential);
    if (accessTokenExpiresAt(tokens.access_token) > Math.floor(Date.now() / 1000) + 120)
      return tokens.access_token;
    const response = await boundedFetch('https://auth.openai.com/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: 'app_EMoamEEZ73f0CkXaXp7hrann',
      }),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(20_000)])
        : AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error('ChatGPT login expired; reconnect the account.');
    }
    const result = (await response.json()) as { access_token?: unknown; refresh_token?: unknown };
    if (typeof result.access_token !== 'string' || result.access_token.length === 0) {
      throw new Error('ChatGPT returned an invalid refresh response.');
    }
    const refreshToken =
      typeof result.refresh_token === 'string' ? result.refresh_token : tokens.refresh_token;
    const next = JSON.stringify({ access_token: result.access_token, refresh_token: refreshToken });
    const envelope = this.masterKeyring.encryptCredential(tenantId, connection.id, next);
    await this.db
      .update(gatewaySecrets)
      .set({ envelope, updatedAt: new Date() })
      .where(
        and(
          eq(gatewaySecrets.tenantId, tenantId),
          eq(gatewaySecrets.name, `provider:${connection.id}`),
        ),
      );
    connection.credential = next;
    return result.access_token;
  }

  private model(connection: ConnectedProvider, modelId: string, credential: string) {
    switch (connection.kind) {
      case 'replicate':
        throw new ProviderAccountSelectionError(
          'Replicate is available for image generation only.',
        );
      case 'openai':
        return connection.mode === 'subscription'
          ? createCodexModel(credential, modelId)
          : createOpenAI({ apiKey: credential, fetch: boundedFetch })(modelId);
      case 'anthropic':
        return connection.mode === 'subscription'
          ? createAnthropic({
              authToken: credential,
              headers: ANTHROPIC_HEADERS,
              fetch: claudeSubscriptionFetch,
            })(modelId)
          : createAnthropic({ apiKey: credential, fetch: boundedFetch })(modelId);
      case 'google':
        return createGoogleGenerativeAI({ apiKey: credential, fetch: boundedFetch })(modelId);
      case 'openrouter':
        return createOpenAICompatible({
          name: 'openrouter',
          apiKey: credential,
          fetch: boundedFetch,
          baseURL: connection.baseUrl ?? API_BASES.openrouter,
        }).chatModel(modelId);
      case 'groq':
        return createOpenAICompatible({
          name: 'groq',
          apiKey: credential,
          fetch: boundedFetch,
          baseURL: API_BASES.groq,
        }).chatModel(modelId);
      case 'xai':
        return createOpenAICompatible({
          name: 'xai',
          apiKey: credential,
          fetch: boundedFetch,
          baseURL: API_BASES.xai,
        }).chatModel(modelId);
      case 'openai-compatible':
        if (!connection.baseUrl) throw new Error('OpenAI-compatible provider has no base URL.');
        return createOpenAICompatible({
          name: 'compatible',
          apiKey: credential,
          fetch: boundedFetch,
          baseURL: connection.baseUrl,
        }).chatModel(modelId);
    }
  }
}
