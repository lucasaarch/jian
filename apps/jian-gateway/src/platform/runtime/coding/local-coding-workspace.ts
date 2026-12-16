import { readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, parse } from 'node:path';
import type { CodingInput, CodingWorkspace } from '#gateway/core/runtime/coding-tools.js';
import { isCodexPatch } from './codex-patch.js';
import { CodingProcesses, runCommand } from './commands.js';
import { CodingPaths, openText, pathParts, privateName, searchExclusions } from './paths.js';
import { findFiles, searchFiles } from './search.js';
import { digest, TextEdits } from './text-edits.js';

const maxReadChars = 20_000;

export class LocalCodingWorkspace implements CodingWorkspace {
  private readonly paths: CodingPaths;
  private readonly text: TextEdits;
  private readonly jobs: CodingProcesses;
  private pendingEdit: Promise<unknown> = Promise.resolve();

  constructor(
    root: string,
    shell: boolean,
    private readonly allowProjectFolders = false,
    jobs?: CodingProcesses,
    private readonly serializeEdit?: <T>(
      operation: () => Promise<T>,
      signal?: AbortSignal,
    ) => Promise<T>,
  ) {
    this.paths = new CodingPaths(root, Boolean(jobs));
    this.text = new TextEdits(this.paths);
    this.jobs = jobs ?? new CodingProcesses();
    this.shellEnabled = shell;
  }
  private readonly shellEnabled: boolean;

  async verifyProjectFolder(folder: string): Promise<string> {
    if (!this.allowProjectFolders || !isAbsolute(folder))
      throw new Error('Folder selection is unavailable.');
    const root = await realpath(folder);
    if (parse(root).root === root || !(await stat(root)).isDirectory())
      throw new Error('Select a project directory.');
    return root;
  }

  forConversation(scope: string): CodingWorkspace;
  forConversation(
    scope: string,
    folders: readonly string[] | string | undefined,
  ): CodingWorkspace | undefined;
  forConversation(scope: string, input?: readonly string[] | string): CodingWorkspace | undefined {
    const folders = typeof input === 'string' ? [input] : input;
    if (folders?.length) {
      if (!this.allowProjectFolders) return undefined;
      const roots = folders.map((folder) =>
        new LocalCodingWorkspace(
          folder,
          this.shellEnabled,
          false,
          this.jobs,
          this.withEdit.bind(this),
        ).forConversation(scope),
      );
      const first = roots[0];
      if (!first || roots.length === 1) return first;
      return {
        ...first,
        roots,
        coding_workspace: async () => ({
          directories: await Promise.all(
            roots.map(async (workspace, index) => {
              try {
                const { root } = await workspace.coding_workspace({});
                return { index: index + 1, path: root };
              } catch {
                return { index: index + 1, unavailable: true };
              }
            }),
          ),
          paths: 'relative to the directory selected by rootIndex',
          shell: this.shellEnabled,
        }),
      };
    }
    return {
      coding_workspace: this.coding_workspace.bind(this),
      list_directory: this.list_directory.bind(this),
      find_files: this.find_files.bind(this),
      search_files: this.search_files.bind(this),
      read_file: this.read_file.bind(this),
      edit_file: this.edit_file.bind(this),
      write_file: this.write_file.bind(this),
      saveAttachment: (path, data, signal) =>
        this.withEdit(async () => {
          const file = await this.paths.resolve(path, 'file', true);
          // Never replace an existing workspace file or follow a final symlink.
          await writeFile(file, data, { flag: 'wx', mode: 0o600, signal });
        }, signal),
      apply_patch: this.apply_patch.bind(this),
      git_status: this.git_status.bind(this),
      git_diff: this.git_diff.bind(this),
      processes: this.shellEnabled
        ? this.jobs.forConversation(scope, (path) => this.paths.resolve(path, 'directory'))
        : undefined,
    };
  }

  close() {
    return this.jobs.close();
  }

  async coding_workspace() {
    return { root: await this.paths.root(), paths: 'workspace-relative', shell: this.shellEnabled };
  }

  async list_directory({ path, offset = 0, limit = 80 }: CodingInput<'list_directory'>) {
    const directory = await this.paths.resolve(path, 'directory');
    const entries = (await readdir(directory, { withFileTypes: true }))
      .filter(({ name }) => !privateName(name))
      .sort((a, b) => a.name.localeCompare(b.name));
    return {
      entries: entries.slice(offset, offset + limit).map((entry) => ({
        name: entry.name,
        kind: entry.isSymbolicLink()
          ? 'symlink'
          : entry.isDirectory()
            ? 'directory'
            : entry.isFile()
              ? 'file'
              : 'other',
      })),
      nextOffset: offset + limit < entries.length ? offset + limit : null,
    };
  }

  find_files(input: CodingInput<'find_files'>, signal?: AbortSignal) {
    return findFiles(this.paths, input, signal);
  }

  search_files(input: CodingInput<'search_files'>, signal?: AbortSignal) {
    return searchFiles(this.paths, input, signal);
  }

