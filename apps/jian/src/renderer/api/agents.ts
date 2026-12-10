import {
  type CreateAgentData,
  createAgent,
  deleteAgent,
  getAgent,
  listAgents,
  type UpdateAgentData,
  updateAgent,
} from '@jian/protocol';
import { ensureSuccess, gatewayRequest, readJson } from './client';

export const agentsApi = {
  list: (gatewayId: string, signal?: AbortSignal, mode?: 'disk') =>
    readJson(listAgents({ ...gatewayRequest(gatewayId, signal, mode) })),
  read: (gatewayId: string, id: string, signal?: AbortSignal, mode?: 'disk') =>
    readJson(getAgent({ ...gatewayRequest(gatewayId, signal, mode), path: { id } })),
  create: (gatewayId: string, body: CreateAgentData['body']) =>
    readJson(createAgent({ ...gatewayRequest(gatewayId), body })),
  update: (gatewayId: string, id: string, body: UpdateAgentData['body']) =>
    readJson(updateAgent({ ...gatewayRequest(gatewayId), path: { id }, body })),
  async delete(gatewayId: string, id: string) {
    ensureSuccess(await deleteAgent({ ...gatewayRequest(gatewayId), path: { id } }));
  },
};
