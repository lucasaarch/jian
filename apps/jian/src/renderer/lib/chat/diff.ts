export interface PatchLine {
  offset: number;
  text: string;
  number?: number;
  kind: 'add' | 'remove' | 'context' | 'note';
}

export interface PatchFile {
  offset: number;
  path: string;
  added: number;
  removed: number;
  hunks: { offset: number; heading: string; lines: PatchLine[] }[];
  metadata: string[];
}

function gitPath(label: string) {
  const path = label.replace(/\t$/, '');
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  return path.slice(1, -1).replace(/(?:\\[0-7]{3})+|\\./g, (sequence) => {
    const bytes = sequence.match(/[0-7]{3}/g);
    if (bytes)
      return new TextDecoder().decode(Uint8Array.from(bytes, (byte) => Number.parseInt(byte, 8)));
    try {
      return JSON.parse(`"${sequence}"`) as string;
    } catch {
      return sequence;
    }
  });
}

/** Parse Git's unified patch format, including a partial patch from the saved tool output. */
export function parsePatch(patch: string): PatchFile[] {
  const files: PatchFile[] = [];
  let file: PatchFile | undefined;
  let hunk: PatchFile['hunks'][number] | undefined;
  let oldLine = 0;
  let newLine = 0;
  for (const [offset, text] of patch.replace(/\r\n/g, '\n').split('\n').entries()) {
    if (text.startsWith('diff --git ')) {
      const header = text.slice(11);
      const separator = header.lastIndexOf(' b/');
      const quoted = / ("b\/.*")$/.exec(header)?.[1];
      const path = quoted
        ? gitPath(quoted).slice(2)
        : separator < 0
          ? header
          : header.slice(separator + 3);
      file = { offset, path, added: 0, removed: 0, hunks: [], metadata: [] };
      files.push(file);
      hunk = undefined;
      continue;
    }
    const range = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (range) {
      if (!file) {
        file = { offset, path: 'Partial diff', added: 0, removed: 0, hunks: [], metadata: [] };
        files.push(file);
      }
      oldLine = Number(range[1]);
      newLine = Number(range[2]);
      hunk = { offset, heading: text, lines: [] };
      file.hunks.push(hunk);
      continue;
    }
    if (!file || !text) continue;
    if (!hunk) {
      if (text.startsWith('+++ ') || text.startsWith('--- ')) {
        const path = gitPath(text.slice(4));
        if (path.startsWith('a/') || path.startsWith('b/')) file.path = path.slice(2);
      } else if (text.startsWith('rename to ')) file.path = gitPath(text.slice(10));
      else if (!/^(index |--- |\+\+\+ )/.test(text)) file.metadata.push(text);
      continue;
    }
    const prefix = text[0];
    if (prefix === '+') {
      file.added++;
      hunk.lines.push({ offset, kind: 'add', number: newLine++, text: text.slice(1) });
    } else if (prefix === '-') {
      file.removed++;
      hunk.lines.push({ offset, kind: 'remove', number: oldLine++, text: text.slice(1) });
    } else if (prefix === ' ') {
      oldLine++;
      hunk.lines.push({ offset, kind: 'context', number: newLine++, text: text.slice(1) });
    } else {
      hunk.lines.push({ offset, kind: 'note', text });
    }
  }
  return files;
}

export function savedGitPatch(name: string, value: unknown): string | undefined {
  if (name !== 'git_diff' || !value || typeof value !== 'object') return;
  if (!('exitCode' in value) || value.exitCode !== 0 || !('output' in value)) return;
  if (typeof value.output === 'string' && /^(diff --git |@@ )/m.test(value.output))
    return value.output;
}
