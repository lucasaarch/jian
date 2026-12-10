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
import { ensureSuccess, gatewayRequest, readJson } from './client';

export const providersApi = {
  list: (gatewayId: string, signal?: AbortSignal, mode?: 'disk') =>
    readJson(listProviders({ ...gatewayRequest(gatewayId, signal, mode) })),
  connect: (gatewayId: string, body: ConnectProviderData['body']) =>
    readJson(connectProvider({ ...gatewayRequest(gatewayId), body })),
  reconnect: (gatewayId: string, id: string, body: ReconnectProviderData['body']) =>
    readJson(reconnectProvider({ ...gatewayRequest(gatewayId), path: { id }, body })),
  update: (gatewayId: string, id: string, body: UpdateProviderData['body']) =>
    readJson(updateProvider({ ...gatewayRequest(gatewayId), path: { id }, body })),
  activate: (gatewayId: string, id: string) =>
    readJson(activateProvider({ ...gatewayRequest(gatewayId), path: { id } })),
  async revoke(gatewayId: string, id: string) {
    ensureSuccess(await revokeProvider({ ...gatewayRequest(gatewayId), path: { id } }));
  },
  startCodexLogin: (gatewayId: string, body: StartCodexLoginData['body'] = {}) =>
    readJson(startCodexLogin({ ...gatewayRequest(gatewayId), body })),
  readCodexLogin: (gatewayId: string, id: string, signal?: AbortSignal) =>
    readJson(getCodexLogin({ ...gatewayRequest(gatewayId, signal), path: { id } })),
};
