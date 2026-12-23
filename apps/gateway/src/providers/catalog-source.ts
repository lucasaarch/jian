import type { ModelCapabilities } from '@jian/contracts';
import { z } from 'zod';
import type { Clock } from '../core/clock.js';
import { readCappedJson } from '../core/read-capped.js';
import curatedModels from './catalog/models.json' with { type: 'json' };
import type { ProviderKind } from './catalog.js';

/** The most either listing may take, in bytes: several times the size of the real ones. */
const MAX_CATALOG_BYTES = 32 * 1024 * 1024;

/** Only explicit test sources refresh; production reads its curated file offline. */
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
const curatedCatalog = z.record(z.string(), z.record(z.string(), z.unknown()));
const curatedModelRecords = curatedCatalog.parse(curatedModels);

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

function snapshotProviders(): Map<string, Listing> {
  const byProvider = new Map<string, Listing>();
  for (const [provider, listedModels] of Object.entries(curatedModelRecords)) {
    const models = new Map<string, CatalogEntry>();
    for (const [id, model] of Object.entries(listedModels)) {
      const parsedModel = entry.safeParse(model);
      if (parsedModel.success) models.set(id.toLowerCase(), toEntry(parsedModel.data));
    }
    byProvider.set(provider, models);
  }
  return byProvider;
}

/** The curated catalog is also the gateway's exact allowlist of selectable IDs. */
export function isHomologatedModel(provider: string, modelId: string): boolean {
  const models = curatedModelRecords[provider];
  return Boolean(models && Object.hasOwn(models, modelId.toLowerCase()));
}

/** Catalog order is intentional: newest conversation models come first in provider selectors. */
export function homologatedModelIds(provider: string): readonly string[] {
  return Object.keys(curatedModelRecords[provider] ?? {});
}

/** Reads the compact local allowlist and metadata; production never fetches model lists. */
export class ModelCatalog {
  private readonly providers: Source<Map<string, Listing>> = {
    value: snapshotProviders(),
    nextAttempt: 0,
    retryMs: FIRST_RETRY_MS,
  };
  private inflight: Promise<void> | undefined;

  constructor(
    private readonly fetcher: typeof globalThis.fetch = fetch,
    private readonly clock: Clock = Date.now,
    private readonly url?: string,
    private readonly report: (reason: string) => void = (reason) =>
      console.warn(`jian: could not refresh ${reason}`),
  ) {}

  /** Never throws: a missing catalog is a gap to fall through, not a failure to report. */
  async prime(): Promise<void> {
    this.inflight ??= Promise.all([
      ...(this.url
        ? [this.refresh(this.providers, 'model catalog', () => this.load(this.url as string))]
        : []),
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
    return this.catalogued(kind, modelId);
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
      models.get(id) ??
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

  private async load(url: string): Promise<Map<string, Listing>> {
    const parsed = catalog.parse(await this.read(url));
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
