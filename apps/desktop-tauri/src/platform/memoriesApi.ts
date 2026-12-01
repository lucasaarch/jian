import type { MemoriesPage, MemoryView } from '@jian/protocol';
import { request } from './gatewayApi';

const memories = (agentId: string) => `/v1/agents/${encodeURIComponent(agentId)}/memories`;
const memory = (agentId: string, key: string) => `${memories(agentId)}/${encodeURIComponent(key)}`;

export const listMemories = (
  gatewayUrl: string,
  agentId: string,
  { query, cursor }: { query: string; cursor: string | null },
): Promise<MemoriesPage> => {
  const params = new URLSearchParams({ limit: '100' });
  if (query) params.set('q', query);
  if (cursor) params.set('cursor', cursor);
  return request(gatewayUrl, `${memories(agentId)}?${params}`);
};

/** Writes over the version that was read; 0 makes it, and is refused where there is one. */
export const writeMemory = (
  gatewayUrl: string,
  agentId: string,
  key: string,
  change: { content: string; expectedVersion: number },
): Promise<MemoryView> =>
  request(gatewayUrl, memory(agentId, key), { method: 'PUT', body: JSON.stringify(change) });

export const deleteMemory = (
  gatewayUrl: string,
  agentId: string,
  key: string,
  version: number,
): Promise<null> =>
  request(gatewayUrl, `${memory(agentId, key)}?expectedVersion=${version}`, { method: 'DELETE' });
