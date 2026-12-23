import {
  type ProviderModel,
  type ProviderModelList,
  type ProviderRecord,
  REPLICATE_IMAGE_MODEL,
  XAI_SPEECH_MODEL,
  XAI_TRANSCRIPTION_MODEL,
} from '@jian/contracts';
import { z } from 'zod';
import { type Clock, nowIso } from '../core/clock.js';
import { GatewayError } from '../core/errors.js';
import { readCappedJson } from '../core/read-capped.js';
import type { GatewayVault } from '../security/gateway-vault.js';
import { bareModelId, modelCapabilities } from './capabilities.js';
import { GROQ_BASE_URL, type ProviderKind, XAI_BASE_URL } from './catalog.js';
import { type ModelCatalog, routedEntry, routedModel } from './catalog-source.js';
import {
  anthropicCredential,
  subscriptionFetch,
  subscriptionHeaders,
} from './claude-subscription.js';
import { listCodexModels } from './codex/models.js';
import type { ProviderAdmin } from './port.js';
import { providerSecret } from './service.js';

/** Each provider's own list of what the authenticated account may call. */
const endpoints: Record<
  Exclude<ProviderKind, 'openai-compatible' | 'ollama' | 'replicate'>,
  string
> = {
  openai: 'https://api.openai.com/v1/models',
  anthropic: 'https://api.anthropic.com/v1/models?limit=1000',
  google: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',
  // Every output kind: by default the router lists only the models that answer in text.
  openrouter: 'https://openrouter.ai/api/v1/models?output_modalities=all',
  groq: `${GROQ_BASE_URL}/models`,
  xai: `${XAI_BASE_URL}/models`,
};

/** A server the owner runs lists its models where the OpenAI API does, under its address. */
const endpointOf = (provider: ProviderRecord) =>
  provider.kind === 'ollama'
    ? `${provider.baseURL ?? ''}/api/tags`
    : provider.kind === 'openai-compatible'
      ? `${provider.baseURL ?? ''}/models`
      : endpoints[
          provider.kind as Exclude<ProviderKind, 'openai-compatible' | 'ollama' | 'replicate'>
        ];

/** What the router publishes per model; everything the capability table exists to supply. */
const routed = z.object({ data: z.array(routedModel) });

/** The account's own listing speaks first; the catalog fills in what it leaves out. */
function parseRouted(body: unknown, catalog: ModelCatalog | undefined): ProviderModel[] {
  return routed
    .parse(body)
    .data.slice(0, 2000)
    .flatMap((model) => {
      const listed = routedEntry(model);
      if (!listed) return [];
      const catalogued = catalog?.lookup('openrouter', model.id);
      return [
        {
          id: model.id,
          ...(model.name ? { displayName: model.name.slice(0, 200) } : {}),
          ...modelCapabilities(
            'openrouter',
            model.id,
            {
              contextWindow: listed.contextWindow,
              maxOutputTokens: listed.maxOutputTokens,
              reasoningEfforts: listed.reasoningEfforts,
              inputModalities: listed.inputModalities.length ? listed.inputModalities : ['text'],
            },
            { ...catalogued, ...listed },
          ),
        },
      ];
    })
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, 1000);
}

const listed = z.object({
  data: z
    .array(z.object({ id: z.string().min(1), display_name: z.string().optional() }))
    .optional(),
  models: z
    .array(
      z.object({
        name: z.string().min(1),
        displayName: z.string().optional(),
        inputTokenLimit: z.number().optional(),
        outputTokenLimit: z.number().optional(),
      }),
    )
    .optional(),
});

const ollamaListed = z.object({
  models: z.array(z.object({ name: z.string().min(1), model: z.string().optional() })),
});

