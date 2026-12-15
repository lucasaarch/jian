import {
  completeJianCloudPluginFlow,
  disconnectJianCloudPlugin,
  getJianCloudAccount,
  getJianCloudPluginFlow,
  type ListJianCloudPluginConnectionsResponses,
  listJianCloudPluginConnections,
  startJianCloudAccountLink,
  startJianCloudPluginFlow,
  unlinkJianCloudAccount,
} from '@jian/protocol';
import { ensureSuccess, gatewayRequest, readJson } from './client';

export type CloudPlugin = 'github' | 'notion';
export type CloudAccount = ListJianCloudPluginConnectionsResponses[200][number];

export const cloudPluginsApi = {
  status: (gatewayId: string, signal?: AbortSignal) =>
    readJson(getJianCloudAccount(gatewayRequest(gatewayId, signal))),
  startAccount: (gatewayId: string) =>
    readJson(startJianCloudAccountLink(gatewayRequest(gatewayId))),
  unlinkAccount: async (gatewayId: string) => {
    ensureSuccess(await unlinkJianCloudAccount(gatewayRequest(gatewayId)));
  },
  start: (gatewayId: string, plugin: CloudPlugin) =>
    readJson(startJianCloudPluginFlow({ ...gatewayRequest(gatewayId), path: { plugin } })),
  flow: (gatewayId: string, plugin: CloudPlugin, id: string, signal?: AbortSignal) =>
    readJson(
      getJianCloudPluginFlow({ ...gatewayRequest(gatewayId, signal), path: { plugin, id } }),
    ),
  complete: (gatewayId: string, plugin: CloudPlugin, id: string, installationId?: string) =>
    readJson(
      completeJianCloudPluginFlow({
        ...gatewayRequest(gatewayId),
        path: { plugin, id },
        body: installationId ? { installationId } : {},
      }),
    ),
  accounts: (gatewayId: string, plugin: CloudPlugin, signal?: AbortSignal) =>
    readJson(
      listJianCloudPluginConnections({ ...gatewayRequest(gatewayId, signal), path: { plugin } }),
    ),
  disconnect: async (gatewayId: string, plugin: CloudPlugin, id: string) => {
    ensureSuccess(
      await disconnectJianCloudPlugin({ ...gatewayRequest(gatewayId), path: { plugin, id } }),
    );
  },
};
