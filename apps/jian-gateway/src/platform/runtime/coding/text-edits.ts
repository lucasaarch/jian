import { createHash, randomUUID } from 'node:crypto';
import { chmod, link, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { CodingInput } from '../../../core/runtime/coding-tools.js';
import { applyCodexUpdate, parseCodexUpdates } from './codex-patch.js';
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
  edits: NonNullable<CodingInput<'edit_file'>['files'][number]['replacements']>,
  path: string,
) {
  for (const { old, new: replacement, line, replaceAll } of edits) {
    if (line !== undefined && replaceAll)
      throw new Error(`Use either line or replaceAll for a replacement in ${path}.`);
    let from = 0;
    for (let currentLine = 1; line !== undefined && currentLine < line; currentLine++) {
      const newline = content.indexOf('\n', from);
      if (newline < 0) throw new Error(`Line ${line} is not present in ${path}. Reread the file.`);
      from = newline + 1;
    }
    const newline = line === undefined ? -1 : content.indexOf('\n', from);
    const until = newline < 0 ? content.length : newline;
    const start = content.indexOf(old, from);
    if (start < 0 || start > until) {
      const exact = line === undefined ? -1 : content.indexOf(old);
      if (exact >= 0 && content.indexOf(old, exact + 1) === -1) {
        const actualLine = content.slice(0, exact).split('\n').length;
        throw new Error(
          `Replacement starts on line ${actualLine} in ${path}, not line ${line}. Use that line if it is the intended match.`,
        );
      }
      throw new Error(
        `Replacement text not found ${line === undefined ? '' : `on line ${line} `}in ${path}. Reread the relevant lines and copy their exact text.`,
      );
    }
    if (replaceAll) content = content.replaceAll(old, () => replacement);
    else {
      const another = content.indexOf(old, start + 1);
      if (another >= 0 && another <= until)
        throw new Error(
          `Replacement text is ambiguous in ${path}. Specify line from read_file, include unique neighboring lines in old and new, or use replaceAll if every match should change.`,
        );
      content = content.slice(0, start) + replacement + content.slice(start + old.length);
    }
    if (Buffer.byteLength(content) > 2_000_000)
      throw new Error(`Edited text is too large: ${path}.`);
  }
  return content;
}

function replaceLines(
  content: string,
  edits: NonNullable<CodingInput<'edit_file'>['files'][number]['lineEdits']>,
  path: string,
) {
  const lines = content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const newline = content.includes('\r\n') && !/(?<!\r)\n/.test(content) ? '\r\n' : '\n';
  const endsInNewline = content.endsWith('\n');
  const output: string[] = [];
  let cursor = 0;
  let previousStart = -1;
  for (const { startLine, deleteCount, newText } of edits.toSorted(
    (a, b) => a.startLine - b.startLine,
  )) {
    const start = startLine - 1;
    const end = start + deleteCount;
    if (end > lines.length)
      throw new Error(
        `Line range starting at ${startLine} is outside ${path}. The file has ${lines.length} lines.`,
      );
    if (start < cursor || start === previousStart)
      throw new Error(
        `Line edits overlap at line ${startLine} in ${path}. Combine overlapping ranges into one edit.`,
      );
    output.push(lines.slice(cursor, start).join(''));
    if (newText !== undefined) {
      if (start === lines.length && output.findLast(Boolean)?.endsWith('\n') === false)
        output.push(newline);
      output.push(newText.replace(/\r?\n/g, newline));
      if (!newText.endsWith('\n') && (end < lines.length || endsInNewline || newText === ''))
        output.push(newline);
    }
    previousStart = start;
    cursor = end;
  }
  output.push(lines.slice(cursor).join(''));
  return output.join('');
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

  async edit({ files, sharedReplacements }: CodingInput<'edit_file'>, signal?: AbortSignal) {
    const changes: Change[] = [];
    const seen = new Set<string>();
    for (const { path, expectedDigest, replacements: edits, lineEdits } of files) {
      signal?.throwIfAborted();
      if (
        Number(Boolean(edits)) +
          Number(Boolean(lineEdits)) +
          Number(Boolean(sharedReplacements)) !==
        1
      )
        throw new Error(
          `Choose one edit method for ${path}: lineEdits, replacements, or sharedReplacements for the entire batch.`,
        );
      const target = await this.files.resolve(path, 'file');
      if (seen.has(target)) throw new Error(`List each file only once: ${path}.`);
      seen.add(target);
      const before = await openText(target);
      if (digest(before.content) !== expectedDigest)
        throw new Error(`The file changed. Read its current contents: ${path}.`);
      const after = lineEdits
        ? replaceLines(before.content, lineEdits, path)
        : replacements(before.content, edits ?? sharedReplacements ?? [], path);
      if (Buffer.byteLength(after) > 2_000_000)
        throw new Error(`Edited text is too large: ${path}.`);
      if (after !== before.content) changes.push({ path, target, before, after });
    }
    return this.commit(changes, signal);
  }

  async write({ path, content, expectedDigest }: CodingInput<'write_file'>, signal?: AbortSignal) {
    const target = await this.files.resolve(path, 'file', true);
    const before = await current(target);
    if (before && !expectedDigest)
      throw new Error(
        `The file exists: ${path}. Read this path and use its digest before overwriting.`,
      );
    if (expectedDigest && !before)
      throw new Error(`The file does not exist: ${path}. To create it, omit expectedDigest.`);
    if (before && digest(before.content) !== expectedDigest)
      throw new Error(
        `The file changed. Reread ${path} and use the digest for that path before overwriting.`,
      );
    signal?.throwIfAborted();
    if (!before) await mkdir(dirname(target), { recursive: true });
    return this.commit([{ path, target, before, after: content }], signal);
  }

  async codexPatch(patch: string, checkOnly: boolean, signal?: AbortSignal) {
    const changes: Change[] = [];
    const seen = new Set<string>();
    for (const { path, lines } of parseCodexUpdates(patch)) {
      signal?.throwIfAborted();
      const target = await this.files.resolve(path, 'file');
      if (seen.has(target)) throw new Error(`List each file only once: ${path}.`);
      seen.add(target);
      const before = await openText(target);
      const after = applyCodexUpdate(before.content, lines, path);
      if (Buffer.byteLength(after) > 2_000_000)
        throw new Error(`Edited text is too large: ${path}.`);
      changes.push({ path, target, before, after });
    }
    if (!checkOnly) await this.commit(changes, signal);
    return { files: changes.map(({ path }) => path), applied: !checkOnly };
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
