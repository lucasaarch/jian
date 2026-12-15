import { z } from 'zod';
import { type RuntimeTool, toolInputSchema } from './runtime-tools.js';

const path = z.string().min(1).max(1_024).describe('Path relative to the coding workspace.');
const directory = path.optional().describe('Directory relative to the workspace, defaults to ".".');
const count = (max: number) => z.number().int().min(1).max(max).optional();
const digest = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .describe('SHA-256 digest returned by read_file.');
const text = z.string().max(128_000);
const timeout = count(120_000).describe('Timeout in milliseconds.');
const replacements = z
  .array(
    z.strictObject({
      old: z.string().min(1).max(64_000),
      new: text,
      line: count(2_000_000).describe(
        'Optional 1-based line where old must start. Within a file, replacements run in order, so target later lines first if the line count changes.',
      ),
      replaceAll: z.boolean().optional(),
    }),
  )
  .min(1)
  .max(30);
const lineEdits = z
  .array(
    z.strictObject({
      startLine: z
        .number()
        .int()
        .min(1)
        .max(2_000_001)
        .describe('First line in the original read_file result.'),
      deleteCount: z
        .number()
        .int()
        .min(0)
        .max(2_000_000)
        .describe('Number of original lines to replace. Use 0 to insert before startLine.'),
      newText: text
        .optional()
        .describe('Replacement lines separated by newlines. Omit to delete the range.'),
    }),
  )
  .min(1)
  .max(30)
  .describe(
    'Edit non-overlapping ranges. Every range uses line numbers from the same original file read.',
  );

const inputs = {
  coding_workspace: z.strictObject({}),
  list_directory: z.strictObject({
    path: directory,
    limit: count(200),
    offset: z.number().int().min(0).max(100_000).optional(),
  }),
  find_files: z.strictObject({
    path: directory,
    glob: z.string().min(1).max(250),
    limit: count(150),
  }),
  search_files: z.strictObject({
    path: directory,
    pattern: z.string().min(1).max(500),
    glob: z.string().min(1).max(250).optional(),
    regex: z.boolean().optional(),
    ignoreCase: z.boolean().optional(),
    contextLines: z.number().int().min(0).max(5).optional(),
    output: z.enum(['content', 'files', 'count']).optional(),
    limit: count(150),
  }),
  read_file: z.strictObject({
    paths: z.array(path).min(1).max(30),
    digestOnly: z
      .boolean()
      .optional()
      .describe('Return only each path and digest for a bulk edit.'),
    offset: z
      .number()
      .int()
      .min(1)
      .max(1_000_000)
      .optional()
      .describe('First line to read, from 1.'),
    column: count(2_000_000).describe(
      'First column of the starting line. Use nextColumn after a long line.',
    ),
    limit: count(400).describe('Maximum lines per file.'),
  }),
  edit_file: z.strictObject({
    files: z
      .array(
        z.strictObject({
          path,
          expectedDigest: digest,
          lineEdits: lineEdits.optional(),
          replacements: replacements.optional(),
        }),
      )
      .min(1)
      .max(30),
    sharedReplacements: replacements
      .optional()
      .describe(
        'Apply the same exact replacements to all listed files. Supply only path and expectedDigest in each file.',
      ),
  }),
  write_file: z.strictObject({
    path,
    content: text,
    expectedDigest: digest
      .optional()
      .describe('For overwrites, use the digest for this path. Omit for new files.'),
  }),
  apply_patch: z.strictObject({
    patch: z.string().min(1).max(128_000),
    checkOnly: z.boolean().optional(),
  }),
  git_status: z.strictObject({ path: directory }),
  git_diff: z.strictObject({
    path: directory,
    file: path.optional(),
    staged: z.boolean().optional(),
  }),
  shell: z.strictObject({
    command: z.string().min(1).max(12_000),
    cwd: directory,
    timeoutMs: timeout,
    background: z.boolean().optional(),
  }),
  run_script: z.strictObject({
    language: z.enum(['sh', 'python', 'node']),
    script: z.string().min(1).max(16_000),
    cwd: directory,
    timeoutMs: timeout,
  }),
  process_output: z.strictObject({
    job: z.string().uuid(),
    waitMs: z.number().int().min(0).max(120_000).optional(),
    tailBytes: count(12_000),
  }),
  stop_process: z.strictObject({ job: z.string().uuid() }),
};

type CodingName = keyof typeof inputs;
export type CodingInput<T extends CodingName> = z.infer<(typeof inputs)[T]>;
type CodingOperation<T extends CodingName> = (
  input: CodingInput<T>,
  signal?: AbortSignal,
) => Promise<Record<string, unknown>>;

export type CodingWorkspace = {
  [K in Exclude<
    CodingName,
    'shell' | 'run_script' | 'process_output' | 'stop_process'
  >]: CodingOperation<K>;
} & {
  roots?: readonly CodingWorkspace[];
  saveAttachment?(path: string, data: Uint8Array, signal?: AbortSignal): Promise<void>;
  processes?: {
    [K in 'shell' | 'run_script' | 'process_output' | 'stop_process']: CodingOperation<K>;
  };
};

