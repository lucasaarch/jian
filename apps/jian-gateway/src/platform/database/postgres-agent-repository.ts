import { randomUUID } from 'node:crypto';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Agent, AgentRole, NewAgent } from '../../core/agents/agent.js';
import type { AgentRepository } from '../../core/agents/ports.js';
import type { JianDatabase } from './postgres-database.js';
import { agents, profileRevisions } from './schema.js';

export class PostgresAgentRepository implements AgentRepository {
  constructor({ database }: { database: { db: JianDatabase } }) {
    this.db = database.db;
  }

  private readonly db: JianDatabase;

  private toAgent(row: typeof agents.$inferSelect): Agent {
    return {
      id: row.id,
      name: row.name,
      role: row.role as AgentRole | null,
      instructions: row.instructions,
      avatar: row.avatar,
      archived: row.archivedAt !== null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async create(tenantId: string, input: NewAgent): Promise<Agent> {
    const row = await this.db.transaction((transaction) =>
      insertAgent(transaction, tenantId, input),
    );
    return this.toAgent(row);
  }

  async list(tenantId: string): Promise<Agent[]> {
    const rows = await this.db
      .select()
      .from(agents)
      .where(eq(agents.tenantId, tenantId))
      .orderBy(asc(agents.createdAt), asc(agents.id));
    return rows.map((row) => this.toAgent(row));
  }

  async find(tenantId: string, id: string): Promise<Agent | null> {
    const [row] = await this.db
      .select()
      .from(agents)
      .where(and(eq(agents.tenantId, tenantId), eq(agents.id, id)))
      .limit(1);
    return row ? this.toAgent(row) : null;
  }

  async readInstructions(tenantId: string, id: string) {
    const [current] = await this.db
      .select({ instructions: agents.instructions, version: agents.version })
      .from(agents)
      .where(and(eq(agents.tenantId, tenantId), eq(agents.id, id), isNull(agents.archivedAt)));
    return current ?? null;
  }

  async update(
    tenantId: string,
    id: string,
    change: (current: Agent, version: number) => NewAgent,
  ): Promise<Agent | null> {
    return this.db.transaction(async (transaction) => {
      const [current] = await transaction
        .select()
        .from(agents)
        .where(and(eq(agents.tenantId, tenantId), eq(agents.id, id)))
        .for('update');
      if (!current) return null;
      const input = change(this.toAgent(current), current.version);

      const [row] = await transaction
        .update(agents)
        .set({
          name: input.name,
          role: input.role,
          instructions: input.instructions,
          avatar: input.avatar,
          version: current.version + 1,
          updatedAt: new Date(),
        })
        .where(and(eq(agents.tenantId, tenantId), eq(agents.id, id)))
        .returning();
      if (!row) return null;

      await transaction.insert(profileRevisions).values({
        tenantId,
        profileId: row.id,
        version: row.version,
        document: {
          name: row.name,
          role: row.role,
          instructions: row.instructions,
          avatar: row.avatar,
          model: row.model,
          identity: row.identity,
          contextPolicy: row.contextPolicy,
          version: row.version,
        },
      });

      return this.toAgent(row);
    });
  }

  async delete(tenantId: string, id: string): Promise<boolean> {
    const rows = await this.db
      .delete(agents)
      .where(and(eq(agents.tenantId, tenantId), eq(agents.id, id)))
      .returning({ id: agents.id });
    return rows.length > 0;
  }
}

/** Creates the agent and its initial revision within the caller's transaction. */
export async function insertAgent(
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
      role: input.role,
      instructions: input.instructions,
      avatar: input.avatar,
      model: {},
      identity: {},
      contextPolicy: {},
      version: 1,
    })
    .returning();

  if (!agent) throw new Error('The created agent was not returned by PostgreSQL.');

  await transaction.insert(profileRevisions).values({
    tenantId,
    profileId: agent.id,
    version: agent.version,
    document: {
      name: agent.name,
      role: agent.role,
      instructions: agent.instructions,
      avatar: agent.avatar,
      model: agent.model,
      identity: agent.identity,
      contextPolicy: agent.contextPolicy,
      version: agent.version,
    },
  });

  return agent;
}
