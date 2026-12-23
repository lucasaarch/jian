import type { FastifyInstance } from 'fastify';
import { GatewayError } from '../core/errors.js';
import type { McpServers } from '../mcp/service.js';
import type { ProfileReader } from '../profiles/port.js';
import type { SkillLibrary } from './library.js';
import type { Skills } from './service.js';

type SkillRouteServices = {
  /** Absent in a gateway built without an outbound client; import is then refused. */
  skills?: (profileId: string) => Skills;
  skillLibrary: (profileId: string) => SkillLibrary;
  profiles: ProfileReader;
  mcp: Pick<McpServers, 'active'>;
};

type SkillParams = { profileId: string; name: string };

function importer(deps: SkillRouteServices, profileId: string): Skills {
  if (!deps.skills) {
    throw new GatewayError(503, 'Skill import is not configured');
  }

  return deps.skills(profileId);
}

/** The owner manages a single agent's skills at a time. */
export function registerSkillRoutes(app: FastifyInstance, deps: SkillRouteServices): void {
  const library = deps.skillLibrary;
  const options = {
    preHandler: async (request: { params: { profileId: string } }) => {
      await deps.profiles.profile(request.params.profileId);
    },
  };

  app.get<{ Params: { profileId: string } }>(
    '/v1/profiles/:profileId/skills',
    options,
    async (request) => library(request.params.profileId).list(),
  );

  app.post<{ Params: { profileId: string } }>(
    '/v1/profiles/:profileId/skills',
    options,
    async (request, reply) =>
      reply.code(201).send(await library(request.params.profileId).create(request.body)),
  );

  app.post<{ Params: { profileId: string } }>(
    '/v1/profiles/:profileId/skills/import',
    options,
    async (request) => importer(deps, request.params.profileId).importSkill(request.body),
  );

  app.patch<{ Params: SkillParams }>(
    '/v1/profiles/:profileId/skills/:name',
    options,
    async (request) => library(request.params.profileId).update(request.params.name, request.body),
  );

  app.delete<{ Params: SkillParams }>(
    '/v1/profiles/:profileId/skills/:name',
    options,
    async (request, reply) => {
      await library(request.params.profileId).remove(request.params.name);
      return reply.code(204).send();
    },
  );

  app.put<{ Params: SkillParams }>(
    '/v1/profiles/:profileId/skills/:name/enabled',
    options,
    async (request) =>
      library(request.params.profileId).setEnabled(request.params.name, request.body),
  );

  // An imported skill and its source: whether the two differ, and copying the source again.
  app.get<{ Params: SkillParams }>(
    '/v1/profiles/:profileId/skills/:name/upstream',
    options,
    async (request) => importer(deps, request.params.profileId).upstream(request.params.name),
  );

  app.post<{ Params: SkillParams }>(
    '/v1/profiles/:profileId/skills/:name/update',
    options,
    async (request) =>
      importer(deps, request.params.profileId).updateFromSource(request.params.name),
  );

  // The instructions travel with the list: the owner cannot edit a built-in, so reading it is
  // the only way to know what their agents were told. Listed against the installation's
  // servers: what a run lends itself, such as GitHub's, is not shown here.
  app.get<{ Params: { profileId: string } }>(
    '/v1/profiles/:profileId/built-in-skills',
    options,
    async (request) => library(request.params.profileId).builtin(await deps.mcp.active()),
  );
}
