/**
 * Resolve coding paths against the local roots attached to a turn. Reads and
 * writes use workspace-relative paths and reject protected files, symbolic
 * links, and multiply linked files. The process serializes its writes per
 * destination and publishes completed files from the same directory.
 */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  link,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { config } from '#gateway/config.js';
import type { ToolContext } from '#gateway/features/runtime/tools.js';

const blocked =
  /^(?:\.git|\.ssh|\.aws|\.gnupg|\.env(?:\.(?!example$|sample$|template$).*)?|\.npmrc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|.+\.(?:pem|key|pfx|p12))$/i;
const maxFileBytes = 2_000_000;
const textDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const writes = new Map<string, Promise<void>>();
export const digest = (data: string | Uint8Array) =>
  createHash('sha256').update(data).digest('hex');
export class WorkspaceError extends Error {}

function privateName(name: string) {
  return (
    blocked.test(name) ||
    /\.jian-[a-f0-9-]{36}$/i.test(name) ||
    /[. ]$/.test(name) ||
    (process.platform === 'win32' && /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name))
  );
}
function parts(path: string) {
  if (
    isAbsolute(path) ||
    /[\\:]/.test(path) ||
    [...path].some((character) => character.charCodeAt(0) < 32)
  )
    throw new WorkspaceError('Use a workspace-relative path with forward slashes.');
  const entries = path.split('/').filter((name) => name && name !== '.');
  if (entries.some((name) => name === '..' || privateName(name)))
    throw new WorkspaceError('That path is outside the workspace or is protected.');
  return entries;
}

export async function workspaceRoots(context: ToolContext) {
  if (config.TENANCY_MODE !== 'local' || context.tenantId !== 'local')
    throw new WorkspaceError('Local files are unavailable on this gateway.');
  const selection = context.sources;
  if (selection?.kind === 'repositories')
    throw new WorkspaceError('Use a connected repository tool for repository sources.');
  if (selection?.kind === 'folders' && config.JIAN_LOCAL_ACCESS_TOKEN) {
    return Promise.all(
      selection.folders.map(async (folder) => {
        if (!isAbsolute(folder)) throw new WorkspaceError('Select an absolute project directory.');
        const actual = await realpath(folder);
        if (actual === parse(actual).root || !(await lstat(actual)).isDirectory())
          throw new WorkspaceError('Select a project directory.');
        return actual;
      }),
    );
  }

  if (config.JIAN_LOCAL_ACCESS_TOKEN) {
    // With no selected project, the authenticated local gateway uses Jian's account home.
    return [await realpath(homedir())];
  }

  // Keep the private scratch workspace when local workspace access is not enabled.
  const root = resolve(dirname(config.DATABASE_DIR), 'workspace');
  await mkdir(root, { recursive: true, mode: 0o700 });
  return [await realpath(root)];
}

export async function workspacePath(
  context: ToolContext,
  path: string,
  rootIndex = 1,
  kind: 'file' | 'directory' = 'file',
  create = false,
) {
  const root = (await workspaceRoots(context))[rootIndex - 1];
  if (!root) throw new WorkspaceError('Choose an available workspace root.');
  const entries = parts(path);
  if (!entries.length && kind === 'file') throw new WorkspaceError('Provide a file path.');
  let target = root;
  for (const [index, entry] of entries.entries()) {
    context.signal.throwIfAborted();
    target = join(target, entry);
    const final = index === entries.length - 1;
    const stat = await lstat(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' && final && create && kind === 'file') return undefined;
      throw error;
    });
    if (!stat) continue;
    if (final && kind === 'file' ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory()) {
      throw new WorkspaceError('Symbolic links and special files are unavailable.');
    }
  }
  return target;
}

export async function readWorkspaceText(path: string) {
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = await file.stat();
    const { size, nlink } = stat;
    if (!stat.isFile() || size > maxFileBytes || nlink !== 1)
      throw new WorkspaceError('The file must be regular text up to 2 MB.');
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const result = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!result.bytesRead) break;
      offset += result.bytesRead;
    }
    if (offset !== size) throw new WorkspaceError('The file changed while it was being read.');
    const text = textDecoder.decode(bytes.subarray(0, offset));
    if (text.includes('\0')) throw new WorkspaceError('Binary files are unavailable.');
    return text;
  } finally {
    await file.close();
  }
}

/**
 * Create exclusively, or replace only the version read by the caller. A
 * same-directory staging file keeps cancellation from publishing partial bytes.
 * Jian writers in this process share the queue. External editors do not hold
 * that lock, so the digest is checked immediately before replacement.
 */
export function writeWorkspaceText(
  path: string,
  content: string,
  signal: AbortSignal,
  expectedDigest?: string,
) {
  if (Buffer.byteLength(content) > maxFileBytes || content.includes('\0'))
    throw new WorkspaceError('Use text up to 2 MB.');
  return writeWorkspaceFile(path, content, signal, expectedDigest);
}

/** Save an attachment under a new filename without overwriting workspace content. */
export function writeWorkspaceAttachment(path: string, content: Uint8Array, signal: AbortSignal) {
  return writeWorkspaceFile(path, content, signal);
}

function writeWorkspaceFile(
  path: string,
  content: string | Uint8Array,
  signal: AbortSignal,
  expectedDigest?: string,
) {
  // Coalesce normal case and Unicode aliases on platforms that commonly use
  // case-insensitive volumes. The actual write always uses the original path.
  const key = process.platform === 'linux' ? path : path.normalize('NFD').toLowerCase();
  const pending = writes.get(key) ?? Promise.resolve();
  const write = pending.then(() => publishFile(path, content, signal, expectedDigest));
  const settled = write.then(
    () => {},
    () => {},
  );
  writes.set(key, settled);
  return write.finally(() => {
    if (writes.get(key) === settled) writes.delete(key);
  });
}

async function publishFile(
  path: string,
  content: string | Uint8Array,
  signal: AbortSignal,
  expectedDigest: string | undefined,
) {
  signal.throwIfAborted();

  const temporary = join(dirname(path), `.${basename(path)}.jian-${randomUUID()}`);
  try {
    const mode = expectedDigest ? (await lstat(path)).mode & 0o777 : 0o600;
    await writeFile(temporary, content, { flag: 'wx', mode, signal });
    if (expectedDigest) {
      if (digest(await readWorkspaceText(path)) !== expectedDigest)
        throw new WorkspaceError('The file changed. Read it again before writing.');
      signal.throwIfAborted();
      await rename(temporary, path);
    } else {
      signal.throwIfAborted();
      // link fails if a concurrent writer created the destination first.
      await link(temporary, path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'EEXIST') throw new WorkspaceError('The file already exists.');
        throw error;
      });
    }
    return digest(content);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function listWorkspaceDirectory(path: string) {
  return (await readdir(path, { withFileTypes: true }))
    .filter((entry) => !privateName(entry.name) && !entry.isSymbolicLink())
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function* walkWorkspace(
  path: string,
  signal: AbortSignal,
  budget = { count: 2000 },
  depth = 0,
): AsyncGenerator<string> {
  if (depth > 20) return;
  for (const entry of await listWorkspaceDirectory(path)) {
    signal.throwIfAborted();
    if (--budget.count < 0) return;
    const child = join(path, entry.name);
    if (entry.isFile()) yield child;
    else if (
      entry.isDirectory() &&
      !['node_modules', 'dist', 'build', '.venv'].includes(entry.name)
    ) {
      yield* walkWorkspace(child, signal, budget, depth + 1);
    }
  }
}
