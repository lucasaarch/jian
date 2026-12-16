/**
 * Serves model catalogs to the Desktop's composer and settings. Chat models come
 * from the selected account's provider. A public catalog fills in missing limits,
 * capabilities and prices for known providers. Image models come from a maintained
 * list, except OpenRouter, which supplies its own account-authenticated catalog.
 *
 * Check tenant ownership and account activation before reading the process cache.
 * Cache entries use the persisted credential version so a reconnect on one replica
 * invalidates the previously cached models on the others.
 */
import { z } from 'zod';
import type { JianGatewayConfig } from '#gateway/config.js';
import { refreshCodexCredential } from '#gateway/features/provider-device-login.js';
import { providerJson } from '#gateway/features/provider-http.js';
import {
  chatModelProviders,
  type createProviders,
  ProviderSelectionError,
} from '#gateway/features/providers.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '#gateway/routes.js';

// Catalog contracts and provider configuration

const modelResponse = z.object({
  id: z.string(),
  displayName: z.string().optional(),
  contextWindow: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  inputModalities: z.array(z.string()).optional(),
  outputModalities: z.array(z.string()).optional(),
  reasoningEfforts: z.array(z.string()).optional(),
  fast: z.boolean().optional(),
  family: z.string().optional(),
  lifecycle: z.string().optional(),
  tools: z.boolean().optional(),
  price: z.object({ inputPerMillion: z.number(), outputPerMillion: z.number() }).optional(),
});

type Model = z.infer<typeof modelResponse>;
type ChatProvider = z.infer<typeof chatModelProviders>;
type ConnectedAccount = Awaited<ReturnType<ReturnType<typeof createProviders>['select']>>;
const modelCacheTtlMs = 5 * 60_000;
const modelCacheLimit = 64;
const metadataUrl = new URL('https://models.dev/api.json');
const metadataTtlMs = 4 * 60 * 60_000;
const metadataRetryMs = 60_000;
const maxCatalogPages = 10;
const maxCatalogModels = 1000;

const apiBases: Record<Exclude<ChatProvider, 'openai-compatible'>, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  openrouter: 'https://openrouter.ai/api/v1',
  groq: 'https://api.groq.com/openai/v1',
  xai: 'https://api.x.ai/v1',
};

export const imageProviders = z.enum(['openai', 'google', 'xai', 'openrouter', 'replicate']);
type ImageProvider = z.infer<typeof imageProviders>;
const imageModel = z.object({ id: z.string(), label: z.string() });
const imagePresets: Record<Exclude<ImageProvider, 'openrouter'>, z.infer<typeof imageModel>[]> = {
  openai: [
    { id: 'gpt-image-2.6-flare', label: 'GPT Image 2.6 Flare' },
    { id: 'gpt-image-2.6-sunburst', label: 'GPT Image 2.6 Sunburst' },
  ],
  google: [
    { id: 'gemini-3.1-flash-image', label: 'Gemini 3.1 Flash Image' },
    { id: 'gemini-3-pro-image', label: 'Gemini 3 Pro Image' },
  ],
  xai: [{ id: 'grok-imagine-image-2.0', label: 'Grok Imagine Image 2.0' }],
  replicate: [{ id: 'black-forest-labs/flux-schnell', label: 'FLUX.1 Schnell' }],
};
const rasterFormats = new Set(['png', 'jpeg', 'webp']);

const optionalTokenCount = z.number().int().positive().optional().catch(undefined);
const modalities = z.array(z.string()).optional().catch(undefined);
const metadataEntry = z.object({
  name: z.string().optional(),
  limit: z.object({ context: optionalTokenCount, output: optionalTokenCount }).optional(),
  modalities: z.object({ input: modalities, output: modalities }).optional(),
  cost: z
    .object({ input: z.number().nonnegative(), output: z.number().nonnegative() })
    .optional()
    .catch(undefined),
  reasoning_options: z.array(z.object({ type: z.string(), values: modalities })).optional(),
  tool_call: z.boolean().optional(),
  family: z.string().optional(),
  status: z.string().optional(),
});
const metadataCatalog = z.record(
  z.string(),
  z.object({
    models: z.record(z.string(), z.unknown()).optional(),
  }),
);
type MetadataCatalog = z.infer<typeof metadataCatalog>;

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

// Tenant-facing catalog operations

