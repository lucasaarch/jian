import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { CompleteChat } from '../../../src/core/llm/complete-chat.js';
import type { ProviderModelGateway } from '../../../src/core/llm/ports.js';
import { AgentRuntime } from '../../../src/core/runtime/agent-runtime.js';
import { codingTools } from '../../../src/core/runtime/coding-tools.js';
import { LocalCodingWorkspace } from '../../../src/platform/runtime/coding/local-coding-workspace.js';

let root: string;
let workspace: LocalCodingWorkspace;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'jian-coding-'));
  workspace = new LocalCodingWorkspace(root, true);
});
afterEach(async () => {
  await workspace.close();
  await rm(root, { recursive: true, force: true });
});

function tools(scope = 'basil-thread') {
  return new Map(
    codingTools(workspace.forConversation(scope)).map(({ spec, execute }) => [spec.name, execute]),
  );
}

it('lets the agent load coding guidance and finish a multi-step edit and verification', async () => {
  const project = new LocalCodingWorkspace(root, false);
  const provider: ProviderModelGateway = {
    listModels: async () => [],
    async complete() {
      throw new Error('This fixture uses streaming.');
    },
    async *stream({ messages, tools }) {
      const results = messages.filter(({ role }) => role === 'tool');
      const actions = [
        { name: 'load_skill', input: { name: 'coding' } },
        { name: 'write_file', input: { path: 'greeting.txt', content: 'Hello\n' } },
        { name: 'read_file', input: { paths: ['greeting.txt'] } },
        { name: 'search_files', input: { pattern: 'Hello' } },
      ];
      expect(tools?.map(({ name }) => name)).not.toContain('shell');
      const received = JSON.stringify(results);
      if (results.length) expect(received).not.toContain('"error"');
      const action = actions[results.length];
      if (action) {
        expect(tools?.map(({ name }) => name)).toContain(action.name);
        yield {
          type: 'tool-call',
          toolName: action.name,
          toolCallId: `coding-${results.length}`,
          input: action.input,
        };
        yield { type: 'finish', reason: 'tool-calls' };
      } else {
        expect(received).toContain('greeting.txt');
        expect(received).toContain('Hello');
        expect(received).toContain('Work in a codebase');
        yield { type: 'text-delta', text: 'Verified the greeting file.' };
        yield { type: 'finish', reason: 'stop' };
      }
    },
  };
  const runtime = new AgentRuntime(
    new CompleteChat({ providerModelGateway: provider }),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { coding: project },
  );
  const scope = {
    tenantId: 'local',
    agentId: 'basil',
    conversationId: 'seedlings',
    runId: 'coding-fixture',
  };
  const events = [];
  for await (const event of runtime.run(
    {
      tenantId: scope.tenantId,
      provider: 'openai',
      modelId: 'fixture',
      messages: [{ role: 'user', content: 'Create and verify the greeting file.' }],
    },
    [],
    false,
    undefined,
    undefined,
    undefined,
    scope,
  ))
    events.push(event);
  expect(events).toContainEqual({ type: 'text-delta', text: 'Verified the greeting file.' });
  expect(await readFile(join(root, 'greeting.txt'), 'utf8')).toBe('Hello\n');
});

it('reads multiple files with continuations and rejects an entire edit batch on a conflicting change', async () => {
  const coding = tools();
  await expect(
    coding.get('write_file')?.({ path: 'src/greet.js', content: 'hello\nworld\n' }),
  ).resolves.toHaveProperty('files');
  await coding.get('write_file')?.({ path: 'src/note.txt', content: 'write a note\n' });
  const result = await coding.get('read_file')?.({
    paths: ['src/greet.js', 'src/note.txt'],
    offset: 1,
    limit: 1,
  });
  expect(result).toMatchObject({
    files: [
      { lines: [{ line: 1, text: 'hello' }], nextOffset: 2 },
      { lines: [{ line: 1, text: 'write a note' }], nextOffset: null },
    ],
  });
  const [greet, note] = (result?.files ?? []) as { path: string; digest: string }[];
  if (!greet || !note) throw new Error('Expected two files.');
  const edits = {
    files: [
      {
        path: greet.path,
        expectedDigest: greet.digest,
        replacements: [{ old: 'hello', new: 'hi' }],
      },
      {
        path: note.path,
        expectedDigest: note.digest,
        replacements: [{ old: 'write', new: 'read' }],
      },
    ],
  };
  await writeFile(join(root, note.path), 'changed on disk\n');
  await expect(coding.get('edit_file')?.(edits)).resolves.toMatchObject({
    error: expect.stringContaining('file changed'),
  });
  expect(await readFile(join(root, greet.path), 'utf8')).toBe('hello\nworld\n');
  await writeFile(join(root, note.path), 'write a note\n');
  await expect(coding.get('edit_file')?.(edits)).resolves.toHaveProperty('files');
  expect(await readFile(join(root, greet.path), 'utf8')).toBe('hi\nworld\n');
  expect(await readFile(join(root, note.path), 'utf8')).toBe('read a note\n');
  await expect(
    coding.get('write_file')?.({ path: greet.path, content: 'ignored' }),
  ).resolves.toHaveProperty('error');
});

