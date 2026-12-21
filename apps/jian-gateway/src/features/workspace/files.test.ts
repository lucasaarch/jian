import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { listWorkspaceDirectory, walkWorkspace } from './files.js';

test('workspace traversal reports when its file budget hides later entries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jian-workspace-'));
  try {
    await writeFile(join(root, 'a.ts'), 'const a = 1;');
    await writeFile(join(root, 'b.ts'), 'const b = 1;');
    const files: string[] = [];
    let truncated = false;
    for await (const file of walkWorkspace(
      root,
      new AbortController().signal,
      { count: 1 },
      0,
      undefined,
      () => {
        truncated = true;
      },
    ))
      files.push(file);

    assert.equal(files.length, 1);
    assert.equal(truncated, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('workspace traversal lists but does not follow symbolic links', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jian-workspace-'));
  try {
    const target = join(root, 'target.ts');
    const linkPath = join(root, 'linked.ts');
    await writeFile(target, 'const target = 1;');
    await symlink(target, linkPath);

    const entries = await listWorkspaceDirectory(root);
    assert.equal(entries.find(({ name }) => name === 'linked.ts')?.isSymbolicLink(), true);
    const files: string[] = [];
    const skipped: string[] = [];
    for await (const file of walkWorkspace(
      root,
      new AbortController().signal,
      undefined,
      0,
      undefined,
      undefined,
      (path) => skipped.push(path),
    ))
      files.push(file);

    assert.deepEqual(files, [target]);
    assert.deepEqual(skipped, [linkPath]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