export function createModels(
  accounts: ReturnType<typeof createProviders>,
  tenancyMode: JianGatewayConfig['TENANCY_MODE'],
) {
  const catalogs = new Map<string, { expiresAt: number; models: Model[] }>();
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

  async function fetchChatCatalog(provider: ChatProvider, account: ConnectedAccount) {
    if (provider === 'openai' && account.mode === 'subscription') {
      const { token, version } = await accounts.refreshCodex(account, refreshCodexCredential);
      const models = await listCodexModels(token);
      return { models, version };
    }

    const credential = await accounts.openCredential(account);
    const models = await listApiModels(provider, account, credential, tenancyMode === 'cloud');
    return { models, version: account.credentialVersion };
  }

  function rememberCatalog(key: string, models: Model[]) {
    catalogs.delete(key);
    catalogs.set(key, { expiresAt: Date.now() + modelCacheTtlMs, models });
    if (catalogs.size > modelCacheLimit) {
      const oldest = catalogs.keys().next().value;
      if (oldest !== undefined) catalogs.delete(oldest);
    }
  }

  async function listChat(tenantId: string, provider: ChatProvider, accountId?: string) {
    const account = await accounts.select(tenantId, provider, accountId);
    const cached = catalogs.get(`${account.id}:${account.credentialVersion}`);
    if (cached && cached.expiresAt > Date.now()) return cached.models;

    const upstream = await fetchChatCatalog(provider, account);
    const metadataByModel =
      provider === 'openai-compatible' ? undefined : (await getMetadata())[provider]?.models;
    const models = upstream.models.map((model) =>
      enrichModel(provider, model, metadataByModel?.[model.id]),
    );

    // ChatGPT sign-in can rotate credentials during the fetch. Cache under the version used.
    rememberCatalog(`${account.id}:${upstream.version}`, models);
    return models;
  }

  async function listImages(tenantId: string, provider: ImageProvider, accountId: string) {
    const account = await accounts.select(tenantId, provider, accountId);
    if (account.mode !== 'api') {
      throw new ProviderSelectionError('Image generation requires an API account.');
    }
    if (provider !== 'openrouter') return imagePresets[provider];

    return listOpenRouterImages(await accounts.openCredential(account));
  }

  return { listChat, listImages };
}

// Model capabilities and vendor response formats

function allowedReasoningEfforts(provider: ChatProvider, modelId: string) {
  if (provider === 'anthropic') return ['low', 'medium', 'high', 'xhigh', 'max'];
  if (provider === 'google') {
    return modelId.startsWith('gemini-3') ? ['minimal', 'low', 'medium', 'high'] : [];
  }
  return standardEfforts;
}

function enrichModel(provider: ChatProvider, model: Model, entry: unknown): Model {
  const parsed = metadataEntry.safeParse(entry);
  const metadata = parsed.success ? parsed.data : undefined;
  const allowedEfforts = allowedReasoningEfforts(provider, model.id);
  const advertisedEfforts =
    model.reasoningEfforts ??
    metadata?.reasoning_options?.find((option) => option.type.includes('effort'))?.values;
  const tools = model.tools ?? metadata?.tool_call;
  const supportsUltra =
    provider === 'openai' &&
    tools !== false &&
    advertisedEfforts?.some((effort) => allowedEfforts.includes(effort));

  return {
    ...model,
    displayName: model.displayName ?? metadata?.name,
    contextWindow: model.contextWindow ?? metadata?.limit?.context,
    maxOutputTokens: model.maxOutputTokens ?? metadata?.limit?.output,
    inputModalities: model.inputModalities ?? metadata?.modalities?.input,
    outputModalities: model.outputModalities ?? metadata?.modalities?.output,
    reasoningEfforts: advertisedEfforts?.filter(
      (effort) => allowedEfforts.includes(effort) || (effort === 'ultra' && supportsUltra),
    ),
    fast:
      fastModels[provider]?.some((id) => model.id === id || model.id.startsWith(`${id}-20`)) ??
      false,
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

const modelPage = z.object({
  data: z.array(z.unknown()).optional(),
  models: z.array(z.unknown()).optional(),
  has_more: z.boolean().optional(),
  last_id: z.string().optional(),
  nextPageToken: z.string().optional(),
});

const apiModel = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  display_name: z.string().optional(),
  capabilities: z
    .object({
      effort: z.record(z.string(), z.object({ supported: z.boolean().optional() })).optional(),
      image_input: z.object({ supported: z.boolean().optional() }).optional(),
      pdf_input: z.object({ supported: z.boolean().optional() }).optional(),
    })
    .optional(),
});

