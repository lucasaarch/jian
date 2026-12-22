import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asSchema } from 'ai';
import { afterAll, describe, expect, it } from 'vitest';
import { shellTools } from '../src/agent/shell.js';
import { profileTools } from '../src/agent/tools.js';
import { sandboxAbi } from '../src/agent/workspace.js';
import { projectCheckout } from '../src/agent/workspace-home.js';
import { Decisions } from '../src/decisions/service.js';
import { testServices } from './helpers/services.js';

const model = { provider: 'openai' as const, modelId: 'test', apiKeyEnv: 'JIAN_PROVIDER_TEST' };

// Every agent of this file works under a throwaway root, never under the real home.
const root = realpathSync(mkdtempSync(join(tmpdir(), 'jian-workspaces-')));
const saved = {
  JIAN_WORKSPACES: process.env.JIAN_WORKSPACES,
  JIAN_SANDBOX: process.env.JIAN_SANDBOX,
};

process.env.JIAN_WORKSPACES = root;

/**
 * The helper the image ships, built from its source when a compiler is here. Without one, or on
 * a kernel without Landlock, the tests that need the kernel's confinement are skipped and say so.
 */
function buildHelper(): string {
  const binary = join(root, 'jian-sandbox');

  if (process.platform !== 'linux') return join(root, 'no-linux-sandbox');

  try {
    execFileSync('cc', [
      '-O2',
      '-o',
      binary,
      fileURLToPath(new URL('../native/jian-sandbox.c', import.meta.url)),
    ]);
  } catch {
    return join(root, 'no-compiler');
  }

  return binary;
}

process.env.JIAN_SANDBOX = buildHelper();

const kernelConfines = (await sandboxAbi()) > 0;

afterAll(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
});

async function toolsFor(allowShell: boolean) {
  const services = await testServices();
  const decisions = new Decisions(
    services.store,
    services.gatewayVault,
    async () => Response.json({}),
    () => {},
  );

  const profile = await services.profiles.createProfile({
    name: 'Atlas',
    instructions: 'Help.',
    model,
    allowShell,
  });
  const session = await services.sessions.createSession(profile.id, { title: 'Shell' });
  const run = await services.runs.submit(profile.id, session.id, {
    text: 'Hi',
    requestKey: 'one',
  });

  const tools = profileTools({ ...services, decisions, store: services.store }, run);

  return { tools, home: root };
}

const call = async (tool: unknown, input: unknown) =>
  (tool as { execute: (i: unknown, c: unknown) => Promise<unknown> }).execute(input, {
    toolCallId: 'test',
    messages: [],
    context: {},
  });

const sh = async (tool: unknown, command: string) =>
  (await call(tool, { command, timeoutMs: 10_000 })) as {
    exitCode: number | string;
    stdout: string;
    stderr: string;
  };