function parse(
  kind: ProviderKind,
  body: unknown,
  catalog: ModelCatalog | undefined,
): ProviderModel[] {
  if (kind === 'openrouter') {
    return parseRouted(body, catalog);
  }

  if (kind === 'ollama') {
    const rows = ollamaListed.parse(body).models.map((model) => ({
      id: model.model ?? model.name,
      displayName: model.name,
    }));
    const unique = new Map<string, ProviderModel>();
    for (const row of rows) {
      if (row.id.length > 160 || unique.has(row.id)) continue;
      unique.set(row.id, {
        id: row.id,
        ...(row.displayName !== row.id ? { displayName: row.displayName.slice(0, 200) } : {}),
        ...modelCapabilities('ollama', row.id, undefined, catalog?.lookup('ollama', row.id)),
      });
    }
    return [...unique.values()].sort((a, b) => a.id.localeCompare(b.id)).slice(0, 500);
  }

  const payload = listed.parse(body);
  const rows =
    kind === 'google'
      ? (payload.models ?? []).map((model) => ({
          id: bareModelId(model.name),
          displayName: model.displayName,
          reported: {
            contextWindow: model.inputTokenLimit,
            maxOutputTokens: model.outputTokenLimit,
          },
        }))
      : (payload.data ?? []).map((model) => ({
          id: model.id,
          displayName: model.display_name,
          reported: undefined,
        }));

  const unique = new Map<string, ProviderModel>();

  for (const row of rows) {
    if (!row.id || row.id.length > 160 || unique.has(row.id)) continue;

    unique.set(row.id, {
      id: row.id,
      ...(row.displayName ? { displayName: row.displayName.slice(0, 200) } : {}),
      ...modelCapabilities(kind, row.id, row.reported, catalog?.lookup(kind, row.id)),
    });
  }

  if (kind === 'xai' && !unique.has(XAI_SPEECH_MODEL)) {
    unique.set(XAI_SPEECH_MODEL, {
      id: XAI_SPEECH_MODEL,
      displayName: 'Grok text to speech',
      ...modelCapabilities(kind, XAI_SPEECH_MODEL, undefined, undefined),
    });
  }

  if (kind === 'xai')
    unique.set(XAI_TRANSCRIPTION_MODEL, {
      id: XAI_TRANSCRIPTION_MODEL,
      displayName: 'Grok speech to text',
      ...modelCapabilities(kind, XAI_TRANSCRIPTION_MODEL, undefined, undefined),
      inputModalities: ['audio'],
      outputModalities: ['text'],
    });
  // Only Google names one model twice; elsewhere a shared name can be two models (a router's
  // free and paid tiers), and both stay.
  const models = [...unique.values()];
  return (kind === 'google' ? withoutAliases(models) : models)
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, 500);
}

/** What makes one of two same-named models the one to offer: catalogued, then not a preview. */
const rank = (model: ProviderModel) =>
  (model.known ? 0 : 2) + (/-preview(?:-|$)/.test(model.id) ? 1 : 0);

/**
 * One model per name. Gemini lists a model under its stable id and again under the preview id
 * it shipped as ("Nano Banana Pro" twice), and an unknown alias beside it; offered side by side
 * they read as two models. The catalogued, stable id stays, then the shorter. A saved choice of
 * a dropped id still runs: selections are never checked against this list.
 */
function withoutAliases(models: ProviderModel[]): ProviderModel[] {
  const kept = new Map<string, ProviderModel>();
  const unnamed: ProviderModel[] = [];

  for (const model of models) {
    const name = model.displayName?.trim().toLowerCase();
    if (!name) {
      unnamed.push(model);
      continue;
    }
    const held = kept.get(name);
    if (
      !held ||
      rank(model) < rank(held) ||
      (rank(model) === rank(held) && model.id.length < held.id.length)
    ) {
      kept.set(name, model);
    }
  }

  return [...kept.values(), ...unnamed];
}

type Entry = { list: ProviderModelList; expiresAt: number };

export interface ProviderModelOptions {
  ttlMs?: number;
  env?: NodeJS.ProcessEnv;
  clock?: Clock;
  catalog?: ModelCatalog;
  /** Absent means a ChatGPT login cannot be listed; its models are then typed by hand. */
  codexLogin?: { accessToken(providerId: string): Promise<string> };
}

/**
 * The most a provider's model list may take, in bytes. The longest real ones (OpenRouter's) are
 * a few megabytes, and an address the owner typed can answer with anything.
 */
const MAX_LISTING_BYTES = 32 * 1024 * 1024;

/**
 * The model list a provider reports, cached briefly so the panel can render it on every
 * paint without a call per render.
 *
 * A provider that is down never costs the owner anything: the last successful answer is
 * served with `stale`, and if there is none the list is empty with a reason. Neither path
 * touches the stored providers or the saved defaults, and neither path substitutes a list
 * written in this repository.
 */
export class ProviderModels {
  private readonly cache = new Map<string, Entry>();
  private readonly inflight = new Map<string, Promise<ProviderModelList>>();
  private readonly ttlMs: number;
  private readonly catalog: ModelCatalog | undefined;
  private readonly codexLogin: ProviderModelOptions['codexLogin'];
  private readonly env: NodeJS.ProcessEnv;
  private readonly clock: Clock;

  constructor(
    private readonly services: { providers: ProviderAdmin; vault: GatewayVault },
    private readonly fetcher: typeof globalThis.fetch = fetch,
    options: ProviderModelOptions = {},
  ) {
    this.ttlMs = options.ttlMs ?? 60_000;
    this.catalog = options.catalog;
    this.codexLogin = options.codexLogin;
    this.env = options.env ?? process.env;
    this.clock = options.clock ?? Date.now;
  }

