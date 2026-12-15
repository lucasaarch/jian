import { queryOptions } from '@tanstack/react-query';
import { type CloudPlugin, cloudPluginsApi } from '../api/jian-cloud';

export const cloudStatusQuery = (gatewayId: string) =>
  queryOptions({
    queryKey: ['jian-cloud', gatewayId, 'status'],
    queryFn: ({ signal }) => cloudPluginsApi.status(gatewayId, signal),
    retry: false,
  });

export const cloudAccountsQuery = (gatewayId: string, plugin: CloudPlugin) =>
  queryOptions({
    queryKey: ['jian-cloud', gatewayId, plugin, 'accounts'],
    queryFn: ({ signal }) => cloudPluginsApi.accounts(gatewayId, plugin, signal),
    retry: false,
  });
