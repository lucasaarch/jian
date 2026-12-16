import {
  type CompleteMcpOAuthData,
  type ConnectTenantMcpServerData,
  completeMcpOAuth,
  connectTenantMcpServer,
  disconnectTenantMcpServer,
  listTenantMcpServers,
  type ReadMcpCapabilitiesResponses,
  readMcpCapabilities,
  type StartMcpOAuthData,
  startMcpOAuth,
} from '@jian/protocol';
import { gatewayRequest, readJson } from './client';

export type McpCapabilities = ReadMcpCapabilitiesResponses[200];

export const mcpApi = {
  capabilities: (gatewayId: string, signal?: AbortSignal) =>
    readJson(readMcpCapabilities(gatewayRequest(gatewayId, signal))),
  list: (gatewayId: string, signal?: AbortSignal) =>
    readJson(listTenantMcpServers(gatewayRequest(gatewayId, signal))),
  connect: (gatewayId: string, body: ConnectTenantMcpServerData['body'], signal?: AbortSignal) =>
    readJson(connectTenantMcpServer({ ...gatewayRequest(gatewayId, signal), body })),
  startOAuth: (gatewayId: string, body: StartMcpOAuthData['body'], signal?: AbortSignal) =>
    readJson(startMcpOAuth({ ...gatewayRequest(gatewayId, signal), body })),
  completeOAuth: (
    gatewayId: string,
    id: string,
    body: CompleteMcpOAuthData['body'],
    signal?: AbortSignal,
  ) => readJson(completeMcpOAuth({ ...gatewayRequest(gatewayId, signal), path: { id }, body })),
  disconnect: (gatewayId: string, name: string) =>
    readJson(disconnectTenantMcpServer({ ...gatewayRequest(gatewayId), path: { name } })),
};