describe('running commands on the machine the gateway runs on', () => {
  it('always hands out workspace shell and file tools (allowShell is deprecated)', async () => {
    const { tools: off } = await toolsFor(false);

    expect(off.run_command).toBeDefined();
    expect(off.read_file).toBeDefined();
    expect(off.write_file).toBeDefined();
    expect(off.list_directory).toBeDefined();

    expect((await toolsFor(true)).tools.run_command).toBeDefined();
  });

  it('reports what a command printed and how it ended', async () => {
    const { tools } = await toolsFor(true);

    expect(await sh(tools.run_command, 'echo hi')).toMatchObject({ exitCode: 0, stdout: 'hi\n' });

    // A failure is a result to read, not an error that ends the run.
    expect(await sh(tools.run_command, 'exit 3')).toMatchObject({ exitCode: 3 });
  });

  it('keeps the start and the end of an output too long to keep whole', async () => {
    const { tools } = await toolsFor(true);
    const result = await sh(
      tools.run_command,
      'echo FIRST; i=0; while [ $i -lt 9000 ]; do echo "line of build output $i"; i=$((i+1)); done; echo "error: the build failed" >&1; exit 2',
    );

    expect(result.exitCode).toBe(2);
    expect(result.stdout.length).toBeLessThanOrEqual(61_000);
    expect(result.stdout.startsWith('FIRST\n')).toBe(true);
    expect(result.stdout.endsWith('error: the build failed\n')).toBe(true);
    expect(result.stdout).toMatch(
      /\[… [\d,]+ lines \([\d,]+ characters\) of this output were not kept\]/,
    );
  });

  it('starts in the shared directory, which is its home and holds its temporary files', async () => {
    const { tools, home } = await toolsFor(true);

    expect(await sh(tools.run_command, 'pwd; echo "$HOME"; echo "$TMPDIR"')).toMatchObject({
      exitCode: 0,
      stdout: `${home}\n${home}\n${join(home, 'tmp')}\n`,
    });
  });

  it("keeps the gateway's credentials out of a command's environment", async () => {
    const { tools } = await toolsFor(true);
    const planted = {
      DATABASE_URL: 'postgres://synthetic:synthetic@127.0.0.1:1/synthetic',
      JIAN_MASTER_KEYS: '{"synthetic":"c3ludGhldGlj"}',
      OPENAI_API_KEY: 'sk-synthetic',
    };
    const before = { ...process.env };

    Object.assign(process.env, planted, { LC_ALL: 'C.UTF-8' });

    try {
      const { stdout } = await sh(tools.run_command, 'env');
      const names = stdout.split('\n').map((line) => line.split('=')[0]);

      for (const name of Object.keys(planted)) {
        expect(names).not.toContain(name);
      }
      // The runtime's mode stays out too, and a shell still finds its tools and its locale.
      expect(names).not.toContain('NODE_ENV');
      expect(names).toContain('PATH');
      expect(names).toContain('LC_ALL');
    } finally {
      for (const name of [...Object.keys(planted), 'LC_ALL']) {
        if (before[name] === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = before[name];
        }
      }
    }
  });

  it.skipIf(!kernelConfines)(
    "lets two agents share files while a command stays out of the gateway's files and process",
    async () => {
      const mine = await toolsFor(true);
      const theirs = await toolsFor(true);
      const beside = realpathSync(mkdtempSync(join(tmpdir(), 'jian-gateway-files-')));
      const gatewayFile = join(beside, 'gateway-file');

      writeFileSync(gatewayFile, 'gateway');

      // What one agent writes, another reads and changes.
      await sh(theirs.tools.run_command, 'echo shared > landlock-notes');
      expect(await sh(mine.tools.run_command, `cat ${join(root, 'landlock-notes')}`)).toMatchObject(
        {
          exitCode: 0,
          stdout: 'shared\n',
        },
      );
      expect(await sh(mine.tools.run_command, 'echo changed > landlock-notes')).toMatchObject({
        exitCode: 0,
      });
      expect(readFileSync(join(root, 'landlock-notes'), 'utf8')).toBe('changed\n');

      // The gateway is not open: its files beside the directory, to read, to write, through a link.
      expect((await sh(mine.tools.run_command, `cat ${gatewayFile}`)).exitCode).not.toBe(0);
      expect((await sh(mine.tools.run_command, `echo x > ${beside}/planted`)).exitCode).not.toBe(0);
      expect(
        (
          await sh(
            mine.tools.run_command,
            `ln -sf ${gatewayFile} landlock-link && cat landlock-link`,
          )
        ).stdout,
      ).not.toContain('gateway');

      // Nor its environment in /proc.
      expect(
        (await sh(mine.tools.run_command, `cat /proc/${process.pid}/environ`)).exitCode,
      ).not.toBe(0);

      // The system's tools still run.
      expect(await sh(mine.tools.run_command, 'ls /usr/bin >/dev/null && echo ok')).toMatchObject({
        exitCode: 0,
        stdout: 'ok\n',
      });
    },
  );

  it('reads, writes and lists paths in the shared directory', async () => {
    const { tools, home } = await toolsFor(true);
    const file = join(home, 'note.txt');

    await call(tools.write_file, { path: file, content: 'first line\n' });

    expect(await call(tools.read_file, { path: file, offset: 1, limit: 2000 })).toMatchObject({
      totalLines: 1,
      content: '1\tfirst line',
    });

    await call(tools.write_file, { path: file, content: 'second' });

    expect(readFileSync(file, 'utf8')).toBe('second');
    expect(await call(tools.list_directory, { path: home })).toMatchObject({
      entries: expect.arrayContaining([{ name: 'note.txt', kind: 'file' }]),
    });
  });

  it('shows two agents the same files, through the file tools as through a command', async () => {
    const mine = await toolsFor(true);
    const theirs = await toolsFor(true);
    const file = join(root, 'handoff.txt');

    await call(theirs.tools.write_file, { path: file, content: 'from one agent\n' });
    await expect(
      call(mine.tools.read_file, { path: file, offset: 1, limit: 10 }),
    ).resolves.toMatchObject({ content: '1\tfrom one agent' });
    await call(mine.tools.write_file, { path: file, content: 'from another\n' });
    expect(readFileSync(file, 'utf8')).toBe('from another\n');
  });

  it('keeps an earlier per-profile folder within reach, as a subfolder', async () => {
    const { tools } = await toolsFor(true);
    const earlier = join(root, '11111111-1111-4111-8111-111111111111', 'project');
    const recorded = join(earlier, 'notes.txt');

    mkdirSync(earlier, { recursive: true });
    writeFileSync(recorded, 'kept');

    await expect(
      call(tools.read_file, { path: recorded, offset: 1, limit: 10 }),
    ).resolves.toMatchObject({ content: '1\tkept' });
  });

  it('puts a new checkout in the shared directory, and keeps one an earlier version made', async () => {
    const [profile, project, session] = [randomUUID(), randomUUID(), randomUUID()];

    expect(await projectCheckout(profile, project, session)).toBe(
      join(root, 'projects', project, 'sessions', session),
    );

    const earlier = join(root, profile, 'projects', project, 'sessions', session);
    mkdirSync(earlier, { recursive: true });

    expect(await projectCheckout(profile, project, session)).toBe(earlier);
  });

  it("keeps the file tools in the shared directory, links included, while the system's files stay readable", async () => {
    const { tools } = await toolsFor(true);
    const beside = realpathSync(mkdtempSync(join(tmpdir(), 'jian-gateway-files-')));
    const secret = join(beside, 'secret.txt');
    const refused = 'outside the directory the agents share';

    writeFileSync(secret, 'gateway');
    symlinkSync(secret, join(root, 'link.txt'));

    const read = (path: string) => call(tools.read_file, { path, offset: 1, limit: 10 });

    await expect(read(secret)).rejects.toThrow(refused);
    await expect(read(join(root, 'link.txt'))).rejects.toThrow(refused);
    await expect(read('/proc/self/environ')).rejects.toThrow(refused);
    await expect(
      call(tools.write_file, { path: join(beside, 'planted.txt'), content: 'x' }),
    ).rejects.toThrow(refused);
    await expect(call(tools.list_directory, { path: beside })).rejects.toThrow(refused);
    await expect(read('/etc/hosts')).resolves.toMatchObject({ path: realpathSync('/etc/hosts') });
  });

  it('refuses a relative path, which would mean whatever the worker happened to be in', async () => {
    const { tools } = await toolsFor(true);
    const schema = asSchema(tools.read_file?.inputSchema);
    expect((await schema.validate?.({ path: 'package.json' }))?.success).toBe(false);
    expect((await schema.validate?.({ path: '/etc/hosts' }))?.success).toBe(true);
  });
});

