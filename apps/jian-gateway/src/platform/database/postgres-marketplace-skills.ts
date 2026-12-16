import { isNotNull, sql } from 'drizzle-orm';
import type {
  MarketplaceSkill,
  MarketplaceSkillStore,
  MarketplaceSource,
} from '#gateway/core/plugins/marketplace.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { skills as table } from '#gateway/platform/database/schema.js';

export class PostgresMarketplaceSkills implements MarketplaceSkillStore {
  constructor(private readonly database: { db: LegacyJianDatabase }) {}

  async install(tenantId: string, source: MarketplaceSource, skills: MarketplaceSkill[]) {
    const byName = new Map(skills.map((skill) => [skill.name, skill]));
    if (!byName.size) return [];
    const inserted = await this.database.db
      .insert(table)
      .values(
        [...byName.values()].map(({ name, description, instructions, path }) => ({
          tenantId,
          name,
          description,
          instructions,
          available: false,
          origin: { source: 'marketplace', ...source, path },
        })),
      )
      .onConflictDoUpdate({
        target: [table.tenantId, table.name],
        set: {
          description: sql`excluded.description`,
          instructions: sql`excluded.instructions`,
          origin: sql`excluded.origin`,
          available: false,
          removedAt: null,
          version: sql`${table.version} + 1`,
          updatedAt: new Date(),
        },
        setWhere: isNotNull(table.removedAt),
      })
      .returning({ name: table.name });
    return inserted.map(({ name }) => name);
  }
}
