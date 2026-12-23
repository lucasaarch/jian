import { memorySchema } from '@jian/contracts';
import type { FastifyInstance } from 'fastify';
import type { MemoryParams, ProfileParams } from '../http/params.js';
import type { MemoryWriter } from './port.js';

export function registerMemoryRoutes(app: FastifyInstance, deps: { memories: MemoryWriter }): void {
  app.post<{ Params: ProfileParams }>('/v1/profiles/:profileId/memories', async (request) => {
    const { profileId: p } = request.params;
    return deps.memories.remember(p, { ...memorySchema.parse(request.body), expectedVersion: 0 });
  });
  app.get<{ Params: ProfileParams }>(
    '/v1/profiles/:profileId/memories/graph/map',
    async (request) => deps.memories.map(request.params.profileId, request.query),
  );
  app.get<{ Params: ProfileParams }>('/v1/profiles/:profileId/memories/graph', async (request) => {
    const { profileId: p } = request.params;
    return deps.memories.browse(p, request.query);
  });
  app.get<{ Params: ProfileParams }>('/v1/profiles/:profileId/memories/search', async (request) => {
    const { profileId: p } = request.params;
    return deps.memories.browse(p, request.query);
  });
  app.get<{ Params: ProfileParams }>(
    '/v1/profiles/:profileId/memories/timeline',
    async (request) => {
      const { profileId: p } = request.params;
      return deps.memories.browse(p, request.query, true);
    },
  );
  app.get<{ Params: ProfileParams & { memoryKey: string } }>(
    '/v1/profiles/:profileId/memories/:memoryKey',
    async (request) => {
      const { profileId: p, memoryKey } = request.params;
      return deps.memories.get(p, memoryKey);
    },
  );
  app.get<{ Params: ProfileParams & { memoryKey: string } }>(
    '/v1/profiles/:profileId/memories/:memoryKey/history',
    async (request) => {
      const { profileId: p, memoryKey } = request.params;
      return deps.memories.history(p, memoryKey);
    },
  );
  app.get<{ Params: ProfileParams & { memoryKey: string } }>(
    '/v1/profiles/:profileId/memories/:memoryKey/evidence',
    async (request) => {
      const { profileId: p, memoryKey } = request.params;
      return deps.memories.evidence(p, memoryKey);
    },
  );
  app.get<{ Params: ProfileParams & { memoryKey: string } }>(
    '/v1/profiles/:profileId/memories/:memoryKey/recalls',
    async (request) => {
      const { profileId: p, memoryKey } = request.params;
      return deps.memories.recalls(p, { key: memoryKey });
    },
  );
  app.get<{ Params: ProfileParams & { runId: string } }>(
    '/v1/profiles/:profileId/memories/run/:runId',
    async (request) => {
      const { profileId: p, runId } = request.params;
      return deps.memories.recalls(p, { runId });
    },
  );
  app.post<{ Params: ProfileParams }>('/v1/profiles/:profileId/memories/edges', async (request) => {
    const { profileId: p } = request.params;
    return deps.memories.edge(p, request.body);
  });
  app.delete<{ Params: ProfileParams & { edgeId: string } }>(
    '/v1/profiles/:profileId/memories/edges/:edgeId',
    async (request) => {
      const { profileId: p, edgeId } = request.params;
      return deps.memories.removeEdge(p, edgeId);
    },
  );
  app.get<{ Params: ProfileParams }>(
    '/v1/profiles/:profileId/memories/conflicts',
    async (request) => {
      const { profileId: p } = request.params;
      return deps.memories.conflicts(p, request.query);
    },
  );
  app.post<{ Params: ProfileParams & { conflictId: string } }>(
    '/v1/profiles/:profileId/memories/conflicts/:conflictId/resolve',
    async (request) => {
      const { profileId: p, conflictId } = request.params;
      return deps.memories.resolve(p, conflictId, request.body);
    },
  );
  app.post<{ Params: ProfileParams }>('/v1/profiles/:profileId/memories/merge', async (request) => {
    const { profileId: p } = request.params;
    return deps.memories.merge(p, request.body);
  });
  app.get<{ Params: ProfileParams }>('/v1/profiles/:profileId/memories', async (request) =>
    deps.memories.memories(request.params.profileId),
  );

  app.put<{ Params: MemoryParams }>(
    '/v1/profiles/:profileId/memories/:memoryKey',
    async (request) =>
      deps.memories.edit(request.params.profileId, request.params.memoryKey, request.body),
  );

  app.put<{ Params: MemoryParams & { linkedKey: string } }>(
    '/v1/profiles/:profileId/memories/:memoryKey/links/:linkedKey',
    async (request) =>
      deps.memories.link(
        request.params.profileId,
        request.params.memoryKey,
        request.params.linkedKey,
      ),
  );

  app.delete<{ Params: MemoryParams & { linkedKey: string } }>(
    '/v1/profiles/:profileId/memories/:memoryKey/links/:linkedKey',
    async (request) =>
      deps.memories.unlink(
        request.params.profileId,
        request.params.memoryKey,
        request.params.linkedKey,
      ),
  );

  app.put<{ Params: MemoryParams }>(
    '/v1/profiles/:profileId/memories/:memoryKey/projects',
    async (request) =>
      deps.memories.setProjects(request.params.profileId, request.params.memoryKey, request.body),
  );

  app.delete<{ Params: MemoryParams }>(
    '/v1/profiles/:profileId/memories/:memoryKey',
    async (request) => deps.memories.forget(request.params.profileId, request.params.memoryKey),
  );
}
