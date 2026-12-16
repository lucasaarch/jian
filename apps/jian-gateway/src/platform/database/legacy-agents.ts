/**
 * Agent storage for the retired Gateway's public tables. Keep its version snapshots compatible
 * with the archived fixtures. The running app uses src/features/agents/management.ts and the new Jian schema.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, eq, isNull } from 'drizzle-orm';
import {
  type Agent,
  AgentNotFoundError,
  defaultAgent,
  type NewAgent,
  normalizeNewAgent,
} from '#gateway/features/agents/profile.js';
import * as log from '#gateway/logger.js';
import type { LegacyJianDatabase } from './legacy-database.js';
import { agents, profileRevisions, tenants } from './schema.js';

export type LegacyAgents = ReturnType<typeof createLegacyAgents>;

type AgentTarget = { tenantId: string; id: string };

// Agent operations

/**
 * Create operations around the query client owned by the app. Drizzle opens connections on the
 * first query, so OpenAPI export can register these endpoints without contacting PostgreSQL.
 */
export function createLegacyAgents(db: LegacyJianDatabase) {
  /** Validate interactive input before inserting the profile and version-one snapshot. */
  async function create({ tenantId, ...input }: NewAgent & { tenantId: string }): Promise<Agent> {
    const normalized = normalizeNewAgent(input);
    const row = await db.transaction((transaction) =>
      insertAgent(transaction, tenantId, normalized),
    );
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
   * Give instruction tools the saved text and profile version in one read. Missing, archived,
   * and out-of-scope profiles all return null. The tool passes this version back when saving.
   */
  async function readInstructions(tenantId: string, id: string) {
    const [current] = await db
      .select({ instructions: agents.instructions, version: agents.version })
      .from(agents)
      .where(and(agentById(tenantId, id), isNull(agents.archivedAt)));
    return current ?? null;
  }

  /**
   * Merge a patch into the latest profile under a row lock. HTTP sends a partial object. Agent
   * tools send a synchronous callback that compares the version from readInstructions and
   * can reject before the write. An intervening edit to any profile field advances the version.
   *
   * For example, two instruction edits based on version 4 serialize at the row lock. The first
   * can commit version 5. The second reads that revision under the lock and can ask for a fresh
   * read before retrying. If validation, the update, or revision insertion fails, the transaction
   * rolls back both writes.
   */
  async function update({
    tenantId,
    id,
    changes,
  }: AgentTarget & {
    changes: Partial<NewAgent> | ((current: Agent, version: number) => Partial<NewAgent>);
  }): Promise<Agent> {
    const where = agentById(tenantId, id);
    const updated = await db.transaction(async (transaction) => {
      const [current] = await transaction.select().from(agents).where(where).for('update');
      if (!current) throw new AgentNotFoundError();

      const agent = toAgent(current);
      const patch = typeof changes === 'function' ? changes(agent, current.version) : changes;
      const input = normalizeNewAgent({ ...agent, ...patch });
      const [row] = await transaction
        .update(agents)
        .set({
          name: input.name,
          instructions: input.instructions,
          avatar: input.avatar,
          version: current.version + 1,
          updatedAt: new Date(),
        })
        .where(where)
        .returning();
      if (!row) throw new AgentNotFoundError();

      await insertRevision(transaction, row);
      return toAgent(row);
    });

    log.info('Agent updated', { agentId: updated.id });
    return updated;
  }

  /**
   * Permanently delete the scoped profile. PostgreSQL foreign keys cascade to owned records,
   * including the profile's revisions. Report a missing profile for an out-of-scope ID as well.
   */
  async function remove({ tenantId, id }: AgentTarget): Promise<void> {
    const [deleted] = await db
      .delete(agents)
      .where(agentById(tenantId, id))
      .returning({ id: agents.id });
    if (!deleted) throw new AgentNotFoundError();
    log.info('Agent deleted', { agentId: id });
  }

  return { create, list, find, findOptional, readInstructions, update, remove };
}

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

/** Snapshot the persisted row, including settings owned by other callers that an edit preserves. */
function insertRevision(
  transaction: Pick<LegacyJianDatabase, 'insert'>,
  row: typeof agents.$inferSelect,
) {
  const { tenantId, id, name, instructions, avatar, model, identity, contextPolicy, version } = row;
  return transaction.insert(profileRevisions).values({
    tenantId,
    profileId: id,
    version,
    document: { name, instructions, avatar, model, identity, contextPolicy, version },
  });
}

/**
 * Insert a complete profile and its initial revision in the caller's transaction.
 * Tenant initialization already holds its setup lock and supplies a trusted default profile.
 * Interactive creation validates input before calling this function.
 */
async function insertAgent(
  transaction: Pick<LegacyJianDatabase, 'insert'>,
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
      model: {},
      identity: {},
      contextPolicy: {},
      version: 1,
    })
    .returning();

  if (!agent) throw new Error('The created agent was not returned by PostgreSQL.');

  await insertRevision(transaction, agent);
  return agent;
}

/**
 * Seed a tenant's first agent under the tenant row lock. The setup flag survives agent deletion,
 * so a restart cannot recreate a deliberately deleted profile. Keep the check, the agent
 * revision, and the setup flag in the caller's transaction.
 */
export async function initializeLegacyTenantAgent(
  transaction: Pick<LegacyJianDatabase, 'insert' | 'select' | 'update'>,
  tenantId: string,
  initialAgent: NewAgent = defaultAgent,
): Promise<void> {
  await transaction.insert(tenants).values({ id: tenantId }).onConflictDoNothing();
  // Serialize first-run setup and credential rotation for this tenant through commit.
  const [tenant] = await transaction
    .select({ agentSetupComplete: tenants.agentSetupComplete })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .for('update');
  if (!tenant) throw new Error('The tenant could not be initialized.');
  if (tenant.agentSetupComplete) return;

  const [existingAgent] = await transaction
    .select({ id: agents.id })
    .from(agents)
    .where(eq(agents.tenantId, tenantId))
    .limit(1);
  if (!existingAgent) await insertAgent(transaction, tenantId, initialAgent);

  // Keep the result separate from the agent, which the owner can rename or delete.
  await transaction
    .update(tenants)
    .set({ agentSetupComplete: true })
    .where(eq(tenants.id, tenantId));
}
