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
      replaceAll: z.boolean().optional(),
    }),
  )
  .min(1)
  .max(30);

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
    paths: z.array(path).min(1).max(8),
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
      .array(z.strictObject({ path, expectedDigest: digest, replacements }))
      .min(1)
      .max(12),
  }),
  write_file: z.strictObject({ path, content: text, expectedDigest: digest.optional() }),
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
    'Read numbered lines from one or more UTF-8 files. Returns a SHA-256 digest and a continuation line when more text remains.',
  edit_file:
    'Apply exact replacements across files. A replacement must be unique unless replaceAll is true. Supply each file digest from read_file. All replacements are checked before any file is changed.',
  write_file:
    'Create a UTF-8 file and its parent directories. To replace an existing file provide the SHA-256 digest from read_file.',
  apply_patch:
    'Check or apply a unified Git diff under the workspace root. Supports adding, changing and deleting text files. Use checkOnly for a dry run.',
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
  function bind<T extends CodingName>(name: T, execute: CodingOperation<T>): RuntimeTool {
    return {
      spec: { name, description: descriptions[name], inputSchema: toolInputSchema(inputs[name]) },
      async execute(input) {
        const parsed = inputs[name].safeParse(input);
        if (!parsed.success) return { error: 'Provide valid arguments for this coding tool.' };
        signal?.throwIfAborted();
        try {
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
    bind('list_directory', workspace.list_directory.bind(workspace)),
    bind('find_files', workspace.find_files.bind(workspace)),
    bind('search_files', workspace.search_files.bind(workspace)),
    bind('read_file', workspace.read_file.bind(workspace)),
    bind('edit_file', workspace.edit_file.bind(workspace)),
    bind('write_file', workspace.write_file.bind(workspace)),
    bind('apply_patch', workspace.apply_patch.bind(workspace)),
    bind('git_status', workspace.git_status.bind(workspace)),
    bind('git_diff', workspace.git_diff.bind(workspace)),
    ...(processes
      ? [
          bind('shell', processes.shell),
          bind('run_script', processes.run_script),
          bind('process_output', processes.process_output),
          bind('stop_process', processes.stop_process),
        ]
      : []),
  ];
}
