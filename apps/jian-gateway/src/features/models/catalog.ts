/**
 * Serves model catalogs to the Desktop's composer and settings. Chat models come
 * from the selected account's provider. Public metadata enriches known catalogs;
 * image models come from maintained presets or OpenRouter's account catalog.
 *
 * Check tenant ownership and account activation before reading the process cache.
 * Cache entries use the persisted credential version so a reconnect on one replica
 * invalidates the previously cached models on the others.
 */
import { z } from 'zod';
import type { JianGatewayConfig } from '#gateway/config.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '#gateway/routes.js';
import {
  chatModelProviders,
  type createProviders,
  ProviderSelectionError,
} from '../providers/accounts.js';
import { refreshCodexCredential } from '../providers/codex-auth.js';
import { createModelCapabilities } from './capabilities.js';
import {
  type ChatProvider,
  type ImageProvider,
  imageModel,
  imageProviders,
  type Model,
  modelResponse,
} from './contracts.js';
import { listApiModels, listCodexModels, listImageModels } from './provider-catalog.js';

type ConnectedAccount = Awaited<ReturnType<ReturnType<typeof createProviders>['select']>>;
const modelCacheTtlMs = 5 * 60_000;
const modelCacheLimit = 64;

export function createModels(
  accounts: ReturnType<typeof createProviders>,
  tenancyMode: JianGatewayConfig['TENANCY_MODE'],
) {
  const catalogs = new Map<string, { expiresAt: number; models: Model[] }>();
  const capabilities = createModelCapabilities();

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
    const models =
      provider === 'openai-compatible'
        ? upstream.models
        : await capabilities.enrich(provider, upstream.models);

    // ChatGPT sign-in can rotate credentials during the fetch. Cache under the version used.
    rememberCatalog(`${account.id}:${upstream.version}`, models);
    return models;
  }

  async function listImages(tenantId: string, provider: ImageProvider, accountId: string) {
    const account = await accounts.select(tenantId, provider, accountId);
    if (account.mode !== 'api') {
      throw new ProviderSelectionError('Image generation requires an API account.');
    }
    const credential =
      provider === 'openrouter' ? await accounts.openCredential(account) : undefined;
    return listImageModels(provider, credential);
  }

  return { listChat, listImages, estimateCost: capabilities.estimateCost };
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
