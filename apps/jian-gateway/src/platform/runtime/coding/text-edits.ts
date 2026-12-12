import { createHash, randomUUID } from 'node:crypto';
import { chmod, link, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { CodingInput } from '../../../core/runtime/coding-tools.js';
import { type CodingPaths, missing, openText } from './paths.js';

export const digest = (text: string) => createHash('sha256').update(text).digest('hex');

type Change = {
  path: string;
  target: string;
  before?: Awaited<ReturnType<typeof openText>>;
  after: string;
};

function replacements(
  content: string,
  edits: CodingInput<'edit_file'>['files'][number]['replacements'],
  path: string,
) {
  for (const { old, new: replacement, replaceAll } of edits) {
    const start = content.indexOf(old);
    if (start < 0) throw new Error(`Replacement text not found in ${path}.`);
    if (replaceAll) content = content.replaceAll(old, () => replacement);
    else {
      if (content.indexOf(old, start + 1) >= 0)
        throw new Error(`Replacement text is ambiguous in ${path}.`);
      content = content.slice(0, start) + replacement + content.slice(start + old.length);
    }
    if (Buffer.byteLength(content) > 2_000_000)
      throw new Error(`Edited text is too large: ${path}.`);
  }
  return content;
}

async function current(target: string) {
  return openText(target).catch((error) => {
    if (missing(error)) return undefined;
    throw error;
  });
}

async function stage(target: string, content: string, mode?: number) {
  const temporary = join(dirname(target), `.jian-edit-${randomUUID()}`);
  await writeFile(temporary, content, { flag: 'wx', mode: mode ?? 0o666 });
  if (mode !== undefined)
    await chmod(temporary, mode).catch(async (error) => {
      await rm(temporary, { force: true });
      throw error;
    });
  return temporary;
}

export class TextEdits {
  constructor(private readonly files: CodingPaths) {}

  async edit({ files }: CodingInput<'edit_file'>, signal?: AbortSignal) {
    const changes: Change[] = [];
    const seen = new Set<string>();
    for (const { path, expectedDigest, replacements: edits } of files) {
      signal?.throwIfAborted();
      const target = await this.files.resolve(path, 'file');
      if (seen.has(target)) throw new Error(`List each file only once: ${path}.`);
      seen.add(target);
      const before = await openText(target);
      if (digest(before.content) !== expectedDigest)
        throw new Error(`The file changed. Read its current contents: ${path}.`);
      const after = replacements(before.content, edits, path);
      if (after !== before.content) changes.push({ path, target, before, after });
    }
    return this.commit(changes, signal);
  }

  async write({ path, content, expectedDigest }: CodingInput<'write_file'>, signal?: AbortSignal) {
    const target = await this.files.resolve(path, 'file', true);
    const before = await current(target);
    if (before && !expectedDigest) throw new Error('The file exists. Read it before overwriting.');
    if (expectedDigest && (!before || digest(before.content) !== expectedDigest))
      throw new Error('The file changed. Read its current contents before overwriting.');
    signal?.throwIfAborted();
    if (!before) await mkdir(dirname(target), { recursive: true });
    return this.commit([{ path, target, before, after: content }], signal);
  }

  private async commit(changes: Change[], signal?: AbortSignal) {
    const staged = new Map<Change, string>();
    const committed: Change[] = [];
    try {
      for (const change of changes) {
        signal?.throwIfAborted();
        staged.set(change, await stage(change.target, change.after, change.before?.mode));
      }
      for (const [change, temporary] of staged) {
        signal?.throwIfAborted();
        const target = await this.files.resolve(change.path, 'file', !change.before);
        if (target !== change.target || (await current(target))?.content !== change.before?.content)
          throw new Error(`The file changed. Read its current contents: ${change.path}.`);
        if (change.before) await rename(temporary, target);
        else await link(temporary, target);
        committed.push(change);
      }
      return { files: committed.map(({ path, after }) => ({ path, digest: digest(after) })) };
    } catch (error) {
      const unrolled: string[] = [];
      for (const change of committed.reverse()) {
        try {
          const target = await this.files.resolve(change.path, 'file');
          if (target !== change.target) throw new Error('The file moved.');
          if ((await current(target))?.content !== change.after)
            throw new Error('The file changed.');
          if (change.before) {
            const backup = await stage(target, change.before.content, change.before.mode);
            try {
              await rename(backup, target);
            } finally {
              await rm(backup, { force: true });
            }
          } else {
            await rm(target);
          }
        } catch {
          unrolled.push(change.path);
        }
      }
      if (unrolled.length)
        throw new Error(
          `Could not roll back ${unrolled.join(', ')}. Read the current files before retrying.`,
        );
      throw error;
    } finally {
      await Promise.allSettled(
        [...staged.values()].map((temporary) => rm(temporary, { force: true })),
      );
    }
  }
}
