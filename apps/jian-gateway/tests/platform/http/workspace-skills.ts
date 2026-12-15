import { randomUUID } from 'node:crypto';
import { asValue } from 'awilix';
import { expect } from 'vitest';
import { createJianContainer } from '../../../src/container.js';
import type { ProviderModelGateway } from '../../../src/core/llm/ports.js';
import type { ProvisionTenantUseCase } from '../../../src/core/tenancy/provision-tenant.js';
import type { JianGatewayConfig } from '../../../src/platform/config/config.js';
import type { PostgresDatabase } from '../../../src/platform/database/postgres-database.js';
import type { JianHttpServer } from '../../../src/platform/http/jian-http-server.js';

const name = 'prepare-greenhouse';
const markdown = (body: string) =>
  `---\nname: ${name}\ndescription: Use when preparing the greenhouse.\n---\n\n${body}`;

export async function expectWorkspaceSkills(database: PostgresDatabase, config: JianGatewayConfig) {
  const container = createJianContainer({
    ...config,
    TENANCY_MODE: 'cloud',
    CLOUD_PROVISIONING_TOKEN: 'synthetic-skill-provisioning-token',
  });
  container.register('database', asValue(database));
  container.register(
    'providerModelGateway',
    asValue<ProviderModelGateway>({
      async listModels() {
        return [];
      },
      async complete() {
        throw new Error('This fixture uses streaming.');
      },
      async *stream({ messages, tools }) {
        const title = messages.some(
          ({ role, content }) =>
            role === 'system' &&
            typeof content === 'string' &&
            content.startsWith('Write a short title'),
        );
        const last = messages.at(-1);
        if (!title && last?.role === 'user' && typeof last.content === 'string') {
          const instruction = JSON.parse(last.content) as { tool: string; input: unknown };
          expect(tools?.map(({ name }) => name)).toContain(instruction.tool);
          expect(tools?.map(({ name }) => name)).not.toContain('read_file');
          yield {
            type: 'tool-call',
            toolCallId: 'library-change',
            toolName: instruction.tool,
            input: instruction.input,
          };
          yield { type: 'finish', reason: 'tool-calls' };
        } else {
          yield { type: 'text-delta', text: 'Greenhouse workflow' };
          yield { type: 'finish', reason: 'stop' };
        }
      },
    }),
  );
  const provision = container.resolve<ProvisionTenantUseCase>('provisionTenant');
  const owner = await provision.execute(`skills${randomUUID().slice(0, 8)}`);
  const other = await provision.execute(`skills${randomUUID().slice(0, 8)}`);
  const server = container.resolve<JianHttpServer>('httpServer');
  const request = (path: string, token: string | undefined, body: unknown) =>
    fetch(`http://127.0.0.1:${config.PORT}/v1${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token && { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
    });
  const createAgent = async (token: string, name: string) => {
    const response = await request('/agents', token, { name });
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  };
  const send = (token: string | undefined, agent: string, tool: string, input: unknown) =>
    request(`/llm/agents/${agent}/conversations/stream`, token, {
      provider: 'openai-compatible',
      modelId: 'test-skill-management',
      protection: 'full',
      messages: [{ role: 'user', content: JSON.stringify({ tool, input }) }],
    });
  const run = async (token: string, agent: string, input: unknown, tool = 'workspace_skills') => {
    const response = await send(token, agent, tool, input);
    expect(response.status).toBe(200);
    const output = (await response.text())
      .split('\n')
      .filter((line) => line.startsWith('data: {'))
      .map((line) => JSON.parse(line.slice(6)) as { type: string; output?: unknown })
      .find((event) => event.type === 'tool-result');
    expect(output).toBeDefined();
    return output?.output;
  };

  try {
    await server.start();
    const basil = await createAgent(owner.token, 'Basil');
    const mira = await createAgent(owner.token, 'Mira');
    const theo = await createAgent(other.token, 'Theo');
    const original = 'Check the seedlings before watering.';
    expect((await send(undefined, basil, 'workspace_skills', { action: 'list' })).status).toBe(401);
    expect((await send(other.token, basil, 'workspace_skills', { action: 'list' })).status).toBe(
      404,
    );
    await expect(
      run(owner.token, basil, { name: 'skill-creator' }, 'load_skill'),
    ).resolves.toMatchObject({
      instructions: expect.stringContaining('workspace_skills'),
    });
    await expect(
      run(owner.token, basil, { action: 'validate', markdown: 'Missing header' }),
    ).resolves.toHaveProperty('error');
    await expect(
      run(owner.token, basil, { action: 'create', markdown: markdown(original) }),
    ).resolves.toMatchObject({
      name,
      version: 1,
      authorAgentId: basil,
    });
    await expect(run(owner.token, mira, { name }, 'load_skill')).resolves.toMatchObject({
      instructions: original,
    });
    await expect(run(other.token, theo, { action: 'read', name })).resolves.toHaveProperty('error');
    await expect(
      run(other.token, theo, { action: 'create', markdown: markdown('Different tenant.') }),
    ).resolves.toMatchObject({ name, version: 1 });
    const edits = await Promise.all(
      ['Inspect at dusk.', 'Inspect at dawn.'].map((body) =>
        run(owner.token, mira, {
          action: 'edit',
          name,
          expectedVersion: 1,
          markdown: markdown(body),
        }),
      ),
    );
    expect(edits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ version: 2 }),
        expect.objectContaining({ error: expect.any(String) }),
      ]),
    );
    await expect(
      run(owner.token, basil, {
        action: 'set_available',
        name,
        expectedVersion: 2,
        available: false,
      }),
    ).resolves.toMatchObject({ version: 3, available: false });
    await expect(run(owner.token, mira, { name }, 'load_skill')).resolves.toHaveProperty('error');
    await expect(run(owner.token, basil, { action: 'history', name })).resolves.toMatchObject({
      currentVersion: 3,
      revisions: [{ version: 3 }, { version: 2 }, { version: 1 }],
    });
    await expect(
      run(owner.token, basil, { action: 'restore', name, version: 1, expectedVersion: 3 }),
    ).resolves.toMatchObject({
      version: 4,
      available: true,
    });
    await expect(run(owner.token, mira, { name }, 'load_skill')).resolves.toMatchObject({
      instructions: original,
    });
    await expect(
      run(owner.token, basil, { action: 'delete', name: 'skill-creator', expectedVersion: 1 }),
    ).resolves.toHaveProperty('error');
    await expect(
      run(owner.token, basil, { action: 'delete', name, expectedVersion: 4 }),
    ).resolves.toEqual({ deleted: name });
    await expect(run(owner.token, basil, { action: 'read', name })).resolves.toHaveProperty(
      'error',
    );
    await expect(
      run(owner.token, basil, { action: 'create', markdown: markdown(original) }),
    ).resolves.toMatchObject({ version: 5 });
    await expect(
      run(owner.token, basil, { action: 'delete', name, expectedVersion: 4 }),
    ).resolves.toHaveProperty('error');
    await expect(
      run(owner.token, basil, { action: 'read', name, version: 1 }),
    ).resolves.toHaveProperty('error');
    await expect(run(other.token, theo, { name }, 'load_skill')).resolves.toMatchObject({
      instructions: 'Different tenant.',
    });
  } finally {
    await server.stop('SIGTERM');
    await container.dispose();
  }
}
