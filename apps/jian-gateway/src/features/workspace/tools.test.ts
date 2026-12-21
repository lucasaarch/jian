import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ToolExecutionContext } from '#gateway/features/runtime/tools.js';

process.env.JIAN_LOCAL_ACCESS_TOKEN ??= 'workspace-test-token-000000000000000000';
const { workspaceTools } = await import('./tools.js');

function context(root: string) {
  return {
    tenantId: 'local',
    agentId: 'test-agent',
    conversationId: 'test-conversation',
    signal: new AbortController().signal,
    sources: { kind: 'folders', folders: [root] },
    runId: 'test-run',
    ownerId: 'test-owner',
    toolId: 'test-tool',
  } as ToolExecutionContext;
}

async function callTool(root: string, name: string, input: unknown) {
  const tool = workspaceTools(context(root)).find(({ spec }) => spec.name === name);
  assert.ok(tool, `${name} should be available`);
  const invocation = tool.prepare(input);
  assert.ok('execute' in invocation, `${name} should prepare successfully`);
  return invocation.execute(context(root));
}

test('search reports unreadable files and symbolic links instead of implying complete coverage', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jian-workspace-tools-'));
  try {
    await writeFile(join(root, 'binary.dat'), Buffer.from([0, 1, 2]));
    const linked = join(root, 'linked.txt');
    try {
      await symlink(join(root, 'binary.dat'), linked);
    } catch (error) {
      if (process.platform !== 'win32') throw error;
    }

    const result = (await callTool(root, 'search_files', {
      path: '.',
      pattern: 'not-present',
    })) as {
      matches: unknown[];
      truncated: boolean;
      skippedCount: number;
      skippedFiles: Array<{ path: string; reason: string }>;
    };
    assert.deepEqual(result.matches, []);
    assert.equal(result.truncated, true);
    assert.ok(result.skippedCount >= 1);
    assert.ok(result.skippedFiles.some(({ path }) => path === 'binary.dat'));
    if (process.platform !== 'win32')
      assert.ok(result.skippedFiles.some(({ path }) => path === 'linked.txt'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('read_file identifies an offset past EOF and git_diff resolves file relative to its checkout path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jian-workspace-git-'));
  const checkout = join(root, 'OhApi');
  try {
    await mkdir(checkout);
    execFileSync('git', ['init', '-q'], { cwd: checkout });
    execFileSync('git', ['config', 'user.email', 'workspace-test@example.invalid'], {
      cwd: checkout,
    });
    execFileSync('git', ['config', 'user.name', 'Workspace Test'], { cwd: checkout });
    await writeFile(join(checkout, '.env.example'), 'SETTING=one');
    execFileSync('git', ['add', '.env.example'], { cwd: checkout });
    execFileSync('git', ['commit', '-qm', 'Add example configuration'], { cwd: checkout });
    await writeFile(join(checkout, '.env.example'), 'SETTING=two');
    await writeFile(join(checkout, 'long.txt'), 'x'.repeat(13_000));
    await writeFile(join(checkout, 'short.txt'), 'small');

    const read = (await callTool(root, 'read_file', {
      paths: ['OhApi/.env.example'],
      offset: 20,
    })) as { files: Array<{ totalLines: number; text: string; message?: string }> };
    assert.equal(read.files[0]?.totalLines, 1);
    assert.equal(read.files[0]?.text, '');
    assert.match(read.files[0]?.message ?? '', /past the end/);

    const firstPart = (await callTool(root, 'read_file', {
      paths: ['OhApi/long.txt', 'OhApi/short.txt'],
    })) as {
      files: Array<{
        path: string;
        text: string;
        truncated: boolean;
        nextOffset: number | null;
        nextColumn?: number;
      }>;
    };
    const longFile = firstPart.files.find(({ path }) => path === 'OhApi/long.txt');
    assert.ok(longFile?.truncated);
    assert.equal(longFile.text.length, 12_000);
    assert.equal(longFile.nextOffset, 1);
    assert.equal(longFile.nextColumn, 12_001);

    const continuation = (await callTool(root, 'read_file', {
      paths: ['OhApi/long.txt'],
      offset: longFile.nextOffset,
      column: longFile.nextColumn,
    })) as { files: Array<{ text: string; truncated: boolean; nextOffset: number | null }> };
    assert.equal(continuation.files[0]?.text.length, 1000);
    assert.equal(continuation.files[0]?.truncated, false);
    assert.equal(continuation.files[0]?.nextOffset, null);

    const diff = (await callTool(root, 'git_diff', {
      path: 'OhApi',
      file: '.env.example',
    })) as { output: string };
    assert.match(diff.output, /-SETTING=one/);
    assert.match(diff.output, /\+SETTING=two/);
    await assert.rejects(
      callTool(root, 'git_diff', { path: 'OhApi', file: '../outside.txt' }),
      /outside the workspace or is protected/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