const descriptions: Record<CodingName, string> = {
  coding_workspace: 'Inspect the root and capabilities of the local coding workspace.',
  list_directory:
    'List directory entries with kind and pagination. Symlinks are identified and are not followed.',
  find_files: 'Find files by glob within the workspace.',
  search_files:
    'Search UTF-8 files with line numbers. Search literal text by default or use regex. Filter by glob, request surrounding lines, a file list, or match counts.',
  read_file:
    'Read numbered lines from UTF-8 files. Returns each path and digest, with a continuation when more text remains. Use digestOnly for bulk edits when you already know the exact text to replace.',
  edit_file:
    'Edit up to 30 files using lineEdits for numbered ranges, replacements for exact text, or sharedReplacements once for the whole batch. Supply the digest for each path from read_file. All edits are checked before any file is changed.',
  write_file:
    'Create a UTF-8 file and its parent directories. To replace an existing file provide the SHA-256 digest from read_file.',
  apply_patch:
    'Check or apply text changes under the workspace root. Use a unified Git diff to add, change, or delete files, or a Codex patch with *** Begin Patch, *** Update File, and *** End Patch to edit existing files. Use checkOnly for a dry run.',
  git_status: 'Read the Git working tree and staged status, including untracked files.',
  git_diff:
    'Read a Git diff of unstaged or staged changes. Optionally filter by file and directory.',
  shell:
    'Run a shell command in the workspace. Set background to return a job ID for process_output or stop_process.',
  run_script:
    'Run an inline shell, Python, or Node.js script in the workspace and return its output.',
  process_output:
    'Get status and the tail of a background job. Optionally wait in milliseconds before returning.',
  stop_process: 'Stop a background job started by this conversation.',
};

export function codingTools(workspace: CodingWorkspace, signal?: AbortSignal): RuntimeTool[] {
  function bind<T extends CodingName>(
    name: T,
    execute: CodingOperation<T>,
    perRoot?: (selected: CodingWorkspace) => CodingOperation<T> | undefined,
  ): RuntimeTool {
    const roots = perRoot ? workspace.roots : undefined;
    const rootIndex = z
      .number()
      .int()
      .min(1)
      .max(roots?.length ?? 1)
      .describe('Directory number returned by coding_workspace.');
    const inputSchema = roots ? inputs[name].extend({ rootIndex }) : inputs[name];
    return {
      spec: { name, description: descriptions[name], inputSchema: toolInputSchema(inputSchema) },
      async execute(input) {
        const parsed = inputSchema.safeParse(input);
        if (!parsed.success)
          return {
            error: roots
              ? 'Provide valid arguments and a rootIndex from coding_workspace.'
              : 'Provide valid arguments for this coding tool.',
          };
        signal?.throwIfAborted();
        try {
          if (roots) {
            const { rootIndex: index, ...args } = parsed.data as { rootIndex: number } & Record<
              string,
              unknown
            >;
            const selected = roots[index - 1];
            const operation = selected && perRoot?.(selected);
            if (!operation)
              return { error: 'This operation is unavailable in the selected directory.' };
            return await operation(args as CodingInput<T>, signal);
          }
          return await execute(parsed.data as CodingInput<T>, signal);
        } catch (error) {
          signal?.throwIfAborted();
          return { error: error instanceof Error ? error.message : 'The coding operation failed.' };
        }
      },
    };
  }

  const processes = workspace.processes;
  return [
    bind('coding_workspace', workspace.coding_workspace.bind(workspace)),
    bind('list_directory', workspace.list_directory.bind(workspace), (root) =>
      root.list_directory.bind(root),
    ),
    bind('find_files', workspace.find_files.bind(workspace), (root) => root.find_files.bind(root)),
    bind('search_files', workspace.search_files.bind(workspace), (root) =>
      root.search_files.bind(root),
    ),
    bind('read_file', workspace.read_file.bind(workspace), (root) => root.read_file.bind(root)),
    bind('edit_file', workspace.edit_file.bind(workspace), (root) => root.edit_file.bind(root)),
    bind('write_file', workspace.write_file.bind(workspace), (root) => root.write_file.bind(root)),
    bind('apply_patch', workspace.apply_patch.bind(workspace), (root) =>
      root.apply_patch.bind(root),
    ),
    bind('git_status', workspace.git_status.bind(workspace), (root) => root.git_status.bind(root)),
    bind('git_diff', workspace.git_diff.bind(workspace), (root) => root.git_diff.bind(root)),
    ...(processes
      ? [
          bind('shell', processes.shell, (root) => root.processes?.shell),
          bind('run_script', processes.run_script, (root) => root.processes?.run_script),
          bind('process_output', processes.process_output),
          bind('stop_process', processes.stop_process),
        ]
      : []),
  ];
}
