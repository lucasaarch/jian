/**
 * Agent profile lifecycle and HTTP contract.
 *
 * `routes.ts` mounts the endpoints returned by {@link createAgentEndpoints}. The HTTP layer reads
 * the tenant from the authenticated request and passes it to {@link createAgents}. Runtime code
 * and agent tools call those same operations with the tenant from their execution context.
 * Keep both the tenant ID and the agent ID in profile lookups and mutations so a caller cannot
 * access another tenant's agent by supplying its ID.
 *
 * `instructions` holds the text from Edit agent. The runtime adds the agent's identity and
 * builds its prompt when a turn starts. Changes to the saved profile affect subsequent turns.
 */

import { randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifySchema } from 'fastify';
import { z } from 'zod';
import type { JianDatabase, JianTransaction } from '#gateway/database.js';
import { recordGatewayChange } from '#gateway/features/events.js';
import * as log from '#gateway/logger.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '#gateway/routes.js';
import { agents, tenants } from '#gateway/schema.js';

// Agent profiles and shared errors

/** Complete editable profile after HTTP defaults are applied. */
export interface NewAgent {
  name: string;
  instructions: string;
  avatar: string | null;
}

/** Profile seeded by tenant initialization when a tenant has no agent yet. */
export const defaultAgent: Readonly<NewAgent> = {
  name: 'Jian',
  instructions: '',
  avatar: 'bot:shape=orb&color=pearl&eyes=pill&iris=black&hat=none&glasses=none',
};

/** Profile returned to callers, with ISO timestamps and an explicit archive flag. */
export interface Agent extends NewAgent {
  id: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export class AgentNotFoundError extends Error {
  constructor() {
    super('Agent not found.');
    this.name = 'AgentNotFoundError';
  }
}

export class InvalidAgentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidAgentError';
  }
}

type AgentTarget = { tenantId: string; id: string };

// Agent operations

/**
 * Create operations around the query client owned by the app. Drizzle opens connections on the
 * first query, so OpenAPI export can register these endpoints without contacting PostgreSQL.
 */
export function createAgents(db: JianDatabase) {
  /** Validate interactive input before inserting a profile. */
  async function create({ tenantId, ...input }: NewAgent & { tenantId: string }): Promise<Agent> {
    const normalized = normalizeNewAgent(input);
    const row = await db.transaction(async (transaction) => {
      // The Cloud owns the tenant identity. Persist its ID locally when it first owns a profile.
      await transaction.insert(tenants).values({ id: tenantId }).onConflictDoNothing();
      const agent = await insertAgent(transaction, tenantId, normalized);
      await recordGatewayChange(transaction, tenantId, {
        resource: 'agents',
        action: 'created',
        id: agent.id,
      });
      return agent;
    });
    log.info('Agent created', { agentId: row.id });
    return toAgent(row);
  }

  /** Include archived profiles and use the ID to break ties between equal creation times. */
  async function list(tenantId: string): Promise<Agent[]> {
    const rows = await db
      .select()
      .from(agents)
      .where(eq(agents.tenantId, tenantId))
      .orderBy(asc(agents.createdAt), asc(agents.id));
    return rows.map(toAgent);
  }

  /** Return null for missing or out-of-scope IDs. Callers can handle absence in their own flow. */
  async function findOptional(tenantId: string, id: string): Promise<Agent | null> {
    const [row] = await db.select().from(agents).where(agentById(tenantId, id)).limit(1);
    return row ? toAgent(row) : null;
  }

  async function find(tenantId: string, id: string): Promise<Agent> {
    const agent = await findOptional(tenantId, id);
    if (!agent) throw new AgentNotFoundError();
    return agent;
  }

  /**
   * Merge partial edits under a row lock. Concurrent patches to different fields preserve
   * each other's changes because each patch reads the profile after obtaining the lock.
   */
  async function update({
    tenantId,
    id,
    changes,
  }: AgentTarget & {
    changes: Partial<NewAgent>;
  }): Promise<Agent> {
    const where = agentById(tenantId, id);
    const updated = await db.transaction(async (transaction) => {
      const [current] = await transaction.select().from(agents).where(where).for('update');
      if (!current) throw new AgentNotFoundError();

      const input = normalizeNewAgent({ ...current, ...changes });
      const [row] = await transaction
        .update(agents)
        .set({
          name: input.name,
          instructions: input.instructions,
          avatar: input.avatar,
          updatedAt: new Date(),
        })
        .where(where)
        .returning();
      if (!row) throw new AgentNotFoundError();
      await recordGatewayChange(transaction, tenantId, {
        resource: 'agents',
        action: 'updated',
        id,
      });

      return toAgent(row);
    });

    log.info('Agent updated', { agentId: updated.id });
    return updated;
  }

  /** Permanently delete an agent scoped to its tenant. */
  async function remove({ tenantId, id }: AgentTarget): Promise<void> {
    await db.transaction(async (transaction) => {
      const [deleted] = await transaction
        .delete(agents)
        .where(agentById(tenantId, id))
        .returning({ id: agents.id });
      if (!deleted) throw new AgentNotFoundError();
      await recordGatewayChange(transaction, tenantId, {
        resource: 'agents',
        action: 'deleted',
        id,
      });
    });
    log.info('Agent deleted', { agentId: id });
  }

  return { create, list, find, findOptional, update, remove };
}

