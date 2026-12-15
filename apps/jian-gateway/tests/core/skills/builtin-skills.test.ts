import { describe, expect, it } from 'vitest';
import { skillSession } from '../../../src/core/runtime/skill-library.js';
import {
  availableBuiltinSkills,
  withBuiltinSkills,
} from '../../../src/core/skills/builtin-skills.js';

const capabilities = {
  memories: true,
  memoryPrograms: true,
  workspaceSkills: true,
  browser: true,
  coding: true,
  shell: true,
};

describe('built-in skill instructions', () => {
  it.each([
    ['instructions', 'agent-instructions'],
    ['cloudPlugins', 'cloud-plugins'],
    ['files', 'conversation-files'],
  ])('gates discovery and loading of %s', async (flag, name) => {
    for (const enabled of [true, false]) {
      const library = withBuiltinSkills(
        undefined,
        availableBuiltinSkills({ ...capabilities, [flag]: enabled }),
      );
      const session = await skillSession(library, 'workspace');
      const found = await session?.({
        type: 'tool-call',
        toolName: 'search_skills',
        toolCallId: 'search',
        input: { query: name },
      });
      expect(found?.output).toMatchObject({
        matches: enabled ? [{ name }] : [],
      });
      const loaded = await session?.({
        type: 'tool-call',
        toolName: 'load_skill',
        toolCallId: 'load',
        input: { name },
      });
      expect(Boolean(loaded?.isError)).toBe(!enabled);
    }
  });

  it('discovers the WhatsApp skill only with linked-account tools and describes optional media tools only when offered', async () => {
    for (const personalWhatsApp of [
      undefined,
      { media: false, sendFiles: false },
      { media: true, sendFiles: true },
    ]) {
      const library = withBuiltinSkills(
        undefined,
        availableBuiltinSkills({ ...capabilities, personalWhatsApp }),
      );
      const session = await skillSession(library, 'workspace');
      const result = await session?.({
        type: 'tool-call',
        toolName: 'search_skills',
        toolCallId: 'find-whatsapp',
        input: { query: 'personal-whatsapp' },
      });
      expect(result?.output).toMatchObject({
        matches: personalWhatsApp ? [{ name: 'personal-whatsapp' }] : [],
      });
      const loaded = await session?.({
        type: 'tool-call',
        toolName: 'load_skill',
        toolCallId: 'read-whatsapp',
        input: { name: 'personal-whatsapp' },
      });
      expect(Boolean(loaded?.isError)).toBe(!personalWhatsApp);
      if (personalWhatsApp) {
        const instructions = String((loaded?.output as { instructions?: string })?.instructions);
        expect(instructions).toContain('list_unread_personal_whatsapp');
        expect(instructions.includes('read_personal_whatsapp_media')).toBe(personalWhatsApp.media);
        expect(instructions.includes('send_personal_whatsapp_file')).toBe(
          personalWhatsApp.sendFiles,
        );
      }
    }
  });

  it('only exposes enabled capabilities through the skill library', async () => {
    const skills = availableBuiltinSkills({ ...capabilities, browser: false });
    const library = withBuiltinSkills(undefined, skills);
    const names = (await library.listSkills('workspace')).map(({ name }) => name);
    expect(names).toContain('coding');
    expect(names).not.toContain('inspector-browser');
    expect(await library.readSkill('workspace', 'inspector-browser')).toBeFalsy();
    expect(await library.readSkill('workspace', 'coding')).toBeTruthy();
  });

  it('only describes terminal and memory programs when those tools are available', () => {
    const instructions = (options: typeof capabilities, name: string) =>
      availableBuiltinSkills(options).find((entry) => entry.name === name)?.instructions;
    expect(instructions(capabilities, 'coding')).toContain('run_script');
    expect(instructions(capabilities, 'memory-keeping')).toContain('run_memory_program');
    expect(instructions({ ...capabilities, shell: false }, 'coding')).not.toContain('run_script');
    expect(
      instructions({ ...capabilities, memoryPrograms: false }, 'memory-keeping'),
    ).not.toContain('run_memory_program');
  });
});
