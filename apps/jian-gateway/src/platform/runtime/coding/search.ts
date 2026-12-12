import { glob } from 'node:fs/promises';
import { matchesGlob } from 'node:path';
import type { CodingInput } from '../../../core/runtime/coding-tools.js';
import { runCommand } from './commands.js';
import { type CodingPaths, openText, pathParts, privateName, searchExclusions } from './paths.js';

const maxCandidates = 2_000;
const commonArgs = [
  '--no-config',
  '--hidden',
  '--no-follow',
  '--no-require-git',
  ...searchExclusions.flatMap((item) => ['--glob', item]),
];

function allowed(path: string) {
  return path.split(/[\\/]/).every((part) => !privateName(part) && part !== 'node_modules');
}

async function candidates(cwd: string, pattern: string, signal?: AbortSignal) {
  const result = await runCommand('rg', ['--files', '--null', ...commonArgs, '--glob', pattern], {
    cwd,
    signal,
    timeoutMs: 10_000,
    maxBytes: 256_000,
  });
  if (!result.unavailable) {
    if (result.exitCode !== 0 && result.exitCode !== 1)
      throw new Error(result.stderr || 'File discovery did not finish.');
    // The first record can be partial when the bounded command buffer retains the tail.
    const paths = result.stdout
      .split('\0')
      .slice(result.truncated ? 1 : 0, -1)
      .filter(allowed);
    return { paths, truncated: result.truncated };
  }
  const found: string[] = [];
  let visited = 0;
  for await (const file of glob('**/*', { cwd, exclude: (name) => !allowed(name) })) {
    signal?.throwIfAborted();
    if (++visited > maxCandidates) return { paths: found, truncated: true };
    if (
      matchesGlob(file, pattern) ||
      (!pattern.includes('/') && matchesGlob(file.split(/[\\/]/).at(-1) ?? '', pattern))
    )
      found.push(file);
  }
  return { paths: found, truncated: false };
}

export async function findFiles(
  files: CodingPaths,
  input: CodingInput<'find_files'>,
  signal?: AbortSignal,
) {
  const cwd = await files.resolve(input.path, 'directory');
  const limit = input.limit ?? 80;
  const prefix = pathParts(input.path ?? '.').join('/');
  const found = await candidates(cwd, input.glob, signal);
  const paths: string[] = [];
  for (const path of found.paths.sort()) {
    signal?.throwIfAborted();
    const relative = [prefix, path.replaceAll('\\', '/')].filter(Boolean).join('/');
    const valid = await files.resolve(relative, 'file').catch(() => undefined);
    if (!valid) continue;
    paths.push(relative);
    if (paths.length > limit) break;
  }
  return { paths: paths.slice(0, limit), truncated: found.truncated || paths.length > limit };
}

