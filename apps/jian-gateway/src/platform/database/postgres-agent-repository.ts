import { randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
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
      description: row.description,
      role: row.role as AgentRole | null,
      instructions: row.instructions,
      avatar: row.avatar,
      archived: row.archivedAt !== null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async create(tenantId: string, input: NewAgent): Promise<Agent> {
    const id = randomUUID();
    const model = {};
    const identity = {};
    const contextPolicy = {};

    const row = await this.db.transaction(async (transaction) => {
      const [created] = await transaction
        .insert(agents)
        .values({
          id,
          tenantId,
          name: input.name,
          description: input.description,
          role: input.role,
          instructions: input.instructions,
          avatar: input.avatar,
          model,
          identity,
          contextPolicy,
          version: 1,
        })
        .returning();

      if (!created) throw new Error('The created agent was not returned by PostgreSQL.');

      await transaction.insert(profileRevisions).values({
        tenantId,
        profileId: created.id,
        version: created.version,
        document: {
          name: created.name,
          description: created.description,
          role: created.role,
          instructions: created.instructions,
          avatar: created.avatar,
          model: created.model,
          identity: created.identity,
          contextPolicy: created.contextPolicy,
          version: created.version,
        },
      });

      return created;
    });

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

  async update(tenantId: string, id: string, input: NewAgent): Promise<Agent | null> {
    return this.db.transaction(async (transaction) => {
      const [current] = await transaction
        .select()
        .from(agents)
        .where(and(eq(agents.tenantId, tenantId), eq(agents.id, id)))
        .limit(1);
      if (!current) return null;

      const [row] = await transaction
        .update(agents)
        .set({
          name: input.name,
          description: input.description,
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
          description: row.description,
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
