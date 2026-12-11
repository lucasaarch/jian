import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { LocalInstallationReader } from '../../../src/platform/imports/local-installation-reader.js';

it('reads personal Codex and Claude configuration without resolving source secret variables', async () => {
  const home = await mkdtemp(join(tmpdir(), 'jian-import-'));
  try {
    const codex = join(home, '.codex');
    const claude = join(home, '.claude');
    const skillDir = join(home, '.agents', 'skills', 'draft-report');
    await Promise.all([mkdir(codex), mkdir(claude), mkdir(skillDir, { recursive: true })]);
    await Promise.all([
      writeFile(
        join(codex, 'config.toml'),
        `
[mcp_servers.notes]
url = "https://notes.example/mcp"
enabled_tools = ["read", "delete"]
disabled_tools = ["delete"]
[mcp_servers.private]
url = "https://private.example/mcp"
bearer_token_env_var = "SECRET_FIXTURE"
[mcp_servers.command]
command = "example-mcp"
args = ["--local"]
cwd = "/tmp"
env = { EXAMPLE_KEY = "fixture-value" }
env_vars = ["EXAMPLE_INHERITED", "EXAMPLE_UNSET"]
`,
      ),
      writeFile(
        join(home, '.claude.json'),
        JSON.stringify({
          mcpServers: {
            inbox: {
              type: 'http',
              url: 'https://inbox.example/mcp',
              headers: { Authorization: 'Bearer fixture-token' },
            },
            desktop: { type: 'stdio', command: 'example-mcp', args: ['desktop'] },
          },
        }),
      ),
      writeFile(
        join(skillDir, 'SKILL.md'),
        '---\nname: draft-report\ndescription: Draft a weekly report\n---\nUse the latest notes.\n',
      ),
    ]);
    const reader = new LocalInstallationReader(home, codex, claude);
    const candidates = await reader.read('codex');
    expect(candidates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'notes',
          connection: { name: 'notes', url: 'https://notes.example/mcp', tools: ['read'] },
        }),
        expect.objectContaining({ name: 'private', issue: expect.any(String) }),
        expect.objectContaining({
          name: 'command',
          connection: {
            name: 'command',
            command: 'example-mcp',
            args: ['--local'],
            cwd: '/tmp',
            env: { EXAMPLE_KEY: 'fixture-value' },
            envVars: ['EXAMPLE_INHERITED', 'EXAMPLE_UNSET'],
          },
        }),
        expect.objectContaining({
          name: 'draft-report',
          skill: {
            name: 'draft-report',
            description: 'Draft a weekly report',
            instructions: 'Use the latest notes.',
          },
        }),
      ]),
    );
    expect(await reader.read('claude')).toEqual([
      expect.objectContaining({
        connection: {
          name: 'inbox',
          url: 'https://inbox.example/mcp',
          bearerToken: 'fixture-token',
        },
      }),
      expect.objectContaining({
        connection: { name: 'desktop', command: 'example-mcp', args: ['desktop'] },
      }),
    ]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
