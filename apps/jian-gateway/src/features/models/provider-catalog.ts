/** Adapts each provider's model-list response to the Gateway's catalog shape. */
import { z } from 'zod';
import { codexAccountHeaders, codexOriginator } from '../providers/codex-auth.js';
import { codexApiBase, providerApiBases } from '../providers/endpoints.js';
import { providerJson } from '../providers/transport.js';
import type { ChatProvider, ImageProvider, imageModel, Model } from './contracts.js';

const maxCatalogPages = 10;
const maxCatalogModels = 1000;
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
  inputTokenLimit: z.number().int().positive().optional().catch(undefined),
  outputTokenLimit: z.number().int().positive().optional().catch(undefined),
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

export async function listImageModels(provider: ImageProvider, credential?: string) {
  if (provider !== 'openrouter') return imagePresets[provider];
  if (!credential) throw new Error('OpenRouter image catalog requires an API credential.');
  return listOpenRouterImages(credential);
}

async function listOpenRouterImages(credential: string) {
  const payload = await providerJson(new URL(`${providerApiBases.openrouter}/images/models`), {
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

export function catalogHeaders(
  provider: ChatProvider,
  mode: 'api' | 'subscription',
  credential: string,
) {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (provider === 'google') {
    headers['x-goog-api-key'] = credential;
  } else if (provider === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01';
    if (mode === 'api') {
      headers['x-api-key'] = credential;
    } else {
      headers.authorization = `Bearer ${credential}`;
      headers['anthropic-beta'] = 'claude-code-20250219,oauth-2025-04-20';
      headers['x-app'] = 'cli';
      headers['user-agent'] = 'claude-code/2.1.290 (external, cli)';
    }
  } else {
    headers.authorization = `Bearer ${credential}`;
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

export async function listApiModels(
  provider: ChatProvider,
  account: { mode: 'api' | 'subscription'; baseUrl: string | null },
  credential: string,
  cloud: boolean,
) {
  const base = provider === 'openai-compatible' ? account.baseUrl : providerApiBases[provider];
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

const codexCatalog = z.object({
  models: z
    .array(
      z.object({
        slug: z.string().min(1).optional(),
        display_name: z.string().optional(),
        visibility: z.string().optional(),
        context_window: z.number().int().positive().optional(),
        max_context_window: z.number().int().positive().optional(),
        effective_context_window_percent: z.number().int().min(1).max(100).optional(),
        supported_reasoning_levels: z.array(z.object({ effort: z.string().optional() })).optional(),
      }),
    )
    .default([]),
});

// Codex's authenticated catalog is the authority. This fallback mirrors Codex's
// published catalog defaults for models whose row omits window metadata.
const codexContextWindowFallbacks: Record<string, number> = {
  'gpt-6-luna': 272_000,
};
const codexEffectiveContextPercent = 95;
const gpt6LunaUsableContextWindow = 258_400;

export async function listCodexModels(token: string): Promise<Model[]> {
  const url = new URL(`${codexApiBase}/models`);
  url.searchParams.set('client_version', '0.177.3');
  const payload = codexCatalog.parse(
    await providerJson(url, {
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${token}`,
        originator: codexOriginator,
        ...codexAccountHeaders(token),
      },
    }),
  );

  return payload.models
    .flatMap((model) => {
      if (!model.slug || ['hide', 'hidden'].includes(model.visibility ?? '')) return [];
      // `max_context_window` is an opt-in ceiling, not the default window for this model.
      const slug = model.slug.toLowerCase();
      const contextWindow = model.context_window ?? codexContextWindowFallbacks[slug];
      const usableContextWindow = contextWindow
        ? Math.floor(
            contextWindow *
              ((model.effective_context_window_percent ?? codexEffectiveContextPercent) / 100),
          )
        : undefined;
      const isGpt6Luna = slug === 'gpt-6-luna' || slug.startsWith('gpt-6-luna-');

      return [
        {
          id: model.slug,
          displayName: model.display_name,
          // The Context Ring uses the verified Codex subscription window, not the larger API window.
          ...(usableContextWindow
            ? {
                contextWindow: isGpt6Luna
                  ? Math.min(usableContextWindow, gpt6LunaUsableContextWindow)
                  : usableContextWindow,
              }
            : {}),
          reasoningEfforts: model.supported_reasoning_levels?.flatMap(({ effort }) =>
            effort ? [effort] : [],
          ),
        },
      ];
    })
    .slice(0, 200);
}
