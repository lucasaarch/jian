import type { CodeDiff } from '@jian/contracts';
import { structuredPatch } from 'diff';

/**
 * What one write changed in a file, line by line, for the owner to read in the conversation:
 * the hunks a `git diff` would show, each line numbered on the old side, the new side or both.
 *
 * It is for reading, never for applying: it is cut at a size a person reads, and the agent never
 * sees it, so its size costs no context.
 */

/** Lines of unchanged text around each change, as git shows by default. */
const CONTEXT = 3;
/** Diff lines kept for one write; past this the diff says it was cut. */
export const MAX_DIFF_LINES = 400;
/** Stop before comparisons become expensive: beyond this many edits we cannot show the full diff. */
const MAX_EDIT_LENGTH = MAX_DIFF_LINES * 2;
/** Bound the synchronous comparison even when the inputs are within the byte limit. */
const DIFF_TIMEOUT_MS = 100;
/** A line longer than this is shown cut: a minified bundle would be one enormous row. */
const LINE_CHARS = 500;
/** Lines of one file handed over to read beside its diff. */
const MAX_FILE_LINES = 100_000;
/** Bytes of text kept across all lines of one diff. */
const MAX_DIFF_BYTES = 200_000;
/** A file larger than this is not diffed at all: the comparison would cost more than it shows. */
const MAX_COMPARED_BYTES = 1_000_000;
export const MAX_LARGE_DIFF_BYTES = 4_000_000;

const languages: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  css: 'css',
  scss: 'scss',
  html: 'xml',
  xml: 'xml',
  svg: 'xml',
  md: 'markdown',
  py: 'python',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  rb: 'ruby',
  php: 'php',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  yaml: 'yaml',
  sql: 'sql',
  swift: 'swift',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
};

const clipped = (line: string) =>
  line.length > LINE_CHARS ? `${line.slice(0, LINE_CHARS)} …` : line;

/**
 * A file line by line, read the way a diff of it is: Windows endings as lines, long lines cut the
 * same, so a line reads the same in both. Undefined past what is worth handing over.
 */
export function fileLines(text: string): string[] | undefined {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  // A last newline ends the last line; it does not start another.
  if (lines.at(-1) === '') lines.pop();
  return lines.length > MAX_FILE_LINES ? undefined : lines.map(clipped);
}

const languageOf = (path: string) => languages[path.split('.').pop()?.toLowerCase() ?? ''];

/**
 * The line a hunk sits under, the way git's default finds it: the nearest line above it that
 * starts in the first column with a letter, `_` or `$` — a function, a class, a section.
 */
function headerOf(lines: string[], before: number): string | undefined {
  for (let index = before - 1; index >= 0; index -= 1) {
    const line = lines[index] ?? '';

    if (/^[A-Za-z_$]/.test(line)) return line.trimEnd().slice(0, 120);
  }

  return undefined;
}

/**
 * The change from `before` to `after` in the file at `path`. `before` is undefined for a file
 * that did not exist. Line endings are compared as lines, so a Windows file diffs as it reads.
 */
export function fileDiff(
  path: string,
  before: string | undefined,
  after: string,
  maxComparedBytes = MAX_COMPARED_BYTES,
): CodeDiff | undefined {
  const old = (before ?? '').replace(/\r\n/g, '\n');
  const next = after.replace(/\r\n/g, '\n');

  if (old === next) return undefined;
  if (Buffer.byteLength(old) + Buffer.byteLength(next) > maxComparedBytes) return undefined;

  const patch = structuredPatch(path, path, old, next, '', '', {
    context: CONTEXT,
    maxEditLength: MAX_EDIT_LENGTH,
    timeout: DIFF_TIMEOUT_MS,
  });
  if (!patch) return undefined;
  const oldLines = old.split('\n');

  return boundedDiff(
    path,
    patch.hunks.map((hunk) => ({
      ...hunk,
      header: before === undefined ? undefined : headerOf(oldLines, hunk.oldStart - 1),
    })),
    before === undefined,
  );
}

