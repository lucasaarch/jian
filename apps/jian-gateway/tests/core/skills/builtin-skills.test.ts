import { describe, expect, it } from 'vitest';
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
