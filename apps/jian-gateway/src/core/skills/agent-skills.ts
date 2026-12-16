import type { SkillLibrary } from '#gateway/core/runtime/skill-library.js';
import { AgentNotFoundError } from '#gateway/features/agents/profile.js';
import { availableBuiltinSkills, builtinSkillNames } from './builtin-skills.js';
import type { WorkspaceSkillStore, WorkspaceSkills } from './workspace-skills.js';

export interface AgentSkillPreferences {
  disabled(tenantId: string, agentId: string): Promise<ReadonlySet<string> | undefined>;
  setEnabled(tenantId: string, agentId: string, name: string, enabled: boolean): Promise<boolean>;
}

export class AgentSkills {
  constructor(
    private readonly preferences: AgentSkillPreferences,
    private readonly store: WorkspaceSkillStore,
    private readonly hasPersonalWhatsApp?: (tenantId: string, agentId: string) => Promise<boolean>,
  ) {}

  async list(tenantId: string, agentId: string, offset: number, limit: number) {
    const disabled = await this.preferences.disabled(tenantId, agentId);
    if (!disabled) throw new AgentNotFoundError();
    const rows = await this.store.list(tenantId, { offset, limit: limit + 1 });
    const builtins =
      offset === 0
        ? availableBuiltinSkills({
            instructions: true,
            personalWhatsApp: (await this.hasPersonalWhatsApp?.(tenantId, agentId))
              ? { media: true, sendFiles: true }
              : undefined,
            memories: true,
            memoryPrograms: false,
            workspaceSkills: true,
            browser: true,
            coding: true,
            shell: false,
          }).map(({ name, description }) => ({ name, description }))
        : [];
    return {
      skills: rows.slice(0, limit).map(({ name, description, available }) => ({
        name,
        description,
        available,
        enabled: !disabled.has(name),
      })),
      builtins,
      nextOffset: rows.length > limit ? offset + limit : null,
    };
  }

  async setEnabled(tenantId: string, agentId: string, name: string, enabled: boolean) {
    if (builtinSkillNames.has(name)) return 'builtin';
    if (!(await this.store.read(tenantId, name))) return 'missing';
    if (!(await this.preferences.setEnabled(tenantId, agentId, name, enabled))) {
      throw new AgentNotFoundError();
    }
    return 'saved';
  }

  async forRun(tenantId: string, agentId: string) {
    const disabled = await this.preferences.disabled(tenantId, agentId);
    if (!disabled) throw new AgentNotFoundError();
    return {
      library(library: SkillLibrary): SkillLibrary {
        return {
          listSkills: async (tenant) =>
            (await library.listSkills(tenant)).filter(({ name }) => !disabled.has(name)),
          readSkill: async (tenant, name) =>
            disabled.has(name) ? undefined : library.readSkill(tenant, name),
        };
      },
      management(
        manage: ReturnType<WorkspaceSkills['forAgent']>,
      ): ReturnType<WorkspaceSkills['forAgent']> {
        return async (call, signal) => {
          const input =
            call.input && typeof call.input === 'object'
              ? (call.input as Record<string, unknown>)
              : {};
          if (typeof input.name === 'string' && disabled.has(input.name)) {
            return { error: 'This skill is disabled for this agent.' };
          }
          const result = await manage(call, signal);
          if (result && 'skills' in result && result.skills) {
            return { ...result, skills: result.skills.filter(({ name }) => !disabled.has(name)) };
          }
          return result;
        };
      },
    };
  }
}
