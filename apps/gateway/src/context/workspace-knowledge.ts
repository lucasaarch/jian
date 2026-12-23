import type { Memory, Skill } from '@jian/contracts';
import { terms } from './build.js';

const TECHNOLOGIES = {
  react:
    /\b(react|frontend|front|interface|ui|sidebar|toolbar|overlay|dialog|layout|componente|componentes|visual|renderer|css)\b/i,
  node: /\b(node|nodejs|gateway|backend|servidor|api|worker|banco|postgres|runtime|endpoint)\b/i,
  electron:
    /\b(electron|desktop|janela|window|ipc|preload|renderer|zoom|menubar|sidebar|toolbar|statusbar)\b/i,
};

const variants = (technology: string) =>
  technology === 'node' ? ['node', 'nodejs'] : [technology];

export function workspaceTopics(input: string, names: string[], technologies: string[]) {
  if (terms(input).size < 3) return [];
  const stack = Object.entries(TECHNOLOGIES)
    .filter(([name, cue]) => technologies.includes(name) && cue.test(input))
    .map(([name]) => name);
  const projects = [...new Set(names.flatMap((name) => [...terms(name)]))].slice(0, 3);
  return [...projects, ...stack].map((name) => ({
    name,
    words: variants(name),
    stack: stack.includes(name),
  }));
}

type Topic = ReturnType<typeof workspaceTopics>[number];

export function workspaceMemories(memories: Memory[], topics: Topic[], input: string) {
  const request = terms(input);
  const used = new Set<string>();
  return topics.flatMap(({ name, words, stack }) => {
    // Only the subject of the note can stand in for a match in the owner's request.
    // An incidental mention of the stack in the body should not qualify.
    const direct = memories.filter((memory) => {
      const subject = terms(
        `${memory.key} ${memory.title ?? ''} ${memory.aliases?.join(' ') ?? ''}`,
      );
      return words.some((word) => subject.has(word));
    });
    const overlap = (memory: Memory) => {
      const content = terms(memory.content);
      return [...request].filter((word) => content.has(word)).length;
    };
    return direct
      .sort((a, b) => overlap(b) - overlap(a) || b.updatedAt.localeCompare(a.updatedAt))
      .filter((memory) => !used.has(memory.key))
      .slice(0, stack ? 1 : 2)
      .map((memory) => {
        used.add(memory.key);
        return {
          memory,
          reason: stack ? `Workspace stack: ${name}` : `Workspace project: ${name}`,
        };
      });
  });
}

export function workspaceSkills<T extends Pick<Skill, 'name' | 'instructions'>>(
  skills: T[],
  topics: Topic[],
) {
  const byStack = topics.filter((topic) => topic.stack);
  return byStack
    .flatMap(({ words }) => {
      const match = skills.find((skill) => {
        const name = terms(skill.name);
        return words.some((word) => name.has(word));
      });
      return match ? [match] : [];
    })
    .filter((skill, index, all) => all.findIndex(({ name }) => name === skill.name) === index);
}
