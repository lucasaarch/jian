import type { ProviderModel, ProviderModelList } from '@jian/contracts';
import { type Clock, nowIso } from '../core/clock.js';
import { GatewayError } from '../core/errors.js';
import { CODEX_CONTEXT_LIMIT, modelCapabilities } from './capabilities.js';
import { homologatedModelIds, ModelCatalog } from './catalog-source.js';
import type { ProviderAdmin } from './port.js';

/** Models are read from the small reviewed catalog; provider APIs are never queried here. */
export class ProviderModels {
  private readonly catalog: ModelCatalog;

  constructor(
    private readonly providers: Pick<ProviderAdmin, 'accounts' | 'providers'>,
    catalog: ModelCatalog = new ModelCatalog(),
    private readonly clock: Clock = Date.now,
  ) {
    this.catalog = catalog;
  }

  /** The same IDs for every account; Codex capabilities are capped to its smaller context window. */
  async list(providerId: string): Promise<ProviderModelList> {
    const provider = [
      ...(await this.providers.accounts()),
      ...(await this.providers.providers()),
    ].find((item) => item.id === providerId && !item.revokedAt);
    if (!provider) throw new GatewayError(404, 'Provider not found');

    const models = homologatedModelIds(provider.kind).flatMap((id) => {
      const entry = this.catalog.lookup(provider.kind, id);
      const model: ProviderModel = {
        id,
        ...(entry?.displayName ? { displayName: entry.displayName } : {}),
        ...modelCapabilities(
          provider.kind,
          id,
          undefined,
          entry,
          provider.authMode === 'codex' ? CODEX_CONTEXT_LIMIT : undefined,
        ),
      };
      return [model];
    });

    return { providerId, models, fetchedAt: nowIso(this.clock), stale: false };
  }

  /** Kept as the route's semantic name: every returned ID is in the curated catalog. */
  available(providerId: string): Promise<ProviderModelList> {
    return this.list(providerId);
  }
}
