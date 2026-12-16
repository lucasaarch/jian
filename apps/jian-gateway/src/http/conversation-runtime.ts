/**
 * Connects the per-server turn worker and title generation to the inference runner.
 * Both use the model catalog installed on this server and the same account credentials.
 */
import type { FastifyInstance } from 'fastify';
import type { Database } from '../database/default.js';
import { createTurns } from '../features/conversations/turns.js';
import { createInference } from '../features/inference/runner.js';
import { registerTurnStreams } from './handlers/turns.js';

declare module 'fastify' {
  interface FastifyInstance {
    turns: ReturnType<typeof createTurns>;
    generateConversationTitle: ReturnType<typeof createInference>['generateTitle'];
  }
}

export function registerConversationRuntime(server: FastifyInstance, database: Database) {
  const inference = createInference(server.db, server.credentials, {
    tenancyMode: server.tenancyMode,
    estimateCost: server.models.estimateCost,
  });
  server.decorate('turns', createTurns(database, inference));
  server.decorate('generateConversationTitle', inference.generateTitle);
  registerTurnStreams(server);
}
