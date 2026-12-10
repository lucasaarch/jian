import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { jsonSchema, type ModelMessage, streamText, tool } from 'ai';
import { and, eq, isNull } from 'drizzle-orm';
import {
  type ChatCompletion,
  type ChatMessage,
  type ChatUsage,
  type LlmEvent,
  type ModelSummary,
  ProviderAccountSelectionError,
  type ProviderModelGateway,
} from '../../core/llm/ports.js';
import type { ProviderKind } from '../../core/providers/provider.js';
import type { JianDatabase } from '../database/postgres-database.js';
import { gatewaySecrets, providers } from '../database/schema.js';
import type { CipherEnvelope, MasterKeyring } from '../security/master-keyring.js';
import { createCodexModel, listCodexModels } from './codex-model.js';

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
  return fetch(input, { ...init, headers, ...(body !== undefined ? { body } : {}) });
};
const API_BASES: Record<Exclude<ProviderKind, 'openai-compatible'>, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  openrouter: 'https://openrouter.ai/api/v1',
  groq: 'https://api.groq.com/openai/v1',
  xai: 'https://api.x.ai/v1',
};
const MODEL_CATALOG_TTL = 4 * 60 * 60 * 1000;
const MAX_MODEL_CACHE_ENTRIES = 256;
const MODELS_DEV_URL = 'https://models.dev/api.json';
type ModelCatalogPayload = Record<string, { models?: Record<string, Record<string, unknown>> }>;

