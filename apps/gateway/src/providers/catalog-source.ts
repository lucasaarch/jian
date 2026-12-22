import type { ModelCapabilities } from '@jian/contracts';
import { z } from 'zod';
import type { Clock } from '../core/clock.js';
import { readCappedJson } from '../core/read-capped.js';
import type { ProviderKind } from './catalog.js';

/**
 * A public catalog of what each model can do, maintained outside this repository. It is the
 * answer to a question no provider listing answers completely: Anthropic and Gemini report
 * token limits but not modalities or reasoning levels, and OpenAI reports neither.
 *
 * Keeping the same facts in a table here would mean shipping a release every time a model is
 * announced, and being wrong in between.
 */
const CATALOG_URL = 'https://models.dev/api.json';

/** The most either listing may take, in bytes: several times the size of the real ones. */
const MAX_CATALOG_BYTES = 32 * 1024 * 1024;

/**
 * OpenRouter's own public listing, every output kind: the only source that says which of its
 * models draw, speak, transcribe or take tools. Read with the catalog, so a run knows it too.
 */
export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models?output_modalities=all';

/** Long enough that the panel never waits on it, short enough to pick up a new model same-day. */
const TTL_MS = 4 * 60 * 60 * 1000;

const effort = z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const modality = z.enum(['text', 'image', 'audio', 'video', 'pdf']);

/**
 * Read leniently, field by field. The catalog describes hundreds of providers and one of them
 * having a null where a string belongs must not cost every other model its capabilities — the
 * whole point of this source is that nobody here reviews it before it is used.
 */
