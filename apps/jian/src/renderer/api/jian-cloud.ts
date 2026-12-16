import {
  completeJianCloudPluginFlow,
  disconnectJianCloudPlugin,
  getJianCloudPluginFlow,
  type ListJianCloudPluginConnectionsResponses,
  listJianCloudPluginConnections,
  startJianCloudPluginFlow,
} from '@jian/protocol';
import { APP_URL, type CloudAccountState } from '../../shared/desktop';
import { ensureSuccess, gatewayRequest, readJson } from './client';

export type CloudPlugin = 'github' | 'notion';
export type CloudAccount = ListJianCloudPluginConnectionsResponses[200][number];

const cloudBase = `${APP_URL}/cloud`;
const cloudAccount = `${cloudBase}/v1/cloud/account`;
const cloudRequest = (gatewayId: string, signal?: AbortSignal) => ({
  ...gatewayRequest(gatewayId, signal),
  baseUrl: cloudBase,
});

export const cloudPluginsApi = {
  async status(signal?: AbortSignal): Promise<CloudAccountState> {
    return ensureSuccess({ response: await fetch(cloudAccount, { signal }) }).json();
  },
  async startAccount() {
    ensureSuccess({ response: await fetch(cloudAccount, { method: 'POST' }) });
  },
  async unlinkAccount() {
    ensureSuccess({ response: await fetch(cloudAccount, { method: 'DELETE' }) });
  },
  start: (gatewayId: string, plugin: CloudPlugin) =>
    readJson(startJianCloudPluginFlow({ ...cloudRequest(gatewayId), path: { plugin } })),
  flow: (gatewayId: string, plugin: CloudPlugin, id: string, signal?: AbortSignal) =>
    readJson(getJianCloudPluginFlow({ ...cloudRequest(gatewayId, signal), path: { plugin, id } })),
  complete: (gatewayId: string, plugin: CloudPlugin, id: string, installationId?: string) =>
    readJson(
      completeJianCloudPluginFlow({
        ...cloudRequest(gatewayId),
        path: { plugin, id },
        body: installationId ? { installationId } : {},
      }),
    ),
  accounts: (gatewayId: string, plugin: CloudPlugin, signal?: AbortSignal) =>
    readJson(
      listJianCloudPluginConnections({ ...cloudRequest(gatewayId, signal), path: { plugin } }),
    ),
  disconnect: async (gatewayId: string, plugin: CloudPlugin, id: string) => {
    ensureSuccess(
      await disconnectJianCloudPlugin({ ...cloudRequest(gatewayId), path: { plugin, id } }),
    );
  },
};
