import { mutationOptions, queryOptions } from '@tanstack/react-query';
import { LOCAL_GATEWAY_ID } from '../../shared/desktop';
import { type LocalImportSource, localImportsApi } from '../api/local-imports';
import { gatewayKey } from './gateway';

export function localImportPreviewQuery(source: LocalImportSource) {
  return queryOptions({
    queryKey: [...gatewayKey(LOCAL_GATEWAY_ID), 'local-imports', source],
    queryFn: ({ signal }) => localImportsApi.preview(source, signal),
    refetchOnReconnect: false,
  });
}

export function applyLocalImportMutation() {
  return mutationOptions({
    mutationFn: ({ source, ids }: { source: LocalImportSource; ids: string[] }) =>
      localImportsApi.apply(source, ids),
  });
}
