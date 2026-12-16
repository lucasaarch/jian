import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type {
  SkillDefinition,
  SkillRevision,
  WorkspaceSkill,
  WorkspaceSkillStore,
} from '#gateway/core/skills/workspace-skills.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { skills } from '#gateway/platform/database/schema.js';

const summary = {
  name: skills.name,
  description: skills.description,
  version: skills.version,
  available: skills.available,
  origin: skills.origin,
  authorProfileId: skills.authorProfileId,
  writtenBy: skills.writtenBy,
  updatedAt: skills.updatedAt,
};
const definition = { ...summary, instructions: skills.instructions };
const revisionLimit = 30;

const identity = (tenantId: string, name: string) =>
  and(eq(skills.tenantId, tenantId), eq(skills.name, name), isNull(skills.removedAt));

function snapshot(skill: WorkspaceSkill): SkillRevision {
  const { version, description, instructions, available, updatedAt } = skill;
  return { version, description, instructions, available, updatedAt: updatedAt.toISOString() };
}

export class PostgresWorkspaceSkillStore implements WorkspaceSkillStore {
  constructor(database: { db: LegacyJianDatabase }) {
    this.db = database.db;
  }
  private readonly db: LegacyJianDatabase;

  list(tenantId: string, { offset, limit }: { offset: number; limit: number }) {
    return this.db
      .select(summary)
      .from(skills)
      .where(and(eq(skills.tenantId, tenantId), isNull(skills.removedAt)))
      .orderBy(asc(skills.name))
      .offset(offset)
      .limit(limit);
  }

  async read(tenantId: string, name: string) {
    const [skill] = await this.db.select(definition).from(skills).where(identity(tenantId, name));
    return skill;
  }

  async revisions(tenantId: string, name: string) {
    const [skill] = await this.db
      .select({ ...definition, revisions: skills.revisions })
      .from(skills)
      .where(identity(tenantId, name));
    return skill ? [snapshot(skill), ...skill.revisions] : [];
  }

  async create(tenantId: string, agentId: string | null, skill: SkillDefinition) {
    const [record] = await this.db
      .insert(skills)
      .values({ ...skill, tenantId, authorProfileId: agentId, writtenBy: agentId ? 'agent' : null })
      .onConflictDoUpdate({
        target: [skills.tenantId, skills.name],
        set: {
          ...skill,
          authorProfileId: agentId,
          writtenBy: agentId ? 'agent' : null,
          origin: null,
          available: true,
          version: sql`${skills.version} + 1`,
          removedAt: null,
          updatedAt: new Date(),
        },
        setWhere: isNotNull(skills.removedAt),
      })
      .returning(definition);
    return record;
  }

  revise(
    tenantId: string,
    name: string,
    expectedVersion: number,
    patch: Partial<Omit<SkillDefinition, 'name'> & { available: boolean }>,
  ) {
    return this.db.transaction(async (tx) => {
      const current = and(identity(tenantId, name), eq(skills.version, expectedVersion));
      const [skill] = await tx
        .select({ ...definition, revisions: skills.revisions })
        .from(skills)
        .where(current)
        .for('update');
      if (!skill) return undefined;
      const [revised] = await tx
        .update(skills)
        .set({
          ...patch,
          version: skill.version + 1,
          updatedAt: new Date(),
          revisions: [snapshot(skill), ...skill.revisions].slice(0, revisionLimit - 1),
        })
        .where(current)
        .returning(definition);
      return revised;
    });
  }

  async delete(tenantId: string, name: string, expectedVersion: number) {
    // Keep the version across deletions so an old edit cannot affect a recreated skill.
    const [deleted] = await this.db
      .update(skills)
      .set({
        description: '',
        instructions: '',
        revisions: [],
        authorProfileId: null,
        writtenBy: null,
        origin: null,
        available: false,
        removedAt: new Date(),
      })
      .where(and(identity(tenantId, name), eq(skills.version, expectedVersion)))
      .returning({ name: skills.name });
    return Boolean(deleted);
  }
}