function toModelMessage(message: ChatMessage): ModelMessage {
  if (typeof message.content === 'string')
    return { role: message.role, content: message.content } as ModelMessage;
  const parts = message.content.map((part) => {
    switch (part.type) {
      case 'text':
        return part;
      case 'image':
        return {
          type: 'image',
          image: Buffer.from(part.data, 'base64'),
          mediaType: part.mediaType,
        };
      case 'file':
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
  inputTokenDetails?: { cacheReadTokens?: number | undefined } | undefined;
}): ChatUsage {
  return {
    inputTokens: value.inputTokens ?? null,
    outputTokens: value.outputTokens ?? null,
    totalTokens: value.totalTokens ?? null,
    cachedInputTokens: value.inputTokenDetails?.cacheReadTokens ?? null,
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

export class ProviderModelGatewayAdapter implements ProviderModelGateway {
  constructor({
    database,
    masterKeyring,
  }: {
    database: { db: JianDatabase };
    masterKeyring: MasterKeyring;
  }) {
    this.db = database.db;
    this.masterKeyring = masterKeyring;
  }

  private readonly db: JianDatabase;
  private readonly masterKeyring: MasterKeyring;
  private readonly modelCache = new Map<string, { expiresAt: number; models: ModelSummary[] }>();
  private catalogCache: { expiresAt: number; value: ModelCatalogPayload } | undefined;
  private catalogLoad: Promise<ModelCatalogPayload | undefined> | undefined;

  private cacheModels(key: string, models: ModelSummary[]): void {
    this.modelCache.delete(key);
    this.modelCache.set(key, { expiresAt: Date.now() + MODEL_CATALOG_TTL, models });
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
    provider: ProviderKind;
    accountId?: string;
    modelId: string;
    messages: ChatMessage[];
    tools?: import('../../core/llm/ports.js').LlmToolSpec[];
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
    let finishReason = 'unknown';
    const toolCalls: ChatCompletion['toolCalls'] = [];
    for await (const event of this.stream(input)) {
      if (event.type === 'text-delta') text += event.text;
      if (event.type === 'usage') usage = event.usage;
      if (event.type === 'finish') finishReason = event.reason;
      if (event.type === 'tool-call') toolCalls.push(event);
    }
    return {
      provider: input.provider,
      modelId: input.modelId,
      text,
      finishReason,
      toolCalls,
      usage,
    };
  }

  async listModels(
    tenantId: string,
    kind: ProviderKind,
    accountId?: string,
  ): Promise<ModelSummary[]> {
    const connection = await this.connection(tenantId, kind, accountId);
    const cacheKey = `${tenantId}:${connection.id}`;
    const cached = this.modelCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.models;
    if (cached) this.modelCache.delete(cacheKey);
    const credential = await this.accessCredentialForTenant(connection, tenantId);
    if (kind === 'openai' && connection.mode === 'subscription') {
      const models = await listCodexModels(credential);
      const enriched = await this.enrichModels(kind, models);
      this.cacheModels(cacheKey, enriched);
      return enriched;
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
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
      if (!response.ok)
        throw new Error(`${kind} model catalog request failed (${response.status}).`);
      const payload = (await response.json()) as {
        data?: Array<{ id?: string; name?: string; display_name?: string }>;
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
          ...(payload.models ?? []).flatMap((item) => {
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
        rows.push(
          ...(payload.data ?? []).flatMap((item) =>
            item.id
              ? [
                  {
                    id: item.id,
                    ...(item.name || item.display_name
                      ? { displayName: item.name ?? item.display_name }
                      : {}),
                  },
                ]
              : [],
          ),
        );
        cursor = payload.has_more && payload.last_id ? payload.last_id : undefined;
      }
      if (!cursor) break;
    }
    const enriched = await this.enrichModels(kind, rows.slice(0, 1000));
    this.cacheModels(cacheKey, enriched);
    return enriched;
  }

  async *stream(input: {
    tenantId: string;
    provider: ProviderKind;
    accountId?: string;
    modelId: string;
    messages: ChatMessage[];
    tools?: import('../../core/llm/ports.js').LlmToolSpec[];
    maxOutputTokens?: number;
    temperature?: number;
    abortSignal?: AbortSignal;
  }): AsyncIterable<LlmEvent> {
    void this.loadCatalog();
    const connection = await this.connection(input.tenantId, input.provider, input.accountId);
    const credential = await this.accessCredentialForTenant(connection, input.tenantId);
    const messages: ModelMessage[] =
      input.provider === 'anthropic' && connection.mode === 'subscription'
        ? [{ role: 'system', content: ANTHROPIC_IDENTITY }, ...input.messages.map(toModelMessage)]
        : input.messages.map(toModelMessage);
    const result = streamText({
      model: this.model(connection, input.modelId, credential),
      messages,
      tools: this.tools(input.tools),
      maxRetries: 2,
      ...(input.maxOutputTokens ? { maxOutputTokens: input.maxOutputTokens } : {}),
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      abortSignal: input.abortSignal ?? AbortSignal.timeout(120_000),
    });
    for await (const part of result.fullStream) {
      if (part.type === 'text-delta') yield { type: 'text-delta', text: part.text };
      else if (part.type === 'reasoning-delta') yield { type: 'reasoning-delta', text: part.text };
      else if (part.type === 'tool-call')
        yield {
          type: 'tool-call',
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          input: part.input,
        };
      else if (part.type === 'tool-result')
        yield {
          type: 'tool-result',
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          output: part.output,
        };
      else if (part.type === 'finish') {
        const usage = usageFrom(part.totalUsage);
        usage.costUsd = this.estimateCost(input.provider, input.modelId, usage);
        yield { type: 'usage', usage };
        yield { type: 'finish', reason: part.finishReason };
      } else if (part.type === 'error') {
        throw new Error('The provider stream failed.');
      }
    }
  }

  private tools(specs: import('../../core/llm/ports.js').LlmToolSpec[] = []) {
    return Object.fromEntries(
      specs.map((spec) => [
        spec.name,
        tool({
          description: spec.description,
          inputSchema: jsonSchema(spec.inputSchema as import('ai').JSONSchema7),
        }),
      ]),
    );
  }

  private async enrichModels(kind: ProviderKind, models: ModelSummary[]): Promise<ModelSummary[]> {
    const vendor = kind;
    if (kind === 'openai-compatible') return models;
    const catalog = await this.loadCatalog();
    const entries = catalog?.[vendor]?.models;
    if (!entries) return models;
    return models.map((model) => {
      const entry = entries[model.id];
      if (!entry) return model;
      const limits = entry.limit as Record<string, unknown> | undefined;
      const modalities = entry.modalities as Record<string, unknown> | undefined;
      const cost = entry.cost as Record<string, unknown> | undefined;
      const reasoning = entry.reasoning_options as
        | Array<{ type?: string; values?: unknown }>
        | undefined;
      const efforts = reasoning?.find((option) => option.type?.includes('effort'))?.values;
      const inputPrice = typeof cost?.input === 'number' ? cost.input : undefined;
      const outputPrice = typeof cost?.output === 'number' ? cost.output : undefined;
      return {
        ...model,
        ...(model.displayName
          ? {}
          : typeof entry.name === 'string'
            ? { displayName: entry.name }
            : {}),
        ...(model.contextWindow !== undefined
          ? {}
          : typeof limits?.context === 'number'
            ? { contextWindow: limits.context }
            : {}),
        ...(model.maxOutputTokens !== undefined
          ? {}
          : typeof limits?.output === 'number'
            ? { maxOutputTokens: limits.output }
            : {}),
        ...(model.inputModalities
          ? {}
          : Array.isArray(modalities?.input)
            ? {
                inputModalities: modalities.input.filter((v): v is string => typeof v === 'string'),
              }
            : {}),
        ...(model.outputModalities
          ? {}
          : Array.isArray(modalities?.output)
            ? {
                outputModalities: modalities.output.filter(
                  (v): v is string => typeof v === 'string',
                ),
              }
            : {}),
        ...(model.reasoningEfforts
          ? {}
          : Array.isArray(efforts)
            ? { reasoningEfforts: efforts.filter((v): v is string => typeof v === 'string') }
            : {}),
        ...(model.tools !== undefined
          ? {}
          : typeof entry.tool_call === 'boolean'
            ? { tools: entry.tool_call }
            : {}),
        ...(model.family ? {} : typeof entry.family === 'string' ? { family: entry.family } : {}),
        ...(model.lifecycle
          ? {}
          : typeof entry.status === 'string'
            ? { lifecycle: entry.status }
            : {}),
        ...(model.price || inputPrice === undefined || outputPrice === undefined
          ? {}
          : { price: { inputPerMillion: inputPrice, outputPerMillion: outputPrice } }),
      };
    });
  }

  private estimateCost(provider: ProviderKind, modelId: string, usage: ChatUsage): number | null {
    const entry = this.catalogCache?.value[provider]?.models?.[modelId];
    const cost = entry?.cost as Record<string, unknown> | undefined;
    if (
      typeof cost?.input !== 'number' ||
      typeof cost.output !== 'number' ||
      usage.inputTokens === null ||
      usage.outputTokens === null
    )
      return null;
    return (usage.inputTokens * cost.input + usage.outputTokens * cost.output) / 1_000_000;
  }

  private async loadCatalog(): Promise<ModelCatalogPayload | undefined> {
    if (this.catalogCache && this.catalogCache.expiresAt > Date.now())
      return this.catalogCache.value;
    if (this.catalogLoad) return this.catalogLoad;
    this.catalogLoad = (async () => {
      try {
        const response = await fetch(MODELS_DEV_URL, { signal: AbortSignal.timeout(5_000) });
        if (!response.ok) {
          this.catalogCache = { expiresAt: Date.now() + 60_000, value: {} };
          return undefined;
        }
        const value = (await response.json()) as ModelCatalogPayload;
        this.catalogCache = { expiresAt: Date.now() + MODEL_CATALOG_TTL, value };
        return value;
      } catch {
        this.catalogCache = { expiresAt: Date.now() + 60_000, value: {} };
        return undefined;
      } finally {
        this.catalogLoad = undefined;
      }
    })();
    return this.catalogLoad;
  }

  private async accessCredentialForTenant(
    connection: ConnectedProvider,
    tenantId: string,
  ): Promise<string> {
    if (connection.kind !== 'openai' || connection.mode !== 'subscription')
      return connection.credential;
    const tokens = tokensShape(connection.credential);
    if (accessTokenExpiresAt(tokens.access_token) > Math.floor(Date.now() / 1000) + 120)
      return tokens.access_token;
    const response = await fetch('https://auth.openai.com/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: 'app_EMoamEEZ73f0CkXaXp7hrann',
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error('ChatGPT login expired; reconnect the account.');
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
      case 'openai':
        return connection.mode === 'subscription'
          ? createCodexModel(credential, modelId)
          : createOpenAI({ apiKey: credential })(modelId);
      case 'anthropic':
        return connection.mode === 'subscription'
          ? createAnthropic({
              authToken: credential,
              headers: ANTHROPIC_HEADERS,
              fetch: claudeSubscriptionFetch,
            })(modelId)
          : createAnthropic({ apiKey: credential })(modelId);
      case 'google':
        return createGoogleGenerativeAI({ apiKey: credential })(modelId);
      case 'openrouter':
        return createOpenAICompatible({
          name: 'openrouter',
          apiKey: credential,
          baseURL: connection.baseUrl ?? API_BASES.openrouter,
        }).chatModel(modelId);
      case 'groq':
        return createOpenAICompatible({
          name: 'groq',
          apiKey: credential,
          baseURL: API_BASES.groq,
        }).chatModel(modelId);
      case 'xai':
        return createOpenAICompatible({
          name: 'xai',
          apiKey: credential,
          baseURL: API_BASES.xai,
        }).chatModel(modelId);
      case 'openai-compatible':
        if (!connection.baseUrl) throw new Error('OpenAI-compatible provider has no base URL.');
        return createOpenAICompatible({
          name: 'compatible',
          apiKey: credential,
          baseURL: connection.baseUrl,
        }).chatModel(modelId);
    }
  }
}
