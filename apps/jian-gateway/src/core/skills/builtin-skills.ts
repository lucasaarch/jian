import type { SkillLibrary } from '../runtime/skill-library.js';
import { liveVoiceSkill } from './live-voice.js';
import { memoryKeepingSkill } from './memory-keeping.js';

export function withBuiltinSkills(
  library: SkillLibrary | undefined,
  available: { memories: boolean; memoryPrograms: boolean },
): SkillLibrary {
  const skills = [
    liveVoiceSkill,
    ...(available.memories ? [memoryKeepingSkill(available.memoryPrograms)] : []),
  ];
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
