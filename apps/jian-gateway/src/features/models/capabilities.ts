/** Enrich provider model listings with shared capability, pricing, and reasoning metadata. */
import { z } from 'zod';
import { providerJson } from '../providers/transport.js';
import type { ChatProvider, Model } from './contracts.js';

const metadataUrl = new URL('https://models.dev/api.json');
const metadataTtlMs = 4 * 60 * 60_000;
const metadataRetryMs = 60_000;
const optionalTokenCount = z.number().int().positive().optional().catch(undefined);
const modalities = z.array(z.string()).optional().catch(undefined);
const metadataEntry = z.object({
  name: z.string().optional(),
  limit: z.object({ context: optionalTokenCount, output: optionalTokenCount }).optional(),
  modalities: z.object({ input: modalities, output: modalities }).optional(),
  cost: z
    .object({
      input: z.number().nonnegative(),
      output: z.number().nonnegative(),
      cache_read: z.number().nonnegative().optional(),
      cache_write: z.number().nonnegative().optional(),
    })
    .optional()
    .catch(undefined),
  reasoning_options: z.array(z.object({ type: z.string(), values: modalities })).optional(),
  tool_call: z.boolean().optional(),
  family: z.string().optional(),
  status: z.string().optional(),
});
const metadataCatalog = z.record(
  z.string(),
  z.object({ models: z.record(z.string(), z.unknown()).optional() }),
);
type MetadataCatalog = z.infer<typeof metadataCatalog>;

interface ModelCostInput {
  provider: ChatProvider;
  modelId: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteInputTokens?: number | null;
}

const standardEfforts = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const fastModels: Partial<Record<ChatProvider, readonly string[]>> = {
  openai: [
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
  ],
  anthropic: ['claude-opus-5-5', 'claude-fable-5-2', 'claude-mythos-5-2'],
};

/** Filter vendor-advertised options to the effort values the Gateway can send. */
export function allowedReasoningEfforts(
  provider: ChatProvider,
  modelId: string,
): readonly string[] {
  if (provider === 'anthropic') return ['low', 'medium', 'high', 'xhigh', 'max'];
  if (provider === 'google') {
    return modelId.startsWith('gemini-3') ? ['minimal', 'low', 'medium', 'high'] : [];
  }
  return standardEfforts;
}

/** Keep the picker and inference aligned for fast mode, including dated model snapshots. */
export function supportsFastModel(provider: ChatProvider, modelId: string) {
  return (
    fastModels[provider]?.some((id) => modelId === id || modelId.startsWith(`${id}-20`)) ?? false
  );
}

/** OpenAI reasoning models reject temperature; rely on the provider's model capabilities. */
export function supportsTemperature(
  provider: ChatProvider,
  model: Model | undefined,
  reasoningEffort?: string,
) {
  if (provider !== 'openai') return true;
  if (reasoningEffort && reasoningEffort !== 'none') return false;

  return Boolean(model && !model.reasoningEfforts?.some((effort) => effort !== 'ultra'));
}

function cachedTokenCost(
  tokens: number | null | undefined,
  rate: number | undefined,
  required: boolean,
) {
  if (tokens == null) return required ? null : 0;
  if (tokens === 0) return 0;
  return rate === undefined ? null : tokens * rate;
}

function enrichModel(provider: ChatProvider, model: Model, entry: unknown): Model {
  const parsed = metadataEntry.safeParse(entry);
  const metadata = parsed.success ? parsed.data : undefined;
  const allowedEfforts = allowedReasoningEfforts(provider, model.id);
  const advertisedEfforts =
    model.reasoningEfforts ??
    metadata?.reasoning_options?.find((option) => option.type.includes('effort'))?.values;
  const tools = model.tools ?? metadata?.tool_call;

  return {
    ...model,
    displayName: model.displayName ?? metadata?.name,
    contextWindow: model.contextWindow ?? metadata?.limit?.context,
    maxOutputTokens: model.maxOutputTokens ?? metadata?.limit?.output,
    inputModalities: model.inputModalities ?? metadata?.modalities?.input,
    outputModalities: model.outputModalities ?? metadata?.modalities?.output,
    // The saved agent runtime can delegate independently of the native effort values.
    reasoningEfforts:
      tools === true
        ? [
            ...(advertisedEfforts?.filter((effort) => allowedEfforts.includes(effort)) ?? []),
            'ultra',
          ]
        : advertisedEfforts?.filter((effort) => allowedEfforts.includes(effort)),
    fast: supportsFastModel(provider, model.id),
    tools,
    family: model.family ?? metadata?.family,
    lifecycle: model.lifecycle ?? metadata?.status,
    price:
      model.price ??
      (metadata?.cost
        ? { inputPerMillion: metadata.cost.input, outputPerMillion: metadata.cost.output }
        : undefined),
  };
}

// Catalog lookups populate this cache. Inference can price usage without a network request.
let metadata: { expiresAt: number; value: MetadataCatalog } | undefined;
let loadingMetadata: Promise<MetadataCatalog> | undefined;

async function loadMetadata() {
  try {
    const payload = await providerJson(metadataUrl, { signal: AbortSignal.timeout(5_000) });
    const value = metadataCatalog.parse(payload);
    metadata = { expiresAt: Date.now() + metadataTtlMs, value };
    return value;
  } catch {
    // Provider models are usable without enrichment. Retry metadata sooner after a failure.
    metadata = { expiresAt: Date.now() + metadataRetryMs, value: {} };
    return metadata.value;
  }
}

async function getMetadata() {
  if (metadata && metadata.expiresAt > Date.now()) return metadata.value;
  loadingMetadata ??= loadMetadata().finally(() => {
    loadingMetadata = undefined;
  });
  return loadingMetadata;
}

export async function enrichModels(provider: ChatProvider, models: Model[]) {
  const catalog = await getMetadata();
  const entries = catalog[provider]?.models;
  return models.map((model) => enrichModel(provider, model, entries?.[model.id]));
}

/** Estimate list price only when the cached tariff and reported token counts are sufficient. */
export function estimateModelCost({
  provider,
  modelId,
  inputTokens,
  outputTokens,
  cachedInputTokens,
  cacheWriteInputTokens,
}: ModelCostInput): number | null {
  if (
    !metadata ||
    metadata.expiresAt <= Date.now() ||
    inputTokens === null ||
    outputTokens === null
  )
    return null;

  const entry = metadataEntry.safeParse(metadata.value[provider]?.models?.[modelId]);
  const rates = entry.success ? entry.data.cost : undefined;
  if (!rates) return null;

  const cacheReadsRequired =
    provider === 'anthropic' || provider === 'openai' || provider === 'google';
  const cacheWritesRequired = provider === 'anthropic' || rates.cache_write !== undefined;
  const cacheReadCost = cachedTokenCost(cachedInputTokens, rates.cache_read, cacheReadsRequired);
  const cacheWriteCost = cachedTokenCost(
    cacheWriteInputTokens,
    rates.cache_write,
    cacheWritesRequired,
  );
  const uncachedInput = inputTokens - (cachedInputTokens ?? 0) - (cacheWriteInputTokens ?? 0);
  if (uncachedInput < 0 || cacheReadCost === null || cacheWriteCost === null) return null;

  const price =
    uncachedInput * rates.input + outputTokens * rates.output + cacheReadCost + cacheWriteCost;
  return price / 1_000_000;
}