const googleModel = z.object({
  name: z.string().min(1),
  displayName: z.string().optional(),
  inputTokenLimit: optionalTokenCount,
  outputTokenLimit: optionalTokenCount,
});

const openRouterImage = z.object({
  id: z
    .string()
    .max(200)
    .regex(/^[\w.-]+\/[\w.:-]+$/),
  name: z.string().optional(),
  supported_parameters: z
    .object({
      output_format: z.object({ values: z.array(z.string()).optional() }).optional(),
    })
    .optional(),
});

/** Used by Defaults. OpenRouter IDs are validated locally since its list can change at any time. */
export function supportsImageModel(provider: ImageProvider, modelId: string) {
  if (provider === 'openrouter') return openRouterImage.shape.id.safeParse(modelId).success;
  return imagePresets[provider].some(({ id }) => id === modelId);
}

async function listOpenRouterImages(credential: string) {
  const payload = await providerJson(new URL(`${apiBases.openrouter}/images/models`), {
    headers: { authorization: `Bearer ${credential}` },
  });
  const { data } = modelPage.parse(payload);
  if (!data) throw new Error('The provider did not return an image model catalog.');

  return data.flatMap((value) => {
    const candidate = openRouterImage.safeParse(value);
    if (!candidate.success) return [];

    const { id, name, supported_parameters } = candidate.data;
    const formats = supported_parameters?.output_format?.values;
    if (formats?.length && !formats.some((format) => rasterFormats.has(format))) return [];
    return [{ id, label: name?.slice(0, 160) || id }];
  });
}