type RawHunk = {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header?: string;
  /** Unified diff lines, each led by ' ', '+' or '-'. */
  lines: string[];
};

/** The hunks numbered line by line and cut to the size a person reads. */
function boundedDiff(path: string, raw: RawHunk[], created: boolean): CodeDiff {
  let additions = 0;
  let deletions = 0;
  let kept = 0;
  let bytes = 0;
  let truncated = false;
  const hunks: CodeDiff['hunks'] = [];

  for (const hunk of raw) {
    let oldNo = hunk.oldStart;
    let newNo = hunk.newStart;
    const lines: CodeDiff['hunks'][number]['lines'] = [];

    for (const line of hunk.lines) {
      const mark = line[0];
      // "\ No newline at end of file" says nothing a reader of the lines needs.
      if (mark !== ' ' && mark !== '+' && mark !== '-') continue;
      if (mark === '+') additions += 1;
      if (mark === '-') deletions += 1;

      const text = clipped(line.slice(1));
      const fits = kept < MAX_DIFF_LINES && bytes + text.length <= MAX_DIFF_BYTES;

      if (fits) {
        lines.push(
          mark === '+'
            ? { kind: 'add', new: newNo, text }
            : mark === '-'
              ? { kind: 'del', old: oldNo, text }
              : { kind: 'context', old: oldNo, new: newNo, text },
        );
        kept += 1;
        bytes += text.length;
      } else {
        truncated = true;
      }

      if (mark !== '+') oldNo += 1;
      if (mark !== '-') newNo += 1;
    }

    if (lines.length) {
      hunks.push({
        oldStart: hunk.oldStart,
        oldLines: hunk.oldLines,
        newStart: hunk.newStart,
        newLines: hunk.newLines,
        ...(hunk.header ? { header: hunk.header.slice(0, 120) } : {}),
        lines,
      });
    }
  }

  const language = languageOf(path);

  return {
    path,
    ...(language ? { language } : {}),
    additions,
    deletions,
    ...(created ? { created: true } : {}),
    hunks,
    ...(truncated ? { truncated: true } : {}),
  };
}

/** `@@ -12,7 +12,9 @@ function name`: a count left out means one line. */
const HUNK_HEAD = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/**
 * The patch GitHub gives for one file of a pull request (hunks only, no file header) in the same
 * shape as a write's diff. Undefined when it holds no hunk to show.
 */
export function patchDiff(path: string, patch: string, created = false): CodeDiff | undefined {
  const hunks: RawHunk[] = [];

  for (const line of patch.replace(/\r\n/g, '\n').split('\n')) {
    const head = HUNK_HEAD.exec(line);

    if (head) {
      hunks.push({
        oldStart: Number(head[1]),
        oldLines: head[2] === undefined ? 1 : Number(head[2]),
        newStart: Number(head[3]),
        newLines: head[4] === undefined ? 1 : Number(head[4]),
        ...(head[5] ? { header: head[5].trimEnd() } : {}),
        lines: [],
      });
    } else {
      hunks.at(-1)?.lines.push(line);
    }
  }

  const diff = boundedDiff(path, hunks, created);

  return diff.hunks.length ? diff : undefined;
}

/** The tools whose result carries a diff. Anything else named `diff` is the tool's own data. */
const WRITERS = new Set(['edit_file', 'write_file']);

/** A file write's result without its diff, and the diff on its own. */
export function splitDiff(toolName: string, output: unknown): { output: unknown; diff?: CodeDiff } {
  if (!WRITERS.has(toolName) || !output || typeof output !== 'object' || !('diff' in output)) {
    return { output };
  }

  const { diff, ...rest } = output as { diff?: CodeDiff };

  return { output: rest, ...(diff ? { diff } : {}) };
}