  async list(providerId: string): Promise<ProviderModelList> {
    // Any account lists its own models, the inactive ones too: the panel shows each one's.
    const provider = [
      ...(await this.services.providers.accounts()),
      ...(await this.services.providers.providers()),
    ].find((item) => item.id === providerId && !item.revokedAt);

    if (!provider) {
      throw new GatewayError(404, 'Provider not found');
    }

    if (provider.kind === 'replicate')
      return {
        providerId,
        stale: false,
        fetchedAt: nowIso(this.clock),
        models: [
          {
            id: REPLICATE_IMAGE_MODEL,
            displayName: 'FLUX.1 Schnell',
            ...modelCapabilities('replicate', REPLICATE_IMAGE_MODEL),
          },
        ],
      };
    const key = providerId;
    const cached = this.cache.get(key);

    if (cached && cached.expiresAt > this.clock()) {
      return cached.list;
    }

    const pending = this.inflight.get(key);

    if (pending) {
      return pending;
    }

    const request = this.refresh(provider, key, cached).finally(() => this.inflight.delete(key));

    this.inflight.set(key, request);

    return request;
  }

  private async refresh(
    provider: ProviderRecord,
    key: string,
    cached: Entry | undefined,
  ): Promise<ProviderModelList> {
    try {
      const models = await this.fetchModels(provider);
      const list: ProviderModelList = {
        providerId: provider.id,
        models,
        fetchedAt: nowIso(this.clock),
        stale: false,
      };

      if (this.cache.size >= 200) {
        this.cache.clear();
      }

      this.cache.set(key, { list, expiresAt: this.clock() + this.ttlMs });

      return list;
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Provider request failed';

      // The stale copy keeps its original fetchedAt, so the panel can say how old it is.
      return {
        ...(cached?.list ?? {
          providerId: provider.id,
          models: [],
          fetchedAt: nowIso(this.clock),
        }),
        stale: true,
        reason: reason.slice(0, 300),
      };
    }
  }

  private async fetchModels(provider: ProviderRecord) {
    if (provider.authMode === 'codex') {
      return this.fetchCodexModels(provider);
    }

    const kind = provider.kind as ProviderKind;
    const key = await this.apiKey(provider);
    const bearer =
      provider.kind === 'openai' ||
      provider.kind === 'openrouter' ||
      provider.kind === 'groq' ||
      provider.kind === 'xai' ||
      ((provider.kind === 'openai-compatible' || provider.kind === 'ollama') && Boolean(key)) ||
      (provider.kind === 'anthropic' &&
        anthropicCredential(provider.credential, provider.apiKeyEnv, key) === 'subscription');

    // A subscription token is only accepted from something presenting itself as Claude Code,
    // here as much as on a run: listed through the plain client it answers 401.
    const subscription = provider.kind === 'anthropic' && bearer;
    const fetcher = subscription ? await subscriptionFetch(this.fetcher) : this.fetcher;

    const response = await fetcher(endpointOf(provider), {
      headers: {
        accept: 'application/json',
        ...(provider.kind === 'google' ? { 'x-goog-api-key': key } : {}),
        ...(provider.kind === 'anthropic'
          ? { 'anthropic-version': '2023-06-01', ...(bearer ? {} : { 'x-api-key': key }) }
          : {}),
        ...(subscription ? subscriptionHeaders() : {}),
        ...(bearer && provider.kind !== 'google' ? { authorization: `Bearer ${key}` } : {}),
      },
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) {
      // The body can echo the key back; only the status is safe to surface.
      throw new Error(`The provider answered ${response.status} when listing models.`);
    }

    await this.catalog?.prime();

    return parse(kind, await readCappedJson(response, MAX_LISTING_BYTES), this.catalog);
  }

  /**
   * A ChatGPT login has its own catalog, on the Codex backend rather than on the API. The
   * token is taken from the login service so an expired one is refreshed rather than refused,
   * and the capabilities still come from the public catalog like any other model's.
   */
  private async fetchCodexModels(provider: ProviderRecord): Promise<ProviderModel[]> {
    if (!this.codexLogin) {
      throw new Error('The ChatGPT login is not available on this gateway.');
    }

    const token = await this.codexLogin.accessToken(provider.id);
    const listed = await listCodexModels(token, this.fetcher);

    await this.catalog?.prime();

    return listed.map((model) => ({
      id: model.id,
      ...(model.displayName ? { displayName: model.displayName.slice(0, 200) } : {}),
      ...modelCapabilities(
        'openai',
        model.id,
        model.reasoningEfforts ? { reasoningEfforts: model.reasoningEfforts } : undefined,
        this.catalog?.lookup('openai', model.id),
      ),
    }));
  }

  private async apiKey(provider: ProviderRecord) {
    if (provider.apiKeyEnv) {
      const value = this.env[provider.apiKeyEnv]?.trim();

      if (!value) {
        throw new Error('The environment variable for this provider is not set.');
      }

      return value;
    }

    const secret = await this.services.vault.read(providerSecret(provider.id));

    // A server the owner runs may take no key at all.
    if (!secret && provider.kind !== 'openai-compatible' && provider.kind !== 'ollama') {
      throw new Error('Provider key is not configured');
    }

    return secret ?? '';
  }
}
