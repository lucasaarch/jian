import type { ChatUsage, ModelSummary, RuntimeModelLimits } from '../../core/llm/ports.js';
import type { ProviderKind } from '../../core/providers/provider.js';
import { boundedFetch } from '../http-client/bounded-fetch.js';

const MODEL_METADATA_TTL_MS = 4 * 60 * 60 * 1000;
const MODELS_DEV_URL = 'https://models.dev/api.json';
type ModelCatalogPayload = Record<string, { models?: Record<string, Record<string, unknown>> }>;

function cacheCost(
  tokens: number | null | undefined,
  rate: unknown,
  expectsUsage: boolean,
): number | null {
  if (tokens == null) return expectsUsage || typeof rate === 'number' ? null : 0;
  if (!Number.isSafeInteger(tokens) || tokens < 0) return null;
  if (tokens === 0) return 0;
  return typeof rate === 'number' && Number.isFinite(rate) && rate >= 0 ? tokens * rate : null;
}

export class ModelMetadata {
  private catalogCache: { expiresAt: number; value: ModelCatalogPayload } | undefined;
  private catalogLoad: Promise<ModelCatalogPayload | undefined> | undefined;

  async enrich(kind: ProviderKind, models: ModelSummary[]): Promise<ModelSummary[]> {
    const vendor = kind;
    if (kind === 'openai-compatible') return models;
    const catalog = await this.load();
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

  knownModelLimits(provider: ProviderKind, modelId: string): RuntimeModelLimits | undefined {
    const cache = this.catalogCache;
    if (!cache || cache.expiresAt <= Date.now()) return undefined;
    const entry = cache.value[provider]?.models?.[modelId];
    const limits = entry?.limit as Record<string, unknown> | undefined;
    const { context, output } = limits ?? {};
    const hasWindow = typeof context === 'number' && Number.isSafeInteger(context) && context >= 2;
    const tools = typeof entry?.tool_call === 'boolean' ? entry.tool_call : undefined;
    if (!hasWindow && tools === undefined) return undefined;
    return {
      contextWindow: hasWindow ? context : undefined,
      maxOutputTokens:
        typeof output === 'number' && Number.isSafeInteger(output) && output > 0
          ? output
          : undefined,
      tools,
    };
  }

  estimateCost(provider: ProviderKind, modelId: string, usage: ChatUsage): number | null {
    const entry = this.catalogCache?.value[provider]?.models?.[modelId];
    const cost = entry?.cost as Record<string, unknown> | undefined;
    if (
      typeof cost?.input !== 'number' ||
      typeof cost.output !== 'number' ||
      !Number.isFinite(cost.input) ||
      !Number.isFinite(cost.output) ||
      cost.input < 0 ||
      cost.output < 0 ||
      usage.inputTokens === null ||
      usage.outputTokens === null ||
      !Number.isSafeInteger(usage.inputTokens) ||
      !Number.isSafeInteger(usage.outputTokens) ||
      usage.inputTokens < 0 ||
      usage.outputTokens < 0
    )
      return null;
    const expectsReadUsage =
      provider === 'anthropic' || provider === 'openai' || provider === 'google';
    // Legacy OpenAI tariffs only price reads. Newer tariffs with a write rate require write usage.
    const expectsWriteUsage = provider === 'anthropic';
    const read = cacheCost(usage.cachedInputTokens, cost.cache_read, expectsReadUsage);
    const write = cacheCost(usage.cacheWriteInputTokens, cost.cache_write, expectsWriteUsage);
    const uncached =
      usage.inputTokens - (usage.cachedInputTokens ?? 0) - (usage.cacheWriteInputTokens ?? 0);
    if (read === null || write === null || uncached < 0) return null;
    return (uncached * cost.input + read + write + usage.outputTokens * cost.output) / 1_000_000;
  }

  async load(): Promise<ModelCatalogPayload | undefined> {
    if (this.catalogCache && this.catalogCache.expiresAt > Date.now())
      return this.catalogCache.value;
    if (this.catalogLoad) return this.catalogLoad;
    this.catalogLoad = (async () => {
      try {
        const response = await boundedFetch(MODELS_DEV_URL, { signal: AbortSignal.timeout(5_000) });
        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          this.catalogCache = { expiresAt: Date.now() + 60_000, value: {} };
          return undefined;
        }
        const value = (await response.json()) as ModelCatalogPayload;
        this.catalogCache = { expiresAt: Date.now() + MODEL_METADATA_TTL_MS, value };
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
}
