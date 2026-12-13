import {
  type MarketplaceCatalogResponses,
  type MarketplaceInstallResponses,
  type MarketplacePreviewResponses,
  marketplaceCatalog,
  marketplaceInstall,
  marketplacePreview,
} from '@jian/protocol';
import { gatewayRequest, readJson } from './client';

export type MarketplaceCatalog = MarketplaceCatalogResponses[200];
export type MarketplacePreview = MarketplacePreviewResponses[200];
export type MarketplaceInstall = MarketplaceInstallResponses[200];

export const marketplaceApi = {
  catalog: (gatewayId: string, repository: string) =>
    readJson(marketplaceCatalog({ ...gatewayRequest(gatewayId), body: { repository } })),
  preview: (gatewayId: string, repository: string, commit: string, plugin: string) =>
    readJson(
      marketplacePreview({ ...gatewayRequest(gatewayId), body: { repository, commit, plugin } }),
    ),
  install: (
    gatewayId: string,
    repository: string,
    commit: string,
    plugin: string,
    paths: string[],
  ) =>
    readJson(
      marketplaceInstall({
        ...gatewayRequest(gatewayId),
        body: { repository, commit, plugin, paths },
      }),
    ),
};
