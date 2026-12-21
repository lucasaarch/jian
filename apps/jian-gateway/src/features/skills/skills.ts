/**
 * Store tenant skill documents and previous versions in PostgreSQL. The HTTP
 * workspace API and runtime tools share the same version checks. Agents can
 * hide workspace skills on their own turns. Built-ins follow tool availability.
 */
import { and, desc, eq, inArray, lt } from 'drizzle-orm';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { db } from '#gateway/database/default.js';
import { AgentNotFoundError } from '#gateway/features/agents/profile.js';
import { pairedPersonalAccount } from '#gateway/features/plugins/whatsapp/account.js';
import { personalWhatsAppSkillName } from '#gateway/features/plugins/whatsapp/skill.js';
import { ensureTenantRow } from '#gateway/features/tenants.js';
import {
  agents,
  disabledAgentSkills as disabled,
  workspaceSkillRevisions as revisions,
  workspaceSkills as skills,
} from '#gateway/schema.js';
import { availableBuiltinSkills, builtinSkillNames, builtinSkills } from './builtins.js';

export const skillName = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
const version = z.number().int().min(1).max(2147483647);
const definition = z.strictObject({
  name: skillName,
  description: z.string().trim().min(1).max(300),
  instructions: z
    .string()
    .trim()
    .min(1)
    .max(12_000)
    .refine((value) => !value.includes('\0')),
});
export const workspaceSkillAction = z.strictObject({
  action: z.enum([
    'list',
    'read',
    'create',
    'edit',
    'delete',
    'set_available',
    'history',
    'restore',
    'validate',
  ]),
  name: skillName.optional(),
  markdown: z.string().max(16_000).optional(),
  expectedVersion: version.optional(),
  version: version.optional(),
  available: z.boolean().optional(),
  workspaceCopy: z.boolean().optional(),
  workspaceAgentId: z.uuid().optional(),
  workspaceFolders: z.array(z.string().max(4096)).min(1).max(8).optional(),
  offset: z.number().int().min(0).max(1_000_000).optional(),
  limit: z.number().int().min(1).max(30).optional(),
});
const availability = z.object({ name: z.string(), available: z.boolean() });
const summary = availability.extend({
  description: z.string(),
  version,
  updatedAt: z.iso.datetime(),
  source: z.enum(['imported', 'agent', 'owner']),
  authorAgentId: z.string().nullable(),
});
export const skillResponse = z.union([
  z.object({ error: z.string() }),
  z.object({
    skills: z.array(summary),
    builtins: z.array(
      availability.extend({ description: z.string(), source: z.literal('built-in') }),
    ),
    repositorySkills: z.array(z.object({ name: z.string(), description: z.string() })).optional(),
    repositorySkillsTruncated: z.boolean().optional(),
    nextOffset: z.number().int().nullable(),
  }),
  summary.extend({ markdown: z.string() }),
  availability.extend({
    markdown: z.string(),
    version: version.optional(),
    source: z.literal('built-in').optional(),
  }),
  z.object({
    currentVersion: version,
    revisions: z.array(z.object({ version, available: z.boolean(), updatedAt: z.iso.datetime() })),
  }),
  z.object({ deleted: z.string() }),
  z.object({ valid: z.literal(true), name: z.string() }),
  summary,
]);

type Scope = { tenantId: string; agentId?: string };
type SkillRow = typeof skills.$inferSelect;
export type Definition = z.infer<typeof definition>;
type SkillAction = z.infer<typeof workspaceSkillAction>;

function describe(row: SkillRow) {
  const { name, description, available, version, source, authorAgentId, updatedAt } = row;
  return {
    name,
    description,
    available,
    version,
    source,
    authorAgentId,
    updatedAt: updatedAt.toISOString(),
  };
}
function markdown({ name, description, instructions }: Definition) {
  return `---\n${stringify({ name, description })}---\n\n${instructions}\n`;
}
export function parseSkill(value: string | undefined) {
  const doc = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(value ?? '');
  if (!doc?.[1] || !doc[2]) return undefined;
  try {
    const header: unknown = parse(doc[1], { maxAliasCount: 0 });
    if (!header || typeof header !== 'object' || !('name' in header) || !('description' in header))
      return undefined;
    return definition.safeParse({
      name: header.name,
      description: header.description,
      instructions: doc[2],
    }).data;
  } catch {
    return undefined;
  }
}

