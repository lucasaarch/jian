/**
 * Serves model catalogs to the Desktop's composer and settings. Chat models come
 * from the selected account's provider. Public metadata enriches known catalogs;
 * image models come from maintained presets or OpenRouter's account catalog.
 *
 * Check tenant ownership and account activation before reading the process cache.
 * Cache entries use the persisted credential version so a reconnect on one replica
 * invalidates the previously cached models on the others.
 */
import type { JianGatewayConfig } from '#gateway/config.js';
import type { JianDatabase } from '#gateway/database/default.js';
import {
  openProviderCredential,
  type ProviderCredentials,
  ProviderSelectionError,
  refreshCodexAccount,
  selectActiveProvider,
} from '../providers/accounts.js';
import { refreshCodexCredential } from '../providers/codex-auth.js';
import { createModelCapabilities, type ModelCapabilities } from './capabilities.js';
import type { ChatProvider, ImageModel, ImageProvider, Model } from './contracts.js';
import { listApiModels, listCodexModels, listImageModels } from './provider-catalog.js';

type ConnectedAccount = Awaited<ReturnType<typeof selectActiveProvider>>;
const modelCacheTtlMs = 5 * 60_000;
const modelCacheLimit = 64;

export interface ModelCatalog {
  listChat(tenantId: string, provider: ChatProvider, accountId?: string): Promise<Model[]>;
  listImages(tenantId: string, provider: ImageProvider, accountId: string): Promise<ImageModel[]>;
  estimateCost: ModelCapabilities['estimateCost'];
}

export function createModels(
  db: JianDatabase,
  credentials: ProviderCredentials,
  tenancyMode: JianGatewayConfig['TENANCY_MODE'],
): ModelCatalog {
  const catalogs = new Map<string, { expiresAt: number; models: Model[] }>();
  const capabilities = createModelCapabilities();

  async function fetchChatCatalog(provider: ChatProvider, account: ConnectedAccount) {
    if (provider === 'openai' && account.mode === 'subscription') {
      const { token, version } = await refreshCodexAccount(
        db,
        credentials,
        account,
        refreshCodexCredential,
      );
      const models = await listCodexModels(token);
      return { models, version };
    }

    const credential = await openProviderCredential(credentials, account);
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
    const account = await selectActiveProvider(db, tenantId, provider, accountId);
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
    const account = await selectActiveProvider(db, tenantId, provider, accountId);
    if (account.mode !== 'api') {
      throw new ProviderSelectionError('Image generation requires an API account.');
    }
    const credential =
      provider === 'openrouter' ? await openProviderCredential(credentials, account) : undefined;
    return listImageModels(provider, credential);
  }

  return { listChat, listImages, estimateCost: capabilities.estimateCost };
}
