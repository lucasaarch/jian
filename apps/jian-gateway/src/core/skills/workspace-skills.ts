import { z } from 'zod';
import type { LlmToolSpec } from '#gateway/core/llm/ports.js';
import type { RuntimeToolCall } from '#gateway/core/runtime/run-progress.js';
import { toolInputSchema } from '#gateway/core/runtime/runtime-tools.js';
import { type BuiltinSkill, builtinSkillNames } from './builtin-skills.js';

export const skillName = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
export const skillDefinition = z.strictObject({
  name: skillName,
  description: z.string().trim().min(1).max(300),
  instructions: z.string().trim().min(1).max(12_000),
});

export type SkillDefinition = z.infer<typeof skillDefinition>;
export type SkillRevision = Omit<SkillDefinition, 'name'> & {
  version: number;
  available: boolean;
  updatedAt: string;
};

export type WorkspaceSkill = SkillDefinition & {
  version: number;
  available: boolean;
  updatedAt: Date;
  origin: Record<string, unknown> | null;
  authorProfileId: string | null;
  writtenBy: 'agent' | null;
};

export type SkillSummary = Omit<WorkspaceSkill, 'instructions'>;

export interface WorkspaceSkillStore {
  list(tenantId: string, options: { offset: number; limit: number }): Promise<SkillSummary[]>;
  read(tenantId: string, name: string): Promise<WorkspaceSkill | undefined>;
  revisions(tenantId: string, name: string): Promise<SkillRevision[]>;
  create(
    tenantId: string,
    agentId: string | null,
    definition: SkillDefinition,
  ): Promise<WorkspaceSkill | undefined>;
  revise(
    tenantId: string,
    name: string,
    expectedVersion: number,
    patch: Partial<Omit<SkillDefinition, 'name'> & { available: boolean }>,
  ): Promise<WorkspaceSkill | undefined>;
  delete(tenantId: string, name: string, expectedVersion: number): Promise<boolean>;
}

export interface SkillDocument {
  parse(markdown: string): unknown;
  format(skill: SkillDefinition): string;
}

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
  name: skillName.optional().describe('Exact skill name for operations on an existing skill.'),
  markdown: z
    .string()
    .max(16_000)
    .optional()
    .describe('Complete SKILL.md for validate, create or edit.'),
  expectedVersion: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Current version from read, required to edit, delete, restore or change availability.',
    ),
  version: z.number().int().positive().optional().describe('Version to read or restore.'),
  available: z.boolean().optional().describe('New availability for set_available.'),
  workspaceCopy: z
    .boolean()
    .optional()
    .describe('Select a stored skill if its name overlaps a built-in skill.'),
  offset: z
    .number()
    .int()
    .min(0)
    .max(1_000_000)
    .optional()
    .describe('Entries to skip when listing.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(30)
    .optional()
    .describe('Maximum entries when listing, defaults to 20.'),
});

export const workspaceSkillsTool: LlmToolSpec = {
  name: 'workspace_skills',
  description:
    'Manage the tenant’s shared skill library. List, read or validate SKILL.md, create, edit, enable, disable, delete, inspect history, or restore a version. Built-in skills are read-only.',
  inputSchema: toolInputSchema(workspaceSkillAction),
};

export class WorkspaceSkills {
  constructor(
    private readonly store: WorkspaceSkillStore,
    private readonly document: SkillDocument,
  ) {}

