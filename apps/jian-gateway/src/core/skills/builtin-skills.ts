import type { SkillLibrary } from '../runtime/skill-library.js';
import { autonomySkill } from './autonomy.js';
import { codingSkill } from './coding.js';
import { communicationsSkill } from './communications.js';
import { inspectorBrowserSkill } from './inspector-browser.js';
import { liveVoiceSkill } from './live-voice.js';
import { memoryKeepingSkill } from './memory-keeping.js';
import { skillCreator } from './skill-creator.js';

export type BuiltinSkill = { name: string; description: string; instructions: string };

export const builtinSkillNames = new Set([
  communicationsSkill.name,
  autonomySkill.name,
  liveVoiceSkill.name,
  inspectorBrowserSkill.name,
  memoryKeepingSkill(false).name,
  skillCreator.name,
  codingSkill(false).name,
]);

export function availableBuiltinSkills(available: {
  communications?: boolean;
  autonomy?: boolean;
  memories: boolean;
  memoryPrograms: boolean;
  workspaceSkills: boolean;
  coding: boolean;
  shell: boolean;
  browser: boolean;
}): BuiltinSkill[] {
  return [
    liveVoiceSkill,
    ...(available.communications ? [communicationsSkill] : []),
    ...(available.autonomy ? [autonomySkill] : []),
    ...(available.browser ? [inspectorBrowserSkill] : []),
    ...(available.memories ? [memoryKeepingSkill(available.memoryPrograms)] : []),
    ...(available.workspaceSkills ? [skillCreator] : []),
    ...(available.coding ? [codingSkill(available.shell)] : []),
  ];
}

export function withBuiltinSkills(
  library: SkillLibrary | undefined,
  skills: readonly BuiltinSkill[],
): SkillLibrary {
  const byName = new Map(skills.map((skill) => [skill.name, skill]));
  return {
    async listSkills(tenantId) {
      const imported = (await library?.listSkills(tenantId)) ?? [];
      return [...skills, ...imported.filter(({ name }) => !byName.has(name))].map(
        ({ name, description }) => ({ name, description }),
      );
    },
    async readSkill(tenantId, name) {
      return byName.get(name)?.instructions ?? library?.readSkill(tenantId, name);
    },
  };
}
