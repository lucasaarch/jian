import type { SkillOriginView, SkillView } from '@jian/protocol';

/** Where a skill is: a git repository on any host, a place in it, and which ref. */
export interface SkillSource {
  url: string;
  path: string | null;
  reference: string | null;
}

/** Whether `typed` is an `https://` repository address with no login in it. */
export function isRepositoryUrl(typed: string): boolean {
  try {
    const url = new URL(typed.trim());
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

export const fromGit = (origin: SkillOriginView): SkillSource | null =>
  origin.kind === 'git'
    ? { url: origin.url, path: origin.path || null, reference: origin.reference }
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
