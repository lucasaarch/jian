import { serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod';
import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { skillSession } from '../../../src/core/runtime/skill-library.js';
import { AgentSkills } from '../../../src/core/skills/agent-skills.js';
import {
  type WorkspaceSkillStore,
  WorkspaceSkills,
} from '../../../src/core/skills/workspace-skills.js';
import type { ResolveTenantUseCase } from '../../../src/core/tenancy/resolve-tenant.js';
import { AgentSkillsController } from '../../../src/platform/http/controllers/agent-skills-controller.js';
import { registerTenantContext } from '../../../src/platform/http/tenant-context.js';
import { skillDocument } from '../../../src/platform/runtime/skill-document.js';

it('preserves defaults and observes an owner toggle in the next run of only that agent', async () => {
  const first = 'c1a12709-6d82-4d84-aec2-5d6e1f1f3cef';
  const second = '425e574e-5a39-48f5-9089-29b3baa809d2';
  const flags = new Map([
    [`owner:${first}`, new Set<string>()],
    [`owner:${second}`, new Set<string>()],
  ]);
  const skill = {
    name: 'garden',
    description: 'Check the soil',
    instructions: 'Water after checking the soil.',
    available: true,
    version: 1,
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    origin: null,
    authorProfileId: null,
    writtenBy: null,
  };
  const store: WorkspaceSkillStore = {
    async list(tenant) {
      return tenant === 'owner' ? [skill] : [];
    },
    async read(tenant, name) {
      return tenant === 'owner' && name === skill.name ? skill : undefined;
    },
    async create() {
      throw new Error('Unexpected create');
    },
    async revise() {
      throw new Error('Unexpected edit');
    },
    async delete() {
      throw new Error('Unexpected delete');
    },
    async revisions() {
      throw new Error('Unexpected history');
    },
  };
  let linkedAgent: string | undefined;
  const agentSkills = new AgentSkills(
    {
      async disabled(tenantId, agentId) {
        const values = flags.get(`${tenantId}:${agentId}`);
        return values ? new Set(values) : undefined;
      },
      async setEnabled(tenantId, agentId, name, enabled) {
        const values = flags.get(`${tenantId}:${agentId}`);
        if (!values) return false;
        if (enabled) values.delete(name);
        else values.add(name);
        return true;
      },
    },
    store,
    async (tenantId, agentId) => tenantId === 'owner' && agentId === linkedAgent,
  );
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerTenantContext(app, {
    mode: 'cloud',
    resolveTenant: { execute: async (token: string) => token } as ResolveTenantUseCase,
  });
  new AgentSkillsController({ agentSkills }).register(app);
  const request = (path: string, token?: string, enabled?: boolean) =>
    app.inject({
      method: enabled === undefined ? 'GET' : 'PUT',
      url: `/v1/agents/${path}`,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      ...(enabled === undefined ? {} : { payload: { enabled } }),
    });
  const library = {
    listSkills: async () => [skill, { name: 'house', description: 'Clean windows' }],
    readSkill: async () => skill.instructions,
  };
  const call = {
    type: 'tool-call',
    toolName: 'load_skill',
    toolCallId: 'garden-call',
    input: { name: 'garden' },
  } as const;
  try {
    expect((await request(`${first}/skills`)).statusCode).toBe(401);
    expect((await request(`${first}/skills`, 'other')).statusCode).toBe(404);
    expect((await request(`${first}/skills/garden`, 'other', false)).statusCode).toBe(404);
    expect((await request(`${first}/skills/skill-creator`, 'owner', false)).statusCode).toBe(400);
    expect((await request(`${first}/skills`, 'owner')).json()).toMatchObject({
      skills: [{ enabled: true, name: 'garden' }],
      nextOffset: null,
    });
    const hasWhatsApp = async (id: string) =>
      (await request(`${id}/skills`, 'owner'))
        .json()
        .builtins.some(({ name }: { name: string }) => name === 'personal-whatsapp');
    expect(await hasWhatsApp(first)).toBe(false);
    linkedAgent = first;
    expect(await hasWhatsApp(first)).toBe(true);
    expect(await hasWhatsApp(second)).toBe(false);
    linkedAgent = undefined;
    expect(await hasWhatsApp(first)).toBe(false);
    expect((await request(`${first}/skills/garden`, 'owner', false)).json()).toEqual({
      enabled: false,
    });
    expect((await request(`${first}/skills`, 'owner')).json()).toMatchObject({
      skills: [{ enabled: false, name: 'garden' }],
    });
    const disabled = await skillSession(
      (await agentSkills.forRun('owner', first)).library(library),
      'owner',
    );
    const unmodified = await skillSession(
      (await agentSkills.forRun('owner', second)).library(library),
      'owner',
    );
    expect(await disabled?.(call)).toMatchObject({ isError: true });
    expect(
      await disabled?.({ ...call, toolName: 'search_skills', input: { query: 'garden' } }),
    ).toMatchObject({ output: { matches: [] } });
    expect(await unmodified?.(call)).toMatchObject({
      output: { instructions: skill.instructions },
    });
    const skillRuntime = new WorkspaceSkills(store, skillDocument);
    const access = await agentSkills.forRun('owner', first);
    const manage = access.management(skillRuntime.forAgent('owner', first, []));
    for (const action of ['read', 'history', 'restore', 'edit', 'delete', 'set_available']) {
      await expect(
        manage({ ...call, toolName: 'workspace_skills', input: { action, name: 'garden' } }),
      ).resolves.toMatchObject({ error: expect.any(String) });
    }
    await expect(
      manage({ ...call, toolName: 'workspace_skills', input: { action: 'list' } }),
    ).resolves.toMatchObject({ skills: [] });
    expect((await request(`${first}/skills/garden`, 'owner', true)).json()).toEqual({
      enabled: true,
    });
    const enabled = await skillSession(
      (await agentSkills.forRun('owner', first)).library(library),
      'owner',
    );
    expect(await enabled?.(call)).toMatchObject({ output: { instructions: skill.instructions } });
  } finally {
    await app.close();
  }
});
