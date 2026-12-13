import {
  type ConnectLocalMcpServerData,
  type ConnectLocalOfficialPluginData,
  connectLocalMcpServer,
  connectLocalOfficialPlugin,
  disconnectLocalMcpServer,
  type ListLocalOfficialPluginsResponses,
  listLocalMcpServers,
  listLocalOfficialPlugins,
} from '@jian/protocol';
import { LOCAL_GATEWAY_ID } from '../../shared/desktop';
import { gatewayRequest, readJson } from './client';

export const localMcpApi = {
  list: (signal?: AbortSignal) =>
    readJson(listLocalMcpServers(gatewayRequest(LOCAL_GATEWAY_ID, signal))),
  connect: (body: ConnectLocalMcpServerData['body']) =>
    readJson(connectLocalMcpServer({ ...gatewayRequest(LOCAL_GATEWAY_ID), body })),
  disconnect: (name: string) =>
    readJson(disconnectLocalMcpServer({ ...gatewayRequest(LOCAL_GATEWAY_ID), path: { name } })),
};

export type OfficialPlugin = ListLocalOfficialPluginsResponses[200][number];

export const officialPluginsApi = {
  list: (signal?: AbortSignal) =>
    readJson(listLocalOfficialPlugins(gatewayRequest(LOCAL_GATEWAY_ID, signal))),
  connect: (
    plugin: ConnectLocalOfficialPluginData['path']['plugin'],
    body: ConnectLocalOfficialPluginData['body'],
  ) =>
    readJson(
      connectLocalOfficialPlugin({ ...gatewayRequest(LOCAL_GATEWAY_ID), path: { plugin }, body }),
    ),
};
