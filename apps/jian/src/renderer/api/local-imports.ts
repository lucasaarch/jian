import { applyLocalImport, type PreviewLocalImportData, previewLocalImport } from '@jian/protocol';
import { LOCAL_GATEWAY_ID } from '../../shared/desktop';
import { gatewayRequest, readJson } from './client';

export type LocalImportSource = PreviewLocalImportData['path']['source'];

export const localImportsApi = {
  preview: (source: LocalImportSource, signal: AbortSignal) =>
    readJson(previewLocalImport({ ...gatewayRequest(LOCAL_GATEWAY_ID, signal), path: { source } })),
  apply: (source: LocalImportSource, ids: string[]) =>
    readJson(
      applyLocalImport({ ...gatewayRequest(LOCAL_GATEWAY_ID), path: { source }, body: { ids } }),
    ),
};