export async function importSkill(tenantId: string, skill: Definition) {
  if (builtinSkillNames.has(skill.name)) return false;
  return db.transaction(async (tx) => {
    await ensureTenantRow(tx, tenantId);
    const [saved] = await tx
      .insert(skills)
      .values({ ...skill, tenantId, source: 'imported' })
      .onConflictDoNothing()
      .returning({ name: skills.name });
    return Boolean(saved);
  });
}
function skillScope(tenantId: string, name: string) {
  return and(eq(skills.tenantId, tenantId), eq(skills.name, name));
}
function historyScope(tenantId: string, name: string) {
  return and(eq(revisions.tenantId, tenantId), eq(revisions.name, name));
}
async function disabledNames({ tenantId, agentId }: Scope) {
  if (!agentId) return new Set<string>();
  const rows = await db
    .select({ name: disabled.name })
    .from(disabled)
    .where(and(eq(disabled.tenantId, tenantId), eq(disabled.agentId, agentId)));
  return new Set(rows.map(({ name }) => name));
}
function builtinSummaries() {
  return builtinSkills
    .filter(({ name }) => name !== personalWhatsAppSkillName)
    .map(({ name, description }) => ({
      name,
      description,
      available: true,
      source: 'built-in' as const,
    }));
}

export async function listAgentSkills(tenantId: string, agentId: string, offset: number) {
  const [agent] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.tenantId, tenantId), eq(agents.id, agentId)));
  if (!agent) throw new AgentNotFoundError();
  const [rows, hidden, personalWhatsApp] = await Promise.all([
    db
      .select()
      .from(skills)
      .where(eq(skills.tenantId, tenantId))
      .orderBy(skills.name)
      .limit(31)
      .offset(offset),
    disabledNames({ tenantId, agentId }),
    offset === 0 ? pairedPersonalAccount({ tenantId, agentId }) : undefined,
  ]);
  return {
    skills: rows.slice(0, 30).map(({ name, description, available }) => ({
      name,
      description,
      available,
      enabled: !hidden.has(name),
    })),
    builtins:
      offset === 0
        ? builtinSkills
            .filter(({ name }) => name !== personalWhatsAppSkillName || Boolean(personalWhatsApp))
            .map(({ name, description }) => ({ name, description }))
        : [],
    nextOffset: rows.length > 30 ? offset + 30 : null,
  };
}
export function setAgentSkill(tenantId: string, agentId: string, name: string, enabled: boolean) {
  return db.transaction(async (tx) => {
    const [agent] = await tx
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.tenantId, tenantId), eq(agents.id, agentId)))
      .for('key share');
    if (!agent) throw new AgentNotFoundError();
    if (builtinSkillNames.has(name)) return 'builtin';
    const [skill] = await tx
      .select({ name: skills.name })
      .from(skills)
      .where(skillScope(tenantId, name))
      .for('key share');
    if (!skill) return 'missing';
    if (enabled)
      await tx
        .delete(disabled)
        .where(
          and(
            eq(disabled.tenantId, tenantId),
            eq(disabled.agentId, agentId),
            eq(disabled.name, name),
          ),
        );
    else await tx.insert(disabled).values({ tenantId, agentId, name }).onConflictDoNothing();
    return 'saved';
  });
}

/** Return bounded skill metadata for discovery. Load full documents by exact name. */
export async function searchableSkills(scope: Scope, tools: ReadonlySet<string>) {
  const [rows, hidden] = await Promise.all([
    db
      .select({ name: skills.name, description: skills.description })
      .from(skills)
      .where(and(eq(skills.tenantId, scope.tenantId), eq(skills.available, true)))
      .orderBy(skills.name),
    disabledNames(scope),
  ]);
  return [
    ...availableBuiltinSkills(tools),
    ...rows.filter(({ name }) => !hidden.has(name) && !builtinSkillNames.has(name)),
  ];
}

export async function loadActiveSkill(scope: Scope, name: string, tools: ReadonlySet<string>) {
  return (await loadActiveSkills(scope, [name], tools)).get(name);
}

/** Resolve several active skills in batched database queries for conversation context rebuilds. */
export async function loadActiveSkills(
  scope: Scope,
  names: readonly string[],
  tools: ReadonlySet<string>,
) {
  const requested = new Set(names);
  const activeBuiltins = builtinSkills.filter(
    ({ name, tool }) => requested.has(name) && tools.has(tool),
  );
  const storedNames = [...requested].filter((name) => !builtinSkillNames.has(name));
  if (!storedNames.length) return new Map(activeBuiltins.map((skill) => [skill.name, skill]));

  const [rows, hidden] = await Promise.all([
    db
      .select()
      .from(skills)
      .where(
        and(
          eq(skills.tenantId, scope.tenantId),
          inArray(skills.name, storedNames),
          eq(skills.available, true),
        ),
      ),
    disabledNames(scope),
  ]);
  const active = new Map<string, (typeof builtinSkills)[number] | SkillRow>();
  for (const skill of activeBuiltins) active.set(skill.name, skill);
  for (const skill of rows) {
    if (!hidden.has(skill.name)) active.set(skill.name, skill);
  }
  return active;
}