function readModel(provider: ChatProvider, value: unknown): Model[] {
  if (provider === 'google') {
    const parsed = googleModel.safeParse(value);
    if (!parsed.success) return [];
    const { name, displayName, inputTokenLimit, outputTokenLimit } = parsed.data;
    const id = name.replace(/^models\//, '');
    return id
      ? [{ id, displayName, contextWindow: inputTokenLimit, maxOutputTokens: outputTokenLimit }]
      : [];
  }

  const parsed = apiModel.safeParse(value);
  if (!parsed.success) return [];
  const { id, display_name, name, capabilities } = parsed.data;
  return [
    {
      id,
      displayName: display_name ?? name,
      inputModalities: capabilities
        ? [
            'text',
            ...(capabilities.image_input?.supported ? ['image'] : []),
            ...(capabilities.pdf_input?.supported ? ['pdf'] : []),
          ]
        : undefined,
      reasoningEfforts: capabilities?.effort
        ? Object.entries(capabilities.effort)
            .filter(([, info]) => info.supported)
            .map(([level]) => level)
        : undefined,
    },
  ];
}

function catalogHeaders(
  provider: ChatProvider,
  mode: ConnectedAccount['mode'],
  credential: string,
) {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (provider === 'google') {
    headers['x-goog-api-key'] = credential;
  } else if (provider === 'anthropic' && mode === 'api') {
    headers['x-api-key'] = credential;
    headers['anthropic-version'] = '2023-06-01';
  } else {
    headers.authorization = `Bearer ${credential}`;
    if (provider === 'anthropic') {
      headers['anthropic-beta'] = 'claude-code-20250219,oauth-2025-04-20';
      headers['x-app'] = 'cli';
      headers['user-agent'] = 'claude-code/2.1.290 (external, cli)';
    }
  }
  return headers;
}

function catalogPageUrl(base: string, provider: ChatProvider, cursor?: string) {
  const url = new URL(`${base}/models`);
  if (provider === 'google') {
    url.searchParams.set('pageSize', '1000');
    if (cursor) url.searchParams.set('pageToken', cursor);
  } else if (provider === 'openai' || provider === 'anthropic') {
    url.searchParams.set('limit', provider === 'openai' ? '100' : '1000');
    if (cursor) url.searchParams.set(provider === 'openai' ? 'after' : 'after_id', cursor);
  } else if (provider === 'openrouter') {
    url.searchParams.set('output_modalities', 'all');
  }
  return url;
}

function nextCatalogCursor(provider: ChatProvider, page: z.infer<typeof modelPage>) {
  if (provider === 'google') return page.nextPageToken;
  if ((provider === 'openai' || provider === 'anthropic') && page.has_more) return page.last_id;
}

async function listApiModels(
  provider: ChatProvider,
  account: ConnectedAccount,
  credential: string,
  cloud: boolean,
) {
  const base = provider === 'openai-compatible' ? account.baseUrl : apiBases[provider];
  if (!base) throw new Error('OpenAI-compatible provider has no base URL.');

  const headers = catalogHeaders(provider, account.mode, credential);
  const signal = AbortSignal.timeout(45_000);
  const rows: Model[] = [];
  let cursor: string | undefined;

  // Bound vendor pagination and share one deadline across the whole catalog request.
  for (let page = 0; page < maxCatalogPages && rows.length < maxCatalogModels; page += 1) {
    const url = catalogPageUrl(base, provider, cursor);
    const response = modelPage.parse(
      await providerJson(url, { headers, signal }, cloud && provider === 'openai-compatible'),
    );
    const items = provider === 'google' ? response.models : response.data;
    if (!items) throw new Error('The provider did not return a model catalog.');
    const remaining = maxCatalogModels - rows.length;
    rows.push(...items.slice(0, remaining).flatMap((item) => readModel(provider, item)));

    const next = nextCatalogCursor(provider, response);
    if (!next || next === cursor) break;
    cursor = next;
  }
  return rows;
}

const codexClaims = z.object({
  'https://api.openai.com/auth': z.object({
    chatgpt_account_id: z.string().min(1),
    chatgpt_data_residency: z.string().optional(),
  }),
});
const codexCatalog = z.object({
  models: z
    .array(
      z.object({
        slug: z.string().min(1).optional(),
        display_name: z.string().optional(),
        visibility: z.string().optional(),
        supported_reasoning_levels: z.array(z.object({ effort: z.string().optional() })).optional(),
      }),
    )
    .default([]),
});

async function listCodexModels(token: string): Promise<Model[]> {
  const account = codexClaims.parse(
    JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()),
  );
  const claims = account['https://api.openai.com/auth'];
  const url = new URL('https://chatgpt.com/backend-api/codex/models');
  url.searchParams.set('client_version', '0.177.3');
  const payload = codexCatalog.parse(
    await providerJson(url, {
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${token}`,
        'ChatGPT-Account-ID': claims.chatgpt_account_id,
        ...(claims.chatgpt_data_residency
          ? { 'x-openai-internal-codex-residency': claims.chatgpt_data_residency }
          : {}),
      },
    }),
  );

  return payload.models
    .flatMap((model) => {
      if (!model.slug || ['hide', 'hidden'].includes(model.visibility ?? '')) return [];
      return [
        {
          id: model.slug,
          displayName: model.display_name,
          reasoningEfforts: model.supported_reasoning_levels?.flatMap(({ effort }) =>
            effort ? [effort] : [],
          ),
        },
      ];
    })
    .slice(0, 200);
}

// HTTP endpoints

const chatSchema = {
  operationId: 'listLlmModels',
  summary: 'List models available to the active provider account',
  querystring: z.object({ provider: chatModelProviders, accountId: z.uuid().optional() }),
  response: {
    200: z.array(modelResponse),
    401: errorResponseSchema,
    409: errorResponseSchema,
    502: errorResponseSchema,
  },
};

const imageSchema = {
  operationId: 'listImageModels',
  summary: 'List supported image models for an active provider account',
  querystring: z.object({ provider: imageProviders, accountId: z.uuid() }),
  response: {
    ...tenantRouteErrorResponses,
    200: z.array(imageModel),
    409: errorResponseSchema,
    502: errorResponseSchema,
  },
};

export function createModelEndpoints(models: ReturnType<typeof createModels>) {
  const listChat: RouteHandler<typeof chatSchema> = async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    const { provider, accountId } = request.query;

    try {
      return await models.listChat(request.tenantId, provider, accountId);
    } catch (error) {
      if (error instanceof ProviderSelectionError)
        return reply.code(409).send({ error: error.message });
      request.log.warn({ provider }, 'Provider model catalog could not be loaded');
      return reply
        .code(502)
        .send({ error: 'Could not retrieve models from the connected provider.' });
    }
  };

  const listImages: RouteHandler<typeof imageSchema> = async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    const { provider, accountId } = request.query;

    try {
      return await models.listImages(request.tenantId, provider, accountId);
    } catch (error) {
      if (error instanceof ProviderSelectionError)
        return reply.code(409).send({ error: error.message });
      request.log.warn({ provider }, 'Provider image catalog could not be loaded');
      return reply.code(502).send({ error: 'Could not load image models from the provider.' });
    }
  };

  return {
    listLlmModels: { schema: chatSchema, handler: listChat },
    listImageModels: { schema: imageSchema, handler: listImages },
  };
}
