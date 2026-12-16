import { parse, stringify } from 'yaml';
import type { SkillDocument } from '#gateway/core/skills/workspace-skills.js';

export const skillDocument: SkillDocument = {
  parse(markdown) {
    const document = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(markdown);
    if (!document?.[1] || !document[2]?.trim()) return undefined;
    try {
      const header = parse(document[1], { maxAliasCount: 0 });
      if (!header || typeof header !== 'object') return undefined;
      return {
        name: header.name,
        description: header.description,
        instructions: document[2].trim(),
      };
    } catch {
      return undefined;
    }
  },
  format({ name, description, instructions }) {
    return `---\n${stringify({ name, description })}---\n\n${instructions}\n`;
  },
};
