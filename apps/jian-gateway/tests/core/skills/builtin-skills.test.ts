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
  it('loads each built-in as a structured Markdown document', async () => {
    const skills = availableBuiltinSkills(capabilities);
    const library = withBuiltinSkills(undefined, skills);
    const rows = await library.listSkills('workspace');
    expect(rows.map(({ name }) => name)).toEqual([
      'live-voice',
      'inspector-browser',
      'memory-keeping',
      'skill-creator',
      'coding',
    ]);
    for (const { name, description } of rows) {
      const instructions = await library.readSkill('workspace', name);
      expect(description).not.toBe('');
      expect(instructions).toMatch(/^# \S/);
      expect(instructions?.match(/^## \S/gm)?.length).toBeGreaterThanOrEqual(3);
      expect(instructions?.length).toBeLessThan(12_001);
    }
  });

  it('only describes terminal and memory programs when those tools are available', () => {
    const instructions = (options: typeof capabilities, name: string) =>
      availableBuiltinSkills(options).find((entry) => entry.name === name)?.instructions;
    expect(instructions(capabilities, 'coding')).toContain('`run_script`');
    expect(instructions(capabilities, 'memory-keeping')).toContain('`run_memory_program`');
    expect(instructions({ ...capabilities, shell: false }, 'coding')).not.toContain('`run_script`');
    expect(
      instructions({ ...capabilities, memoryPrograms: false }, 'memory-keeping'),
    ).not.toContain('`run_memory_program`');
  });
});
