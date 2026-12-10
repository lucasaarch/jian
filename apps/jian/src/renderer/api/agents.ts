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
  list: (gatewayId: string, signal?: AbortSignal) =>
    readJson(listAgents({ ...gatewayRequest(gatewayId, signal) })),
  read: (gatewayId: string, id: string, signal?: AbortSignal) =>
    readJson(getAgent({ ...gatewayRequest(gatewayId, signal), path: { id } })),
  create: (gatewayId: string, body: CreateAgentData['body']) =>
    readJson(createAgent({ ...gatewayRequest(gatewayId), body })),
  update: (gatewayId: string, id: string, body: UpdateAgentData['body']) =>
    readJson(updateAgent({ ...gatewayRequest(gatewayId), path: { id }, body })),
  async delete(gatewayId: string, id: string) {
    ensureSuccess(await deleteAgent({ ...gatewayRequest(gatewayId), path: { id } }));
  },
};