type Match = { path: string; line: number; text: string; context?: true };
type RgRecord = {
  type?: unknown;
  data?: { path?: { text?: unknown }; line_number?: unknown; lines?: { text?: unknown } };
};
function matchFrom(line: string): Match | undefined {
  try {
    const record = JSON.parse(line) as RgRecord;
    if (record.type !== 'match' && record.type !== 'context') return undefined;
    const { path, line_number: number, lines } = record.data ?? {};
    if (
      typeof path?.text !== 'string' ||
      typeof number !== 'number' ||
      typeof lines?.text !== 'string'
    )
      return undefined;
    return {
      path: path.text.replace(/^\.\//, '').replaceAll('\\', '/'),
      line: number,
      text: lines.text.replace(/\r?\n$/, '').slice(0, 500),
      ...(record.type === 'context' ? { context: true } : {}),
    };
  } catch {
    return undefined;
  }
}

function formatMatches(
  matches: Match[],
  output: CodingInput<'search_files'>['output'],
  truncated: boolean,
) {
  if (!output || output === 'content') return { matches, truncated };
  const counts = new Map<string, number>();
  for (const match of matches)
    if (!match.context) counts.set(match.path, (counts.get(match.path) ?? 0) + 1);
  return output === 'files'
    ? { paths: [...counts.keys()], truncated }
    : { files: [...counts].map(([path, matches]) => ({ path, matches })), truncated };
}

export async function searchFiles(
  files: CodingPaths,
  input: CodingInput<'search_files'>,
  signal?: AbortSignal,
) {
  const cwd = await files.resolve(input.path, 'directory');
  const prefix = pathParts(input.path ?? '.').join('/');
  const limit = input.limit ?? 60;
  const context = input.output && input.output !== 'content' ? 0 : (input.contextLines ?? 0);
  const result = await runCommand(
    'rg',
    [
      ...commonArgs,
      '--json',
      '--max-columns',
      '5000',
      '--max-filesize',
      '2M',
      '--context',
      String(context),
      '--max-count',
      String(limit + 1),
      ...(input.regex ? [] : ['--fixed-strings']),
      ...(input.ignoreCase ? ['--ignore-case'] : []),
      ...(input.glob ? ['--glob', input.glob] : []),
      '-e',
      input.pattern,
      '.',
    ],
    { cwd, signal, timeoutMs: 10_000, maxBytes: 128_000 },
  );
  if (result.unavailable) {
    if (input.regex)
      throw new Error('Regular expression search requires ripgrep. Literal search is available.');
    return searchLiteral(files, cwd, prefix, input, limit, context, signal);
  }
  if (result.exitCode !== 0 && result.exitCode !== 1 && !result.timedOut)
    throw new Error(result.stderr || 'The search failed.');
  const matches: Match[] = [];
  const readable = new Map<string, boolean>();
  let hitCount = 0;
  for (const row of result.stdout.split('\n')) {
    const match = matchFrom(row);
    if (!match || !allowed(match.path)) continue;
    match.path = [prefix, match.path].filter(Boolean).join('/');
    if (!readable.has(match.path)) {
      readable.set(
        match.path,
        Boolean(await files.resolve(match.path, 'file').catch(() => undefined)),
      );
    }
    if (!readable.get(match.path)) continue;
    if (!match.context && ++hitCount > limit) break;
    matches.push(match);
    if (matches.length >= 200) break;
  }
  return formatMatches(
    matches,
    input.output,
    result.truncated || result.timedOut || hitCount > limit || matches.length === 200,
  );
}

async function searchLiteral(
  files: CodingPaths,
  cwd: string,
  prefix: string,
  input: CodingInput<'search_files'>,
  limit: number,
  context: number,
  signal?: AbortSignal,
) {
  const found = await candidates(cwd, input.glob ?? '**/*', signal);
  const matches: Match[] = [];
  const needle = input.ignoreCase ? input.pattern.toLowerCase() : input.pattern;
  let hitCount = 0;
  let readBytes = 0;
  for (const file of found.paths) {
    signal?.throwIfAborted();
    const path = [prefix, file.replaceAll('\\', '/')].filter(Boolean).join('/');
    const location = await files.resolve(path, 'file').catch(() => undefined);
    const data = location && (await openText(location).catch(() => undefined));
    if (!data) continue;
    readBytes += Buffer.byteLength(data.content);
    if (readBytes > 8_000_000) return formatMatches(matches, input.output, true);
    const lines = data.content.split(/\r?\n/);
    const hits: number[] = [];
    for (const [index, line] of lines.entries()) {
      if ((input.ignoreCase ? line.toLowerCase() : line).includes(needle)) {
        hits.push(index);
        if (++hitCount > limit) break;
      }
    }
    const selected = new Map<number, boolean>();
    for (const line of hits.slice(0, hits.length - (hitCount > limit ? 1 : 0))) {
      for (
        let index = Math.max(0, line - context);
        index <= Math.min(lines.length - 1, line + context);
        index++
      )
        if (index === line || !selected.has(index)) selected.set(index, index === line);
    }
    for (const [index, hit] of [...selected].sort(([a], [b]) => a - b)) {
      matches.push({
        path,
        line: index + 1,
        text: (lines[index] ?? '').slice(0, 500),
        ...(!hit ? { context: true } : {}),
      });
      if (matches.length === 200) return formatMatches(matches, input.output, true);
    }
    if (hitCount > limit) return formatMatches(matches, input.output, true);
  }
  return formatMatches(matches, input.output, found.truncated);
}
