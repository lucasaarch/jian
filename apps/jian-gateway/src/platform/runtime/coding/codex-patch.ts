const begin = '*** Begin Patch';
const end = '*** End Patch';
const update = '*** Update File: ';
const eof = '*** End of File';

export function isCodexPatch(patch: string) {
  return /^\*\*\* Begin Patch\r?\n/.test(patch.trimStart());
}

export function parseCodexUpdates(patch: string) {
  const lines = patch.trim().split(/\r?\n/);
  if (lines.shift() !== begin || lines.pop() !== end)
    throw new Error('Wrap Codex patches in *** Begin Patch and *** End Patch.');
  const files: { path: string; lines: string[] }[] = [];
  for (const line of lines) {
    if (line.startsWith(update)) {
      files.push({ path: line.slice(update.length), lines: [] });
      continue;
    }
    const file = files.at(-1);
    if (!file || (line.startsWith('*** ') && line !== eof))
      throw new Error(
        'Use *** Update File for Codex patches or a unified Git diff for other changes.',
      );
    file.lines.push(line);
  }
  if (files.length < 1 || files.length > 30)
    throw new Error('Provide a patch for 1–30 text files.');
  return files;
}

function matchLines(
  lines: string[],
  expected: string[],
  from: number,
  path: string,
  atEnd: boolean,
) {
  const last = lines.length - expected.length;
  const start = atEnd ? Math.max(from, last) : from;
  let match = -1;
  for (let index = start; index <= last; index++) {
    if (
      lines[index] !== expected[0] ||
      !expected.every((line, offset) => lines[index + offset] === line)
    )
      continue;
    if (match >= 0)
      throw new Error(
        `Patch context in ${path} matches lines ${match + 1} and ${index + 1}. Include more unchanged lines around the intended match.`,
      );
    match = index;
  }
  if (match < 0)
    throw new Error(`Patch context was not found in ${path}. Reread it before retrying.`);
  return match;
}

export function applyCodexUpdate(content: string, patch: string[], path: string) {
  const newline = content.includes('\r\n') && !/(?<!\r)\n/.test(content) ? '\r\n' : '\n';
  const lines = content.split(newline);
  const trailingNewline = content.endsWith(newline);
  if (trailingNewline) lines.pop();
  const result: string[][] = [];
  let from = 0;
  let before: string[] = [];
  let after: string[] = [];
  let anchor: string | undefined;

  const flush = (atEnd = false) => {
    if (!before.length)
      throw new Error(`Include existing context lines in each Codex patch hunk for ${path}.`);
    const start = anchor === undefined ? from : matchLines(lines, [anchor], from, path, false) + 1;
    const index = matchLines(lines, before, start, path, atEnd);
    result.push(lines.slice(from, index), after);
    from = index + before.length;
    before = [];
    after = [];
    anchor = undefined;
  };

  for (const [index, line] of patch.entries()) {
    if (line === '@@' || line.startsWith('@@ ')) {
      if (index > 0) flush();
      anchor = line.slice(3) || undefined;
    } else if (line === eof && index === patch.length - 1) {
      flush(true);
    } else if (line === '' || line.startsWith(' ')) {
      before.push(line.slice(1));
      after.push(line.slice(1));
    } else if (line.startsWith('-')) {
      before.push(line.slice(1));
    } else if (line.startsWith('+')) {
      after.push(line.slice(1));
    } else {
      throw new Error(
        `Invalid Codex patch line in ${path}. Prefix each hunk line with a space, + or -.`,
      );
    }
  }
  if (patch.at(-1) !== eof) flush();
  result.push(lines.slice(from));
  const updated = result.flat();
  if (trailingNewline && updated.length) updated.push('');
  return updated.join(newline);
}
