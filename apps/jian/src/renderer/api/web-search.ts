import {
  type ConnectWebSearchData,
  connectWebSearch,
  disconnectWebSearch,
  getWebSearch,
} from '@jian/protocol';
import { gatewayRequest, readJson } from './client';

export type WebSearchConnection = ConnectWebSearchData['body'];
export type WebSearchProvider = WebSearchConnection['provider'];

export const webSearchApi = {
  status: (gatewayId: string, signal?: AbortSignal) =>
    readJson(getWebSearch(gatewayRequest(gatewayId, signal))),
  connect: (gatewayId: string, body: WebSearchConnection) =>
    readJson(connectWebSearch({ ...gatewayRequest(gatewayId), body })),
  disconnect: (gatewayId: string, provider: WebSearchProvider) =>
    readJson(disconnectWebSearch({ ...gatewayRequest(gatewayId), path: { provider } })),
};