it('finds and searches code, checks patches, and confines file access to the workspace', async () => {
  const coding = tools();
  execFileSync('git', ['init', '-q'], { cwd: root });
  await writeFile(join(root, 'guide.txt'), 'before\n');
  await writeFile(join(root, '.env'), 'synthetic-secret\n');
  await symlink(tmpdir(), join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  execFileSync('git', ['add', '.env', 'guide.txt'], { cwd: root });
  await writeFile(join(root, '.env'), 'synthetic-updated-secret\n');
  await expect(coding.get('find_files')?.({ glob: '*.txt' })).resolves.toMatchObject({
    paths: ['guide.txt'],
  });
  await expect(coding.get('search_files')?.({ pattern: 'before' })).resolves.toMatchObject({
    matches: [{ path: 'guide.txt', line: 1, text: 'before' }],
  });
  await expect(
    coding.get('search_files')?.({ pattern: 'synthetic', glob: '.env' }),
  ).resolves.toMatchObject({ matches: [] });
  await expect(
    coding.get('read_file')?.({ paths: ['.env', '../outside.txt', 'linked/other.txt'] }),
  ).resolves.toMatchObject({
    files: [
      { error: expect.any(String) },
      { error: expect.any(String) },
      { error: expect.any(String) },
    ],
  });
  const patch = '--- a/guide.txt\n+++ b/guide.txt\n@@ -1 +1 @@\n-before\n+after\n';
  await expect(coding.get('apply_patch')?.({ patch, checkOnly: true })).resolves.toEqual({
    files: ['guide.txt'],
    applied: false,
  });
  expect(await readFile(join(root, 'guide.txt'), 'utf8')).toBe('before\n');
  await expect(coding.get('apply_patch')?.({ patch })).resolves.toEqual({
    files: ['guide.txt'],
    applied: true,
  });
  await expect(coding.get('git_diff')?.({})).resolves.toMatchObject({
    diff: expect.stringContaining('+after'),
  });
  expect(JSON.stringify(await coding.get('git_diff')?.({}))).not.toContain(
    'synthetic-updated-secret',
  );
  await expect(coding.get('git_status')?.({})).resolves.toMatchObject({
    status: expect.stringContaining('guide.txt'),
  });
  const protectedPatch =
    '--- a/.env\n+++ b/.env\n@@ -1 +1 @@\n-synthetic-updated-secret\n+unsafe\n';
  await expect(coding.get('apply_patch')?.({ patch: protectedPatch })).resolves.toHaveProperty(
    'error',
  );
  expect(await readFile(join(root, '.env'), 'utf8')).toBe('synthetic-updated-secret\n');
});

it('checks and applies Codex updates atomically with exact context', async () => {
  const coding = tools();
  const file = join(root, 'guide.txt');
  const original = 'Header\r\nOld value\r\nFooter\r\nOld value\r\n';
  await writeFile(file, original);
  await writeFile(join(root, 'notes.txt'), 'saved\n');
  const patch = [
    '*** Begin Patch',
    '*** Update File: guide.txt',
    '@@',
    ' Header',
    '-Old value',
    '+New value',
    '@@ Footer',
    ' Old value',
    '+Appendix',
    '*** End of File',
    '*** End Patch',
  ].join('\n');
  await expect(coding.get('apply_patch')?.({ patch, checkOnly: true })).resolves.toEqual({
    files: ['guide.txt'],
    applied: false,
  });
  expect(await readFile(file, 'utf8')).toBe(original);
  const missingContext = patch.replace(
    '*** End Patch',
    '*** Update File: notes.txt\n@@\n-missing\n+new\n*** End Patch',
  );
  await expect(coding.get('apply_patch')?.({ patch: missingContext })).resolves.toMatchObject({
    error: expect.stringContaining('notes.txt'),
  });
  const ambiguous = patch.replace(' Header\n', '');
  await expect(coding.get('apply_patch')?.({ patch: ambiguous })).resolves.toMatchObject({
    error: expect.stringContaining('matches lines 2 and 4'),
  });
  const protectedPath = patch.replace('guide.txt', '../guide.txt');
  await expect(coding.get('apply_patch')?.({ patch: protectedPath })).resolves.toHaveProperty(
    'error',
  );
  expect(await readFile(file, 'utf8')).toBe(original);
  await expect(coding.get('apply_patch')?.({ patch })).resolves.toEqual({
    files: ['guide.txt'],
    applied: true,
  });
  expect(await readFile(file, 'utf8')).toBe(
    'Header\r\nNew value\r\nFooter\r\nOld value\r\nAppendix\r\n',
  );
});

it('edits a repeated snippet by its line and requires the digest of the file being edited', async () => {
  const coding = tools();
  const path = 'guide.txt';
  const file = join(root, path);
  await writeFile(file, 'old\nold\nold\n');
  const read = await workspace.read_file({ paths: [path] });
  const result = read.files[0];
  if (!result || !('digest' in result)) throw new Error('Read failed.');
  const expectedDigest = result.digest;
  const replacement = { old: 'old', new: 'new' };
  await expect(
    coding.get('edit_file')?.({ files: [{ path, expectedDigest, replacements: [replacement] }] }),
  ).resolves.toMatchObject({ error: expect.stringContaining('ambiguous') });
  await expect(
    coding.get('edit_file')?.({
      files: [{ path, expectedDigest, replacements: [{ ...replacement, line: 2 }] }],
    }),
  ).resolves.toHaveProperty('files');
  expect(await readFile(file, 'utf8')).toBe('old\nnew\nold\n');
  await expect(
    coding.get('write_file')?.({ path, expectedDigest, content: 'overwrite\n' }),
  ).resolves.toMatchObject({ error: expect.stringContaining('The file changed') });
  const newFile = { path: 'fix.diff', content: 'new file\n' };
  await expect(coding.get('write_file')?.({ ...newFile, expectedDigest })).resolves.toMatchObject({
    error: expect.stringContaining('omit expectedDigest'),
  });
  await expect(coding.get('write_file')?.(newFile)).resolves.toHaveProperty('files');
  expect(await readFile(join(root, newFile.path), 'utf8')).toBe(newFile.content);
});

it('edits several numbered ranges from one snapshot without resending the old lines', async () => {
  const coding = tools();
  const path = 'guide.txt';
  const file = join(root, path);
  const before = 'heading\r\nold\r\nmiddle\r\nold\r\ntail';
  await writeFile(file, before);
  const { files } = await workspace.read_file({ paths: [path] });
  const read = files[0];
  if (!read || !('digest' in read)) throw new Error('Read failed.');
  const target = { path, expectedDigest: read.digest };
  const edit = coding.get('edit_file');
  await expect(
    edit?.({
      files: [
        {
          ...target,
          lineEdits: [
            { startLine: 2, deleteCount: 3 },
            { startLine: 4, deleteCount: 1, newText: 'overlap' },
          ],
        },
      ],
    }),
  ).resolves.toMatchObject({ error: expect.stringContaining('overlap') });
  expect(await readFile(file, 'utf8')).toBe(before);
  await expect(
    edit?.({
      files: [
        {
          ...target,
          lineEdits: [
            { startLine: 4, deleteCount: 1, newText: 'new\nline' },
            { startLine: 2, deleteCount: 1 },
            { startLine: 6, deleteCount: 0, newText: 'footer' },
          ],
        },
      ],
    }),
  ).resolves.toHaveProperty('files');
  expect(await readFile(file, 'utf8')).toBe('heading\r\nmiddle\r\nnew\r\nline\r\ntail\r\nfooter');
});

it('applies one shared replacement to a bulk batch using digests without sending back file text', async () => {
  const paths = Array.from({ length: 14 }, (_, index) => `note-${index}.txt`);
  const coding = tools();
  await Promise.all(paths.map((path) => writeFile(join(root, path), 'before\nbefore\n')));
  const snapshot = await workspace.read_file({ paths, digestOnly: true });
  const files = snapshot.files.map((file) => {
    expect(file).toEqual({ path: file.path, digest: expect.any(String) });
    if (!('digest' in file)) throw new Error('Read failed.');
    return { path: file.path, expectedDigest: file.digest };
  });
  const request = {
    files,
    sharedReplacements: [{ old: 'before', new: 'after', replaceAll: true }],
  };
  const changedLast = join(root, 'note-13.txt');
  await writeFile(changedLast, 'changed while editing\n');
  await expect(coding.get('edit_file')?.(request)).resolves.toMatchObject({
    error: expect.stringContaining('note-13.txt'),
  });
  expect(await readFile(join(root, 'note-0.txt'), 'utf8')).toBe('before\nbefore\n');
  await writeFile(changedLast, 'before\nbefore\n');
  await expect(coding.get('edit_file')?.(request)).resolves.toHaveProperty('files');
  expect(await Promise.all(paths.map((path) => readFile(join(root, path), 'utf8')))).toEqual(
    paths.map(() => 'after\nafter\n'),
  );
});

it('runs scripts and keeps background output and cancellation private to the originating conversation', async () => {
  const coding = tools();
  await expect(
    coding.get('run_script')?.({ language: 'node', script: 'console.log(6 * 7)' }),
  ).resolves.toMatchObject({ exitCode: 0, stdout: '42\n' });
  const started = await coding.get('shell')?.({
    command: 'node -e "setInterval(() => {}, 1000)"',
    background: true,
    timeoutMs: 8_000,
  });
  const job = started?.job;
  expect(job).toEqual(expect.any(String));
  await expect(tools('another-thread').get('process_output')?.({ job })).resolves.toHaveProperty(
    'error',
  );
  await expect(tools('another-thread').get('stop_process')?.({ job })).resolves.toHaveProperty(
    'error',
  );
  await expect(coding.get('process_output')?.({ job })).resolves.toMatchObject({
    status: 'running',
  });
  await expect(coding.get('stop_process')?.({ job })).resolves.toMatchObject({
    status: 'finished',
  });
});

it('uses the selected folder only for its chat and does not recreate a removed folder', async () => {
  const folder = await mkdtemp(join(root, 'selected-'));
  const other = join(root, 'scratch');
  const coding = new LocalCodingWorkspace(other, false, true);
  try {
    const selected = await coding.verifyProjectFolder(folder);
    await writeFile(join(selected, 'example.txt'), 'Selected content');
    const chat = coding.forConversation('selected-chat', selected);
    const scratch = coding.forConversation('scratch-chat');
    expect(await chat?.list_directory({})).toMatchObject({ entries: [{ name: 'example.txt' }] });
    expect(await scratch.list_directory({})).toMatchObject({ entries: [] });
    await rm(selected, { recursive: true });
    await expect(chat?.list_directory({})).rejects.toThrow();
    await expect(coding.verifyProjectFolder(selected)).rejects.toThrow();
  } finally {
    await coding.close();
  }
});

it('routes each tool call only to the chosen directory in a multi-folder chat', async () => {
  const first = await mkdtemp(join(root, 'first-'));
  const second = await mkdtemp(join(root, 'second-'));
  const coding = new LocalCodingWorkspace(join(root, 'scratch'), false, true);
  try {
    await writeFile(join(first, 'one.txt'), 'first');
    await writeFile(join(second, 'two.txt'), 'second');
    const dirs = await Promise.all([first, second].map((p) => coding.verifyProjectFolder(p)));
    const workspace = coding.forConversation('multi-chat', dirs);
    if (!workspace) throw new Error('Missing workspace');
    const tools = new Map(codingTools(workspace).map(({ spec, execute }) => [spec.name, execute]));
    expect(await tools.get('coding_workspace')?.({})).toMatchObject({
      directories: [
        { index: 1, path: dirs[0] },
        { index: 2, path: dirs[1] },
      ],
    });
    expect(await tools.get('list_directory')?.({})).toHaveProperty('error');
    expect(await tools.get('list_directory')?.({ rootIndex: 1 })).toMatchObject({
      entries: [{ name: 'one.txt' }],
    });
    expect(await tools.get('list_directory')?.({ rootIndex: 2 })).toMatchObject({
      entries: [{ name: 'two.txt' }],
    });
    expect(await tools.get('list_directory')?.({ rootIndex: 3 })).toHaveProperty('error');
  } finally {
    await coding.close();
  }
});
