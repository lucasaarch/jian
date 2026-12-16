import { and, eq } from 'drizzle-orm';
import type { AgentSkillPreferences } from '#gateway/core/skills/agent-skills.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { agents } from '#gateway/platform/database/schema.js';

function disabledNames(value: unknown) {
  return new Set(
    Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : [],
  );
}

export class PostgresAgentSkillPreferences implements AgentSkillPreferences {
  private readonly db: LegacyJianDatabase;

  constructor({ database }: { database: { db: LegacyJianDatabase } }) {
    this.db = database.db;
  }

  async disabled(tenantId: string, agentId: string) {
    const [row] = await this.db
      .select({ policy: agents.contextPolicy })
      .from(agents)
      .where(and(eq(agents.tenantId, tenantId), eq(agents.id, agentId)));
    return row ? disabledNames(row.policy.disabledWorkspaceSkills) : undefined;
  }

  setEnabled(tenantId: string, agentId: string, name: string, enabled: boolean) {
    const owned = and(eq(agents.tenantId, tenantId), eq(agents.id, agentId));
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ policy: agents.contextPolicy })
        .from(agents)
        .where(owned)
        .for('update');
      if (!row) return false;
      // Lock the agent row so independent skill toggles do not overwrite one another.
      const names = disabledNames(row.policy.disabledWorkspaceSkills);
      if (enabled) names.delete(name);
      else names.add(name);
      await tx
        .update(agents)
        .set({
          contextPolicy: { ...row.policy, disabledWorkspaceSkills: Array.from(names).sort() },
        })
        .where(owned);
      return true;
    });
  }
}
