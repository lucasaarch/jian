import {
  activateProvider,
  type ConnectProviderData,
  connectProvider,
  getCodexLogin,
  listProviders,
  type ReconnectProviderData,
  reconnectProvider,
  revokeProvider,
  type StartCodexLoginData,
  startCodexLogin,
  type UpdateProviderData,
  updateProvider,
} from '@jian/protocol';
import { ensureSuccess, gatewayClient, readJson } from './client';

export const providersApi = {
  list: (signal?: AbortSignal) => readJson(listProviders({ client: gatewayClient, signal })),
  connect: (body: ConnectProviderData['body']) =>
    readJson(connectProvider({ client: gatewayClient, body })),
  reconnect: (id: string, body: ReconnectProviderData['body']) =>
    readJson(reconnectProvider({ client: gatewayClient, path: { id }, body })),
  update: (id: string, body: UpdateProviderData['body']) =>
    readJson(updateProvider({ client: gatewayClient, path: { id }, body })),
  activate: (id: string) => readJson(activateProvider({ client: gatewayClient, path: { id } })),
  async revoke(id: string) {
    ensureSuccess(await revokeProvider({ client: gatewayClient, path: { id } }));
  },
  startCodexLogin: (body: StartCodexLoginData['body'] = {}) =>
    readJson(startCodexLogin({ client: gatewayClient, body })),
  readCodexLogin: (id: string, signal?: AbortSignal) =>
    readJson(getCodexLogin({ client: gatewayClient, path: { id }, signal })),
};
