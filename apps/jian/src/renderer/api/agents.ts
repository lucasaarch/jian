import {
  type CreateAgentData,
  createAgent,
  deleteAgent,
  getAgent,
  listAgents,
  type UpdateAgentData,
  updateAgent,
} from '@jian/protocol';
import { ensureSuccess, gatewayClient, readJson } from './client';

export const agentsApi = {
  list: (signal?: AbortSignal) => readJson(listAgents({ client: gatewayClient, signal })),
  read: (id: string, signal?: AbortSignal) =>
    readJson(getAgent({ client: gatewayClient, path: { id }, signal })),
  create: (body: CreateAgentData['body']) => readJson(createAgent({ client: gatewayClient, body })),
  update: (id: string, body: UpdateAgentData['body']) =>
    readJson(updateAgent({ client: gatewayClient, path: { id }, body })),
  async delete(id: string) {
    ensureSuccess(await deleteAgent({ client: gatewayClient, path: { id } }));
  },
};