export type Agents = ReturnType<typeof createAgents>;

// Profile validation

/** Trim boundary whitespace and count Unicode code points for the persisted text limits. */
function cleanText(value: string, maxCharacters: number, message: string): string {
  const text = value.trim();
  if (
    Array.from(text).length > maxCharacters ||
    Array.from(text).some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code < 32 && character !== '\n' && character !== '\t';
    })
  ) {
    throw new InvalidAgentError(message);
  }
  return text;
}

/**
 * Check canonical base64 and the framing bytes for the declared image type. Avatars travel
 * with the profile as bot descriptors or inline images, so profile loading needs no image host.
 */
function isAvatarPhoto(value: string): boolean {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match?.[2]) return false;
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length < 24 || bytes.toString('base64') !== match[2]) return false;
  switch (match[1]) {
    case 'png':
      return (
        bytes.toString('hex', 0, 8) === '89504e470d0a1a0a' &&
        bytes.toString('latin1', 12, 16) === 'IHDR' &&
        bytes.toString('hex', bytes.length - 8) === '49454e44ae426082'
      );
    case 'jpeg':
      return (
        bytes.toString('hex', 0, 3) === 'ffd8ff' && bytes.readUInt16BE(bytes.length - 2) === 0xffd9
      );
    case 'webp':
      return (
        bytes.toString('latin1', 0, 4) === 'RIFF' &&
        bytes.readUInt32LE(4) + 8 === bytes.length &&
        /^WEBPVP8[ LX]$/.test(bytes.toString('latin1', 8, 16))
      );
    default:
      return false;
  }
}

/** Apply the same profile rules to API requests and direct service callers before persisting. */
export function normalizeNewAgent(input: NewAgent): NewAgent {
  const name = cleanText(input.name, 80, 'An agent name must be 1 to 80 characters.');
  if (!name || name.includes('\n') || name.split(' ').length > 2) {
    throw new InvalidAgentError(
      'An agent name must be 1 to 80 characters and use at most one space.',
    );
  }

  const instructions = cleanText(
    input.instructions,
    20_000,
    'The agent instructions are too long.',
  );
  const avatar = input.avatar?.trim() || null;

  // The HTTP limit uses string length. Profile writes also cap the encoded UTF-8 byte length.
  if (avatar && new TextEncoder().encode(avatar).byteLength > 100_000) {
    throw new InvalidAgentError('The agent avatar is too large.');
  }
  if (avatar && !avatar.startsWith('bot:') && !isAvatarPhoto(avatar)) {
    throw new InvalidAgentError('Choose a bot or a PNG, JPEG, or WebP photo.');
  }

  return { ...input, name, instructions, avatar };
}

// Persistence helpers

function agentById(tenantId: string, id: string) {
  return and(eq(agents.tenantId, tenantId), eq(agents.id, id));
}

