import type { SkillLibrary } from '#gateway/core/runtime/skill-library.js';
import { agentInstructionsSkill } from './agent-instructions.js';
import { autonomySkill } from './autonomy.js';
import { cloudPluginsSkill } from './cloud-plugins.js';
import { codingSkill } from './coding.js';
import { communicationsSkill } from './communications.js';
import { conversationFilesSkill } from './conversation-files.js';
import { inspectorBrowserSkill } from './inspector-browser.js';
import { liveVoiceSkill } from './live-voice.js';
import { memoryKeepingSkill } from './memory-keeping.js';
import { personalWhatsAppSkill, personalWhatsAppSkillName } from './personal-whatsapp.js';
import { skillCreator } from './skill-creator.js';

export type BuiltinSkill = { name: string; description: string; instructions: string };

export const builtinSkillNames = new Set([
  agentInstructionsSkill.name,
  communicationsSkill.name,
  personalWhatsAppSkillName,
  conversationFilesSkill(false).name,
  autonomySkill.name,
  liveVoiceSkill.name,
  inspectorBrowserSkill.name,
  memoryKeepingSkill(false).name,
  skillCreator.name,
  codingSkill(false).name,
  cloudPluginsSkill.name,
]);

export function availableBuiltinSkills(available: {
  instructions?: boolean;
  cloudPlugins?: boolean;
  communications?: boolean;
  personalWhatsApp?: { media: boolean; sendFiles: boolean };
  files?: boolean;
  download?: boolean;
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
    ...(available.files ? [conversationFilesSkill(Boolean(available.download))] : []),
    ...(available.cloudPlugins ? [cloudPluginsSkill] : []),
    ...(available.instructions ? [agentInstructionsSkill] : []),
    ...(available.communications ? [communicationsSkill] : []),
    ...(available.personalWhatsApp ? [personalWhatsAppSkill(available.personalWhatsApp)] : []),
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