/** Read the current document, an exact revision, or history capped at 100 saved revisions. */
async function readSkillRevision(tenantId: string, name: string, input: SkillAction) {
  const where = skillScope(tenantId, name);
  const history = historyScope(tenantId, name);
  const { action } = input;
  const [row] = await db.select().from(skills).where(where);
  if (!row) return { error: 'Skill not found.' };
  if (action === 'history') {
    const entries = await db
      .select({
        version: revisions.version,
        available: revisions.available,
        updatedAt: revisions.updatedAt,
      })
      .from(revisions)
      .where(and(history, lt(revisions.version, row.version)))
      .orderBy(desc(revisions.version))
      .limit(100);
    return {
      currentVersion: row.version,
      revisions: [
        {
          version: row.version,
          available: row.available,
          updatedAt: row.updatedAt.toISOString(),
        },
        ...entries.map((entry) => ({ ...entry, updatedAt: entry.updatedAt.toISOString() })),
      ],
    };
  }
  if (!input.version || input.version === row.version)
    return { ...describe(row), markdown: markdown(row) };
  const [prior] = await db
    .select()
    .from(revisions)
    .where(and(history, eq(revisions.version, input.version)));
  return prior
    ? { name, available: prior.available, version: prior.version, markdown: markdown(prior) }
    : { error: 'Skill revision not found.' };
}

/**
 * Check the version under the skill row lock. Copy the prior document and
 * advance the current version together so readers always have the snapshot
 * for a committed edit. Restoring an older snapshot also creates a new version.
 */
function mutateVersionedSkill(
  tenantId: string,
  name: string,
  input: SkillAction,
  document?: Definition,
) {
  const where = skillScope(tenantId, name);
  const history = historyScope(tenantId, name);
  const { action } = input;
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(skills).where(where).for('update');
    if (!current) return { error: 'Skill not found.' };
    if (current.version !== input.expectedVersion)
      return { error: 'The skill changed. Read its current version.' };
    if (action === 'delete') {
      await tx.delete(skills).where(where);
      return { deleted: name };
    }
    const patch: Partial<Definition & { available: boolean }> = {};
    if (action === 'edit') {
      if (!document || document.name !== name)
        return { error: 'A valid SKILL.md must keep the existing name.' };
      Object.assign(patch, document);
    }
    if (action === 'set_available') {
      if (input.available === undefined)
        return { error: 'Specify whether the skill should be available.' };
      patch.available = input.available;
    }
    if (action === 'restore') {
      if (!input.version) return { error: 'Specify a revision to restore.' };
      if (input.version === current.version) return describe(current);
      const [prior] = await tx
        .select()
        .from(revisions)
        .where(and(history, eq(revisions.version, input.version)));
      if (!prior) return { error: 'Skill revision not found.' };
      Object.assign(patch, {
        description: prior.description,
        instructions: prior.instructions,
        available: prior.available,
      });
    }
    await tx.insert(revisions).values(current);
    const [saved] = await tx
      .update(skills)
      .set({ ...patch, version: current.version + 1, updatedAt: new Date() })
      .where(where)
      .returning();
    return saved ? describe(saved) : { error: 'Skill not found.' };
  });
}

export async function manageSkill(scope: Scope, input: SkillAction) {
  const { tenantId, agentId } = scope;
  const { action, name } = input;
  const hidden = await disabledNames(scope);
  if (action === 'list') {
    const { offset = 0, limit = 20 } = input;
    const rows = await db
      .select()
      .from(skills)
      .where(eq(skills.tenantId, tenantId))
      .orderBy(skills.name)
      .limit(limit + 1)
      .offset(offset);
    return {
      skills: rows
        .slice(0, limit)
        .filter((row) => !hidden.has(row.name))
        .map(describe),
      builtins: offset === 0 ? builtinSummaries() : [],
      nextOffset: rows.length > limit ? offset + limit : null,
    };
  }

  const document = input.markdown === undefined ? undefined : parseSkill(input.markdown);
  if (action === 'validate')
    return document
      ? { valid: true as const, name: document.name }
      : { error: 'Provide valid SKILL.md front matter and instructions.' };
  if (action === 'create') {
    if (!document) return { error: 'Provide valid SKILL.md front matter and instructions.' };
    if (builtinSkillNames.has(document.name))
      return { error: 'Choose a name distinct from the built-in skills.' };
    return db.transaction(async (tx) => {
      await ensureTenantRow(tx, tenantId);
      const [saved] = await tx
        .insert(skills)
        .values({
          ...document,
          tenantId,
          source: agentId ? 'agent' : 'owner',
          authorAgentId: agentId,
        })
        .onConflictDoNothing()
        .returning();
      return saved ? describe(saved) : { error: 'A skill with this name already exists.' };
    });
  }
  if (!name || hidden.has(name)) return { error: 'Specify an available skill name.' };

  const builtin = builtinSkills.find((skill) => skill.name === name);
  if (builtin && !input.workspaceCopy)
    return action === 'read'
      ? { name, available: true, source: 'built-in' as const, markdown: markdown(builtin) }
      : { error: 'Built-in skills cannot be changed.' };

  if (action === 'read' || action === 'history') return readSkillRevision(tenantId, name, input);
  return mutateVersionedSkill(tenantId, name, input, document);
}
