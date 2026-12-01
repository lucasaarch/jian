import type { SkillOriginView, SkillView } from '@jian/protocol';

/** Where on GitHub a skill is. */
export interface SkillSource {
  repo: string;
  path: string | null;
  gitRef: string | null;
}

/** `owner/name`, or a link to a repository, or to a folder or file of one; nothing when it is neither. */
export function sourceOf(typed: string): SkillSource | null {
  const text = typed
    .trim()
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '')
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '');
  const [owner, name, kind, gitRef, ...path] = text.split('/');
  const part = /^[\w.-]+$/;
  if (!owner || !name || !part.test(owner) || !part.test(name)) return null;
  const repo = `${owner}/${name.replace(/\.git$/, '')}`;
  if (!kind) return { repo, path: null, gitRef: null };
  // As a link has it: a folder, or a file, of a branch, a tag or a commit.
  if ((kind !== 'tree' && kind !== 'blob') || !gitRef) return null;
  return { repo, path: path.join('/') || null, gitRef };
}

export const fromGithub = (origin: SkillOriginView): SkillSource | null =>
  origin.kind === 'github'
    ? { repo: origin.repo, path: origin.path || null, gitRef: origin.gitRef }
    : null;

/**
 * A skill as the file it is. The description is one line between quotes, which are taken off as
 * they are put on: nothing in it can be read as another field.
 */
export function markdownOf({
  name,
  description,
  instructions,
  license,
  requiresTools,
}: Pick<SkillView, 'name' | 'description' | 'instructions'> &
  Partial<Pick<SkillView, 'license' | 'requiresTools'>>): string {
  const fields = [`name: ${name}`, `description: "${description.trim().replace(/\s+/g, ' ')}"`];
  if (license) fields.push(`license: ${license}`);
  if (requiresTools?.length) fields.push(`requires-tools: [${requiresTools.join(', ')}]`);
  return `---\n${fields.join('\n')}\n---\n\n${instructions.trim()}\n`;
}