  async read_file(
    { paths, digestOnly, offset = 1, column = 1, limit = 160 }: CodingInput<'read_file'>,
    signal?: AbortSignal,
  ) {
    const files = [];
    let remaining = maxReadChars;
    for (const [index, path] of paths.entries()) {
      signal?.throwIfAborted();
      try {
        const { content } = await openText(await this.paths.resolve(path, 'file'));
        const hash = digest(content);
        if (digestOnly) {
          files.push({ path, digest: hash });
          continue;
        }
        const lines = content === '' ? [] : content.split(/\r?\n/);
        if (lines.at(-1) === '') lines.pop();
        const budget = Math.floor(remaining / (paths.length - index));
        const selected = [];
        let used = 0;
        let at = offset - 1;
        let nextColumn = 1;
        for (; at < Math.min(lines.length, offset + limit - 1); at++) {
          const line = lines[at] ?? '';
          const start = at === offset - 1 ? column - 1 : 0;
          const rest = line.slice(start);
          const room = budget - used - 32;
          if (room <= 0) break;
          if (rest.length > room && selected.length) break;
          let end = Math.min(rest.length, room);
          // Avoid splitting a Unicode surrogate pair between tool responses.
          if (rest.charCodeAt(end) >= 0xdc00 && rest.charCodeAt(end) <= 0xdfff) end--;
          const text = rest.slice(0, end);
          selected.push({
            line: at + 1,
            text,
            ...(start > 0 ? { column: start + 1 } : {}),
          });
          used += text.length + 32;
          if (text.length < rest.length) {
            nextColumn = start + text.length + 1;
            break;
          }
        }
        remaining -= used;
        files.push({
          path,
          digest: hash,
          totalLines: lines.length,
          lines: selected,
          nextOffset: at < lines.length ? at + 1 : null,
          ...(nextColumn > 1 ? { nextColumn } : {}),
        });
      } catch (error) {
        files.push({
          path,
          error: error instanceof Error ? error.message : 'Could not read the file.',
        });
      }
    }
    return { files };
  }

  edit_file(input: CodingInput<'edit_file'>, signal?: AbortSignal) {
    return this.withEdit(() => this.text.edit(input, signal), signal);
  }

  write_file(input: CodingInput<'write_file'>, signal?: AbortSignal) {
    return this.withEdit(() => this.text.write(input, signal), signal);
  }

  apply_patch({ patch, checkOnly = false }: CodingInput<'apply_patch'>, signal?: AbortSignal) {
    return this.withEdit(async () => {
      if (isCodexPatch(patch)) return this.text.codexPatch(patch, checkOnly, signal);
      if (
        /^(?:GIT binary patch|Binary files |(?:rename|copy) (?:from|to) |(?:old|new) mode |(?:new|deleted) file mode (?!100(?:644|755)$))/m.test(
          patch,
        )
      )
        throw new Error(
          'Only additions, edits, and deletions of regular text files are supported.',
        );
      const root = await this.paths.root();
      const options = {
        signal,
        input: patch,
        timeoutMs: 10_000,
        gitCeiling: dirname(root),
        cwd: root,
      };
      const stats = await this.git(['apply', '--numstat', '-z', '-'], options).catch((error) => {
        signal?.throwIfAborted();
        throw new Error(
          `Provide a valid unified Git diff or a Codex update patch. ${error.message}`,
        );
      });
      if (stats.truncated) throw new Error('The patch has too many files.');
      const targets = stats.stdout.split('\0').filter(Boolean);
      if (!targets.length || targets.length > 30)
        throw new Error('Provide a unified diff for 1–30 text files.');
      const paths: string[] = [];
      for (const target of targets) {
        const record = /^(\d+)\t(\d+)\t([^\t\r\n]+)$/.exec(target);
        if (!record?.[3]) throw new Error('Could not verify a patch path.');
        await this.paths.resolve(record[3], 'file', true);
        paths.push(record[3]);
      }
      await this.git(['apply', '--check', '--whitespace=nowarn', '-'], options);
      if (!checkOnly) await this.git(['apply', '--whitespace=nowarn', '-'], options);
      return { files: paths, applied: !checkOnly };
    }, signal);
  }

  async git_status({ path }: CodingInput<'git_status'>, signal?: AbortSignal) {
    const result = await this.git(
      ['status', '--short', '--branch', '--untracked-files=normal', '--', '.', ...privatePathspecs],
      {
        cwd: await this.paths.resolve(path, 'directory'),
        signal,
        timeoutMs: 10_000,
        gitCeiling: dirname(await this.paths.root()),
      },
    );
    return { status: result.stdout, truncated: result.truncated };
  }

  async git_diff({ path, file, staged }: CodingInput<'git_diff'>, signal?: AbortSignal) {
    if (file) pathParts(file);
    const result = await this.git(
      [
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        ...(staged ? ['--cached'] : []),
        '--',
        file ? `:(literal)${file}` : '.',
        ...privatePathspecs,
      ],
      {
        cwd: await this.paths.resolve(path, 'directory'),
        signal,
        timeoutMs: 10_000,
        gitCeiling: dirname(await this.paths.root()),
      },
    );
    return { diff: result.stdout, truncated: result.truncated };
  }

  private async git(args: string[], options: Parameters<typeof runCommand>[2]) {
    const result = await runCommand(
      'git',
      ['--no-pager', '-c', 'core.fsmonitor=false', ...args],
      options,
    );
    if (result.exitCode !== 0)
      throw new Error(result.stderr.trim().slice(-1_500) || 'The Git command failed.');
    return result;
  }

  private withEdit<T>(operation: () => Promise<T>, signal?: AbortSignal) {
    if (this.serializeEdit) return this.serializeEdit(operation, signal);
    // Serialize writes on this host so that competing turns cannot interleave batches.
    const task = this.pendingEdit.then(() => {
      signal?.throwIfAborted();
      return operation();
    });
    this.pendingEdit = task.catch(() => {});
    return task;
  }
}

const privatePathspecs = searchExclusions.flatMap((glob) => [
  `:(exclude,glob,icase,top)**/${glob.slice(1)}`,
  `:(exclude,glob,icase,top)**/${glob.slice(1)}/**`,
]);
