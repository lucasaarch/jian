import { type AgentOverrides, agentOverridesSchema } from '@jian/contracts';
import { eq } from 'drizzle-orm';
import { GatewayError } from '../core/errors.js';
import type { Queryable } from '../storage/database.js';
import { agentDefaults, profiles } from '../storage/schema.js';

export async function readAgentOverrides(
  db: Queryable,
  profileId: string,
): Promise<AgentOverrides> {
  const [row] = await db
    .select({ overrides: agentDefaults.overrides })
    .from(profiles)
    .leftJoin(agentDefaults, eq(profiles.id, agentDefaults.profileId))
    .where(eq(profiles.id, profileId));
  if (!row) throw new GatewayError(404, 'Agent not found');
  return agentOverridesSchema.parse(row.overrides ?? {});
}

export async function writeAgentOverrides(
  db: Queryable,
  profileId: string,
  overrides: AgentOverrides,
) {
  if (!Object.keys(overrides).length) {
    await db.delete(agentDefaults).where(eq(agentDefaults.profileId, profileId));
  } else {
    await db
      .insert(agentDefaults)
      .values({ profileId, overrides })
      .onConflictDoUpdate({ target: agentDefaults.profileId, set: { overrides } });
  }
}
