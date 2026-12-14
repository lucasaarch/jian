import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

export const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

const blocked =
  /^(?:\.git|\.ssh|\.aws|\.gnupg|\.env(?:\.(?!example$|sample$|template$).*)?|\.npmrc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|.+\.(?:pem|key|pfx|p12))$/i;
export const privateName = (part: string) => blocked.test(part);
export const searchExclusions = [
  '!.git',
  '!.ssh',
  '!.aws',
  '!.gnupg',
  '!.env',
  '!.env.*',
  '!.npmrc',
  '!.netrc',
  '!id_rsa*',
  '!id_dsa*',
  '!id_ecdsa*',
  '!id_ed25519*',
  '!*.pem',
  '!*.key',
  '!*.pfx',
  '!*.p12',
  '!node_modules',
];

export function pathParts(path: string) {
  if (
    isAbsolute(path) ||
    /[\\:]/.test(path) ||
    [...path].some((character) => character.charCodeAt(0) < 32)
  )
    throw new Error('Provide a workspace-relative path with forward slashes.');
  const parts = path.split('/').filter((part) => part && part !== '.');
  if (
    parts.some(
      (part) =>
        part === '..' ||
        privateName(part) ||
        /[. ]$/.test(part) ||
        (process.platform === 'win32' &&
          /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part)),
    )
  )
    throw new Error('That path is outside the workspace or in a protected location.');
  return parts;
}

export class CodingPaths {
  constructor(
    private readonly configuredRoot: string,
    private readonly mustExist = false,
  ) {}

  async root() {
    const root = resolve(this.configuredRoot);
    if (!this.mustExist) {
      await mkdir(root, { recursive: true, mode: 0o700 });
      return realpath(root);
    }
    if ((await realpath(root)) !== root || !(await lstat(root)).isDirectory())
      throw new Error('The selected project directory is no longer available.');
    return root;
  }

  async resolve(path = '.', kind: 'file' | 'directory', allowMissing = false) {
    const root = await this.root();
    const parts = pathParts(path);
    let current = root;
    for (const [index, part] of parts.entries()) {
      current = join(current, part);
      const entry = await lstat(current).catch((error) => {
        if (allowMissing && missing(error)) return undefined;
        if (missing(error)) throw new Error(`Path does not exist: ${path}`);
        throw error;
      });
      if (!entry) return join(current, ...parts.slice(index + 1));
      if (entry.isSymbolicLink()) throw new Error(`Symbolic links are not followed: ${path}`);
      const file = kind === 'file' && index === parts.length - 1;
      if (file ? !entry.isFile() || entry.nlink !== 1 : !entry.isDirectory())
        throw new Error(`Expected a regular ${file ? 'file' : 'directory'}: ${path}`);
    }
    if (!parts.length && kind === 'file') throw new Error('Provide a file path.');
    return current;
  }
}

const maxTextBytes = 2_000_000;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export async function openText(file: string) {
  const opened = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await opened.stat();
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Expected a regular file.');
    if (stat.size > maxTextBytes) throw new Error('This file exceeds the 2 MB text limit.');
    const buffer = Buffer.alloc(stat.size + 1);
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const read = await opened.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
      if (read.bytesRead === 0) break;
      bytesRead += read.bytesRead;
    }
    const after = await opened.stat();
    if (bytesRead !== stat.size || after.mtimeMs !== stat.mtimeMs || after.size !== stat.size)
      throw new Error('The file changed during the read. Try again.');
    const bytes = buffer.subarray(0, bytesRead);
    if (bytes.includes(0)) throw new Error('This file is not UTF-8 text.');
    try {
      return { content: decoder.decode(bytes), mode: stat.mode & 0o777 };
    } catch {
      throw new Error('This file is not UTF-8 text.');
    }
  } finally {
    await opened.close();
  }
}
