/**
 * Agent profile lifecycle and persistence.
 *
 * The named functions own the current Gateway's profile persistence. Runtime tools and HTTP
 * handlers call the same operations with the tenant from their own execution context.
 * Keep both the tenant ID and the agent ID in profile lookups and mutations so a caller cannot
 * access another tenant's agent by supplying its ID.
 *
 * `instructions` holds the text from Edit agent. The runtime adds the agent's identity and
 * builds its prompt when a turn starts. Changes to the saved profile affect subsequent turns.
 */

import { randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import type { JianDatabase, JianTransaction } from '#gateway/database/default.js';
import { recordGatewayChange } from '#gateway/features/events/changes.js';
import * as log from '#gateway/logger.js';
import { agents, tenants } from '#gateway/schema.js';
import {
  type Agent,
  AgentNotFoundError,
  defaultAgent,
  type NewAgent,
  normalizeNewAgent,
} from './profile.js';

type AgentTarget = { tenantId: string; id: string };

/** Operations that application services can use to read or mutate agent profiles. */
export interface Agents {
  create(input: NewAgent & { tenantId: string }): Promise<Agent>;
  list(tenantId: string): Promise<Agent[]>;
  find(tenantId: string, id: string): Promise<Agent>;
  findOptional(tenantId: string, id: string): Promise<Agent | null>;
  update(input: AgentTarget & { changes: Partial<NewAgent> }): Promise<Agent>;
  remove(input: AgentTarget): Promise<void>;
}

/** Validate and create a profile, emitting its tenant-scoped change in the same transaction. */
export async function createAgent(
  db: JianDatabase,
  { tenantId, ...input }: NewAgent & { tenantId: string },
): Promise<Agent> {
  const normalized = normalizeNewAgent(input);
  const row = await db.transaction(async (transaction) => {
    // Cloud owns the tenant identity. Persist it locally when the first profile is created.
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
export async function listAgents(db: JianDatabase, tenantId: string): Promise<Agent[]> {
  const rows = await db
    .select()
    .from(agents)
    .where(eq(agents.tenantId, tenantId))
    .orderBy(asc(agents.createdAt), asc(agents.id));
  return rows.map(toAgent);
}

/** Return null for missing or out-of-scope IDs; callers can handle absence in their own flow. */
export async function findAgentOptional(
  db: JianDatabase,
  tenantId: string,
  id: string,
): Promise<Agent | null> {
  const [row] = await db.select().from(agents).where(agentById(tenantId, id)).limit(1);
  return row ? toAgent(row) : null;
}

export async function findAgent(db: JianDatabase, tenantId: string, id: string): Promise<Agent> {
  const agent = await findAgentOptional(db, tenantId, id);
  if (!agent) throw new AgentNotFoundError();
  return agent;
}

/**
 * Merge partial edits under a row lock. Concurrent patches to different fields preserve each
 * other's changes because each patch reads the profile after obtaining the lock.
 */
export async function updateAgent(
  db: JianDatabase,
  { tenantId, id, changes }: AgentTarget & { changes: Partial<NewAgent> },
): Promise<Agent> {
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
        instructionsVersion:
          current.instructionsVersion + Number(input.instructions !== current.instructions),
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
export async function removeAgent(db: JianDatabase, { tenantId, id }: AgentTarget): Promise<void> {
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