describe('working on code', () => {
  const workspace = async () => {
    const { tools, home } = await toolsFor(true);
    const directory = join(home, randomUUID());
    const file = join(directory, 'app.ts');

    mkdirSync(directory, { recursive: true });
    writeFileSync(file, 'const a = 1;\nconst b = 2;\nconst c = 1;\n');

    return { tools, directory, file };
  };

  const read = (tools: Record<string, unknown>, path: string) =>
    call(tools.read_file, { path, offset: 1, limit: 2000 });

  const edit = (tools: Record<string, unknown>, path: string, edits: unknown[]) =>
    call(tools.edit_file, { path, edits });

  it('changes only the passage named, and refuses one that is missing or ambiguous', async () => {
    const { tools, file } = await workspace();

    await read(tools, file);
    await edit(tools, file, [{ oldString: 'const b = 2;', newString: 'const b = 3;' }]);

    expect(readFileSync(file, 'utf8')).toBe('const a = 1;\nconst b = 3;\nconst c = 1;\n');

    await expect(edit(tools, file, [{ oldString: '= 1;', newString: '= 9;' }])).rejects.toThrow(
      'appears 2 times',
    );
    await expect(
      edit(tools, file, [{ oldString: 'const z', newString: 'const y' }]),
    ).rejects.toThrow('not in the file');

    await edit(tools, file, [{ oldString: '= 1;', newString: '= 9;', replaceAll: true }]);

    expect(readFileSync(file, 'utf8')).toBe('const a = 9;\nconst b = 3;\nconst c = 9;\n');
  });

  it('applies a batch of edits all or nothing', async () => {
    const { tools, file } = await workspace();

    await read(tools, file);
    await expect(
      edit(tools, file, [
        { oldString: 'const a', newString: 'let a' },
        { oldString: 'missing', newString: 'x' },
      ]),
    ).rejects.toThrow('Edit 2');

    expect(readFileSync(file, 'utf8')).toBe('const a = 1;\nconst b = 2;\nconst c = 1;\n');
  });

  it('changes a file only as this run read it', async () => {
    const { tools, file } = await workspace();

    await expect(edit(tools, file, [{ oldString: 'const a', newString: 'let a' }])).rejects.toThrow(
      'Read the file',
    );
    await expect(call(tools.write_file, { path: file, content: 'x' })).rejects.toThrow(
      'Read the file',
    );

    await read(tools, file);
    // Someone else writes it in the meantime: the edit would be computed against old text.
    writeFileSync(file, 'const a = 5;\n');
    const later = new Date(Date.now() + 5000);
    utimesSync(file, later, later);

    await expect(edit(tools, file, [{ oldString: 'const a', newString: 'let a' }])).rejects.toThrow(
      'changed since you read it',
    );
  });

  it('keeps the line endings a file already uses', async () => {
    const { tools, directory } = await workspace();
    const file = join(directory, 'windows.txt');

    writeFileSync(file, 'one\r\ntwo\r\n');
    await read(tools, file);
    await edit(tools, file, [{ oldString: 'one\ntwo', newString: 'one\nTWO' }]);

    expect(readFileSync(file, 'utf8')).toBe('one\r\nTWO\r\n');
  });

  it('returns bounded matches for a broad search and for a single huge line', async () => {
    const { tools, file } = await workspace();
    const search = () =>
      call(tools.search_files, {
        pattern: 'needle',
        path: file,
        ignoreCase: false,
        contextLines: 0,
        output: 'content',
        limit: 2,
      });
    writeFileSync(file, 'needle one\nneedle two\n' + 'needle three\n'.repeat(60000));
    expect(await search()).toEqual({
      matches: '1:needle one\n2:needle two',
      truncated: expect.any(String),
    });
    writeFileSync(file, 'needle' + 'x'.repeat(700000));
    const result = (await search()) as { matches: string; truncated?: string };
    expect(result.matches.startsWith('1:needle')).toBe(true);
    expect(result.matches.length).toBeLessThanOrEqual(60000);
    expect(result.truncated).toBeTruthy();
    await expect(
      call(tools.search_files, {
        pattern: '[',
        path: file,
        ignoreCase: false,
        contextLines: 0,
        output: 'content',
        limit: 2,
      }),
    ).rejects.toThrow();
  });

  it('finds files by name and text across a tree, skipping dependencies', async () => {
    const { tools, directory, file } = await workspace();

    mkdirSync(join(directory, 'node_modules', 'dep'), { recursive: true });
    writeFileSync(join(directory, 'node_modules', 'dep', 'index.ts'), 'const b = 2;\n');
    await call(tools.write_file, {
      path: join(directory, 'src', 'deep.ts'),
      content: 'export {};\n',
    });

    const found = (await call(tools.find_files, {
      pattern: '**/*.ts',
      path: directory,
      limit: 50,
    })) as { files: string[] };

    expect(found.files.sort()).toEqual([file, join(directory, 'src', 'deep.ts')].sort());

    expect(
      await call(tools.search_files, {
        pattern: 'const b',
        path: directory,
        ignoreCase: false,
        contextLines: 0,
        output: 'content',
        limit: 50,
      }),
    ).toEqual({ matches: `${file}:2:const b = 2;` });
  });
});

it('refuses to replay an approved command that depended on the retired agent vault', async () => {
  const command = shellTools().run_command as unknown as {
    execute(input: object, options: object): Promise<unknown>;
  };
  const outcome = await command.execute(
    { command: 'printf unexpected', secrets: ['SYNTHETIC_TOKEN'] },
    { toolCallId: 'legacy-call', messages: [] },
  );
  expect(outcome).toMatchObject({ exitCode: 126, stdout: '' });
});
