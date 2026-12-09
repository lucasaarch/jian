import { randomUUID } from 'node:crypto';
import type { Agent, AgentRole, NewAgent } from '../../core/agents/agent.js';
import type { AgentRepository } from '../../core/agents/ports.js';
import type { JianDatabase } from './postgres-database.js';
import { agents, profileRevisions } from './schema.js';

export class PostgresAgentRepository implements AgentRepository {
  constructor({ database }: { database: { db: JianDatabase } }) {
    this.db = database.db;
  }

  private readonly db: JianDatabase;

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
}