function toAgent(row: typeof agents.$inferSelect): Agent {
  return {
    id: row.id,
    name: row.name,
    instructions: row.instructions,
    avatar: row.avatar,
    archived: row.archivedAt !== null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Insert an agent in the caller's transaction.
 * Tenant initialization already holds its setup lock and supplies a trusted default profile.
 * Interactive creation validates input before calling this function.
 */
async function insertAgent(
  transaction: Pick<JianDatabase, 'insert'>,
  tenantId: string,
  input: NewAgent,
) {
  const [agent] = await transaction
    .insert(agents)
    .values({
      id: randomUUID(),
      tenantId,
      name: input.name,
      instructions: input.instructions,
      avatar: input.avatar,
    })
    .returning();

  if (!agent) throw new Error('The created agent was not returned by PostgreSQL.');

  return agent;
}

/**
 * Seed a tenant's first agent under the tenant row lock. The setup flag survives agent deletion,
 * so a restart cannot recreate a deliberately deleted profile. Keep the check, the agent,
 * and the setup flag in the caller's transaction.
 */
export async function initializeTenantAgent(
  transaction: JianTransaction,
  tenantId: string,
  initialAgent: NewAgent = defaultAgent,
): Promise<void> {
  await transaction.insert(tenants).values({ id: tenantId }).onConflictDoNothing();
  // Concurrent startups must agree on who creates the starter agent.
  const [tenant] = await transaction
    .select({ agentSetupComplete: tenants.agentSetupComplete })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .for('no key update');
  if (!tenant) throw new Error('The tenant could not be initialized.');
  if (tenant.agentSetupComplete) return;

  const [existingAgent] = await transaction
    .select({ id: agents.id })
    .from(agents)
    .where(eq(agents.tenantId, tenantId))
    .limit(1);
  if (!existingAgent) {
    const agent = await insertAgent(transaction, tenantId, initialAgent);
    await recordGatewayChange(transaction, tenantId, {
      resource: 'agents',
      action: 'created',
      id: agent.id,
    });
  }

  // Keep the result separate from the agent, which the owner can rename or delete.
  await transaction
    .update(tenants)
    .set({ agentSetupComplete: true })
    .where(eq(tenants.id, tenantId));
}

// HTTP schemas and handlers

const createAgentBody = z.object({
  name: z.string().max(80),
  instructions: z.string().max(20_000).nullable().optional(),
  avatar: z.string().max(100_000).nullable().optional(),
});
const updateAgentBody = createAgentBody.partial();
const agentParams = z.object({ id: z.uuid() });
const agentResponse = z.object({
  id: z.uuid(),
  name: z.string(),
  instructions: z.string(),
  avatar: z.string().nullable(),
  archived: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

/** Infer the handler's request and reply types from the endpoint schema. */
function agentEndpoint<const Schema extends FastifySchema>(
  schema: Schema,
  handler: RouteHandler<NoInfer<Schema>>,
) {
  return { schema, handler };
}

/**
 * Build the HTTP adapters consumed by routes.ts. Fastify uses each schema to validate input and
 * serialize the response. OpenAPI exports those same schemas and operation IDs to the generated
 * Desktop client. Keep transport defaults and HTTP error mapping here. Profile validation and
 * database changes belong to the shared operations.
 */
export function createAgentEndpoints(
  agents: Pick<Agents, 'create' | 'list' | 'find' | 'update' | 'remove'>,
) {
  return {
    listAgents: agentEndpoint(
      {
        operationId: 'listAgents',
        summary: 'List agents',
        response: { 200: z.array(agentResponse), 401: errorResponseSchema },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        return agents.list(request.tenantId);
      },
    ),

    getAgent: agentEndpoint(
      {
        operationId: 'getAgent',
        summary: 'Read an agent',
        params: agentParams,
        response: { 200: agentResponse, 401: errorResponseSchema, 404: errorResponseSchema },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);

        try {
          return await agents.find(request.tenantId, request.params.id);
        } catch (error) {
          if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
          throw error;
        }
      },
    ),

    updateAgent: agentEndpoint(
      {
        operationId: 'updateAgent',
        summary: 'Update an agent',
        params: agentParams,
        body: updateAgentBody,
        response: { ...tenantRouteErrorResponses, 200: agentResponse, 404: errorResponseSchema },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);

        // Omitted fields keep their saved values. A null avatar clears the image and null
        // instructions save an empty string because the stored instructions column is required.
        const { name, instructions, avatar } = request.body;
        const changes: Partial<NewAgent> = {};
        if (name !== undefined) changes.name = name;
        if (instructions !== undefined) changes.instructions = instructions ?? '';
        if (avatar !== undefined) changes.avatar = avatar;

        try {
          return await agents.update({
            tenantId: request.tenantId,
            id: request.params.id,
            changes,
          });
        } catch (error) {
          if (error instanceof InvalidAgentError)
            return reply.code(400).send({ error: error.message });
          if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
          throw error;
        }
      },
    ),

    deleteAgent: agentEndpoint(
      {
        operationId: 'deleteAgent',
        summary: 'Delete an agent and its data',
        params: agentParams,
        response: { 204: z.null(), 401: errorResponseSchema, 404: errorResponseSchema },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);

        try {
          await agents.remove({ tenantId: request.tenantId, id: request.params.id });
          return reply.code(204).send(null);
        } catch (error) {
          if (error instanceof AgentNotFoundError) return reply.code(404).send(httpError.notFound);
          throw error;
        }
      },
    ),

    createAgent: agentEndpoint(
      {
        operationId: 'createAgent',
        summary: 'Create an agent',
        body: createAgentBody,
        response: { ...tenantRouteErrorResponses, 201: agentResponse },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);

        try {
          const { name, instructions, avatar } = request.body;
          const agent = await agents.create({
            tenantId: request.tenantId,
            name,
            instructions: instructions ?? '',
            avatar: avatar ?? null,
          });
          return reply.code(201).send(agent);
        } catch (error) {
          if (error instanceof InvalidAgentError)
            return reply.code(400).send({ error: error.message });
          throw error;
        }
      },
    ),
  };
}