const entry = z.looseObject({
  name: z.string().optional().catch(undefined),
  limit: z
    .looseObject({
      context: z.number().optional().catch(undefined),
      output: z.number().optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
  modalities: z
    .looseObject({
      input: z.array(z.string()).optional().catch(undefined),
      output: z.array(z.string()).optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
  release_date: z.string().optional().catch(undefined),
  cost: z
    .looseObject({
      input: z.number().optional().catch(undefined),
      output: z.number().optional().catch(undefined),
      cache_read: z.number().optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
  reasoning_options: z
    .array(
      z.looseObject({
        type: z.string().optional().catch(undefined),
        values: z.array(z.string()).optional().catch(undefined),
      }),
    )
    .optional()
    .catch(undefined),
});

const catalog = z.record(
  z.string(),
  z.looseObject({ models: z.record(z.string(), z.unknown()).optional().catch(undefined) }),
);

export type CatalogEntry = {
  displayName?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  reasoningEfforts: ModelCapabilities['reasoningEfforts'];
  inputModalities: ModelCapabilities['inputModalities'];
  /** What the model returns. Empty means the catalog did not say, not that it returns nothing. */
  outputModalities: ModelCapabilities['inputModalities'];
  /** ISO date, when the catalog carries one. It is how a newer model wins over an older one. */
  releaseDate?: string;
  /** List prices in US dollars per million tokens, when the catalog carries them. */
  price?: { input: number; output: number; cacheRead?: number };
  /** False when the source says the model takes no tools. */
  tools?: boolean;
  voices?: string[];
};

/** One model of OpenRouter's listing, read leniently like the catalog. */
export const routedModel = z.looseObject({
  id: z.string().min(1).max(160),
  name: z.string().optional().catch(undefined),
  context_length: z.number().nullish().catch(undefined),
  top_provider: z
    .looseObject({ max_completion_tokens: z.number().nullish().catch(undefined) })
    .optional()
    .catch(undefined),
  architecture: z
    .looseObject({
      input_modalities: z.array(z.string()).optional().catch(undefined),
      output_modalities: z.array(z.string()).optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
  supported_parameters: z.array(z.string()).optional().catch(undefined),
  supported_voices: z.array(z.string().min(1).max(80)).nullish().catch(undefined),
  endpoints: z.array(z.string()).optional().catch(undefined),
});

export type RoutedModel = z.infer<typeof routedModel>;

/** The endpoints Jian calls; a model served only elsewhere (embeddings, video) is not offered. */
const routedOutputs: Record<string, ModelCapabilities['inputModalities'][number]> = {
  '/api/v1/chat/completions': 'text',
  '/api/v1/audio/transcriptions': 'text',
  '/api/v1/images': 'image',
  '/api/v1/audio/speech': 'audio',
};

/**
 * What one OpenRouter model can do. Its output is read from the endpoints that serve it, not its
 * modalities: `openrouter/auto` lists image output but cannot be called on the Image API, and a
 * chat model that also speaks is still reached through chat. Undefined when Jian can call none.
 */
export function routedEntry(model: RoutedModel): CatalogEntry | undefined {
  const outputs = model.endpoints
    ? [...new Set(model.endpoints.flatMap((path) => routedOutputs[path] ?? []))]
    : modalities(model.architecture?.output_modalities);
  if (model.endpoints && !outputs.length) return undefined;
  const chat = model.endpoints?.includes('/api/v1/chat/completions') ?? true;
  const parameters = model.supported_parameters;

  return {
    ...(model.name ? { displayName: model.name.slice(0, 200) } : {}),
    ...(model.context_length ? { contextWindow: model.context_length } : {}),
    ...(model.top_provider?.max_completion_tokens
      ? { maxOutputTokens: model.top_provider.max_completion_tokens }
      : {}),
    // The router says whether a model takes an effort, not which levels: the contract's own.
    reasoningEfforts: parameters?.includes('reasoning_effort') ? ['low', 'medium', 'high'] : [],
    // The router names a document `file`; the contract calls it `pdf`.
    inputModalities: [
      ...new Set(
        modalities(
          model.architecture?.input_modalities?.map((value) => (value === 'file' ? 'pdf' : value)),
        ),
      ),
    ],
    outputModalities: outputs,
    ...(chat && parameters && !parameters.includes('tools') ? { tools: false } : {}),
    ...(model.supported_voices?.length ? { voices: model.supported_voices.slice(0, 200) } : {}),
  };
}

const modalities = (values: string[] | undefined): ModelCapabilities['inputModalities'] =>
  (values ?? []).flatMap((value) => {
    const parsed = modality.safeParse(value);

    return parsed.success ? [parsed.data] : [];
  });

function toEntry(model: z.infer<typeof entry>): CatalogEntry {
  const levels = model.reasoning_options?.find((option) => option.type === 'effort')?.values ?? [];

  return {
    ...(model.name ? { displayName: model.name.slice(0, 200) } : {}),
    ...(model.limit?.context ? { contextWindow: model.limit.context } : {}),
    ...(model.limit?.output ? { maxOutputTokens: model.limit.output } : {}),
    // Levels the catalog names but the contract does not carry are dropped rather than
    // renamed: offering an effort the provider will reject helps no one.
    reasoningEfforts: levels.flatMap((value) => {
      const parsed = effort.safeParse(value);

      return parsed.success ? [parsed.data] : [];
    }),
    inputModalities: modalities(model.modalities?.input),
    outputModalities: modalities(model.modalities?.output),
    ...(model.release_date ? { releaseDate: model.release_date } : {}),
    ...(model.cost?.input !== undefined && model.cost.output !== undefined
      ? {
          price: {
            input: model.cost.input,
            output: model.cost.output,
            ...(model.cost.cache_read !== undefined ? { cacheRead: model.cost.cache_read } : {}),
          },
        }
      : {}),
  };
}

type Listing = Map<string, CatalogEntry>;
type Source<T> = { value?: T; nextAttempt: number; retryMs: number };

const FIRST_RETRY_MS = 60_000;
const MAX_RETRY_MS = 15 * 60_000;

/**
 * Reads the catalog once every few hours and keeps the last good copy forever. A catalog that
 * cannot be reached never blocks a run and never empties a model list: the caller falls through
 * to whatever the provider itself reported.
 */
export class ModelCatalog {
  private readonly providers: Source<Map<string, Listing>> = {
    nextAttempt: 0,
    retryMs: FIRST_RETRY_MS,
  };
  private readonly router: Source<Listing> = { nextAttempt: 0, retryMs: FIRST_RETRY_MS };
  private inflight: Promise<void> | undefined;

  constructor(
    private readonly fetcher: typeof globalThis.fetch = fetch,
    private readonly clock: Clock = Date.now,
    private readonly url = CATALOG_URL,
    private readonly report: (reason: string) => void = (reason) =>
      console.error(`jian: could not read the model catalog (${reason})`),
    /** Undefined skips OpenRouter's listing. */
    private readonly routerUrl: string | undefined = OPENROUTER_MODELS_URL,
  ) {}

  /** Never throws: a missing catalog is a gap to fall through, not a failure to report. */
  async prime(): Promise<void> {
    this.inflight ??= Promise.all([
      this.refresh(this.providers, 'model catalog', () => this.load()),
      this.refresh(this.router, 'OpenRouter listing', () => this.loadRouted()),
    ])
      .then(() => undefined)
      .finally(() => {
        this.inflight = undefined;
      });
    await this.inflight;
  }

  // A failed source keeps its last good copy and backs off independently.
  // A healthy listing should neither be discarded nor fetched again on every turn.
  private async refresh<T>(source: Source<T>, name: string, load: () => Promise<T>) {
    if (this.clock() < source.nextAttempt) return;
    try {
      source.value = await load();
      source.nextAttempt = this.clock() + TTL_MS;
      source.retryMs = FIRST_RETRY_MS;
    } catch (error) {
      source.nextAttempt = this.clock() + source.retryMs;
      const reason = error instanceof Error ? error.message : 'unknown error';
      this.report(`${name}: ${reason}. Retrying on demand in ${source.retryMs / 1000}s`);
      source.retryMs = Math.min(MAX_RETRY_MS, source.retryMs * 2);
    }
  }

  lookup(kind: ProviderKind, modelId: string): CatalogEntry | undefined {
    const catalogued = this.catalogued(kind, modelId);
    const routed =
      kind === 'openrouter' ? this.router.value?.get(modelId.toLowerCase()) : undefined;

    if (!routed) return catalogued;

    // The router's own word on what it serves wins; the catalog still adds prices and dates.
    return {
      ...catalogued,
      ...routed,
      inputModalities: routed.inputModalities.length
        ? routed.inputModalities
        : (catalogued?.inputModalities ?? []),
    };
  }

  private catalogued(kind: ProviderKind, modelId: string): CatalogEntry | undefined {
    const models = this.providers.value?.get(kind);

    if (!models) {
      return undefined;
    }

    const id = modelId.toLowerCase();

    // An id may arrive vendor-prefixed (`anthropic/claude-sonnet-5`) or dated
    // (`claude-sonnet-4-5-20250929`); the catalog keys the bare, undated family id.
    const bare = id.includes('/') ? (id.split('/').pop() ?? id) : id;

    return (
      models.get(bare) ??
      [...models.entries()]
        .filter(([key]) => bare.startsWith(`${key}-`))
        .sort(([a], [b]) => b.length - a.length)[0]?.[1]
    );
  }

  private async read(url: string) {
    const response = await this.fetcher(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`HTTP ${response.status}`);
    }
    return readCappedJson(response, MAX_CATALOG_BYTES);
  }

  private async loadRouted(): Promise<Listing> {
    const routed: Listing = new Map();
    if (!this.routerUrl) return routed;
    const body = z
      .looseObject({ data: z.array(z.unknown()) })
      .safeParse(await this.read(this.routerUrl));
    if (!body.success) throw new Error('Invalid model listing');
    for (const item of body.data.data) {
      const model = routedModel.safeParse(item);
      const described = model.success ? routedEntry(model.data) : undefined;
      if (model.success && described) routed.set(model.data.id.toLowerCase(), described);
    }
    return routed;
  }

  private async load(): Promise<Map<string, Listing>> {
    const parsed = catalog.parse(await this.read(this.url));
    const byProvider = new Map<string, Listing>();

    for (const [provider, body] of Object.entries(parsed)) {
      const models = new Map<string, CatalogEntry>();

      for (const [id, model] of Object.entries(body.models ?? {})) {
        const parsedModel = entry.safeParse(model);

        if (parsedModel.success) {
          models.set(id.toLowerCase(), toEntry(parsedModel.data));
        }
      }

      byProvider.set(provider, models);
    }

    return byProvider;
  }
}