  forAgent(tenantId: string, agentId: string | null, builtins: readonly BuiltinSkill[]) {
    const byName = new Map(builtins.map((skill) => [skill.name, skill]));
    const unavailable = { error: 'That skill does not exist or is not available in this run.' };
    const stale = {
      error: 'The skill changed or was removed. Read its current version before trying again.',
    };
    const describe = (skill: SkillSummary) => ({
      name: skill.name,
      description: skill.description,
      version: skill.version,
      available: skill.available,
      updatedAt: skill.updatedAt.toISOString(),
      source: skill.origin ? 'imported' : (skill.writtenBy ?? 'owner'),
      authorAgentId: skill.authorProfileId,
    });
    return async (call: Pick<RuntimeToolCall, 'toolName' | 'input'>, signal?: AbortSignal) => {
      if (call.toolName !== workspaceSkillsTool.name) return undefined;
      signal?.throwIfAborted();
      const parsed = workspaceSkillAction.safeParse(call.input);
      if (!parsed.success)
        return { error: 'Provide a valid workspace skill action and arguments.' };
      const { action, name, markdown, version, expectedVersion, available, workspaceCopy } =
        parsed.data;
      if (action === 'list') {
        const limit = parsed.data.limit ?? 20;
        const offset = parsed.data.offset ?? 0;
        const stored = await this.store.list(tenantId, { offset, limit: limit + 1 });
        return {
          builtins:
            offset === 0
              ? builtins.map(({ name, description }) => ({
                  name,
                  description,
                  source: 'built-in',
                  available: true,
                }))
              : [],
          skills: stored.slice(0, limit).map(describe),
          nextOffset: stored.length > limit ? offset + limit : null,
        };
      }
      if (action === 'validate' || action === 'create' || action === 'edit') {
        const definition = skillDefinition.safeParse(markdown && this.document.parse(markdown));
        if (!definition.success) {
          return {
            error:
              'Provide a complete SKILL.md with YAML name and description, followed by Markdown instructions. Names use up to 64 lowercase letters, digits, hyphens or underscores, starting with a letter. Description is at most 300 characters and instructions at most 12,000.',
          };
        }
        if (builtinSkillNames.has(definition.data.name) && !(workspaceCopy && action !== 'create'))
          return { error: 'That name is reserved for a built-in skill.' };
        if (action === 'validate') return { valid: true, name: definition.data.name };
        if (action === 'create') {
          signal?.throwIfAborted();
          const created = await this.store.create(tenantId, agentId, definition.data);
          return created
            ? describe(created)
            : { error: 'That skill already exists. Read it before editing.' };
        }
        if (name !== definition.data.name)
          return { error: 'The frontmatter name must match the existing skill.' };
        if (!expectedVersion) return { error: 'Read the skill and provide its current version.' };
        signal?.throwIfAborted();
        const edited = await this.store.revise(tenantId, name, expectedVersion, {
          description: definition.data.description,
          instructions: definition.data.instructions,
        });
        return edited ? describe(edited) : stale;
      }
      if (!name) return { error: 'Provide the skill name.' };
      if (builtinSkillNames.has(name) && !workspaceCopy) {
        const builtin = byName.get(name);
        return action === 'read' && builtin && version === undefined
          ? { name, source: 'built-in', available: true, markdown: this.document.format(builtin) }
          : {
              error:
                'Built-in skills are read-only and can only be read when available in this run.',
            };
      }
      if (action === 'read' || action === 'history' || action === 'restore') {
        const skill = await this.store.read(tenantId, name);
        if (!skill) return unavailable;
        if (action === 'read' && (version === undefined || version === skill.version))
          return { ...describe(skill), markdown: this.document.format(skill) };
        const history = await this.store.revisions(tenantId, name);
        if (action === 'history') {
          return {
            currentVersion: history[0]?.version ?? skill.version,
            revisions: history.map(({ version, available, updatedAt }) => ({
              version,
              available,
              updatedAt,
            })),
          };
        }
        const revision = history.find((item) => item.version === version);
        if (!revision) return { error: 'That skill version is not available.' };
        if (action === 'read')
          return {
            name,
            version,
            available: revision.available,
            markdown: this.document.format({ name, ...revision }),
          };
        if (!expectedVersion) return { error: 'Read the skill and provide its current version.' };
        signal?.throwIfAborted();
        const restored = await this.store.revise(tenantId, name, expectedVersion, {
          description: revision.description,
          instructions: revision.instructions,
          available: revision.available,
        });
        return restored ? describe(restored) : stale;
      }
      if (!expectedVersion) return { error: 'Read the skill and provide its current version.' };
      signal?.throwIfAborted();
      if (action === 'delete')
        return (await this.store.delete(tenantId, name, expectedVersion))
          ? { deleted: name }
          : stale;
      if (available === undefined) return { error: 'Provide the new availability.' };
      const updated = await this.store.revise(tenantId, name, expectedVersion, { available });
      return updated ? describe(updated) : stale;
    };
  }
}
