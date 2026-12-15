import { serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { LocalImports, type McpConnection } from '../../../src/core/imports/local-imports.js';
import {
  type WorkspaceSkill,
  type WorkspaceSkillStore,
  WorkspaceSkills,
} from '../../../src/core/skills/workspace-skills.js';
import type { ResolveTenantUseCase } from '../../../src/core/tenancy/resolve-tenant.js';
import { LocalImportsController } from '../../../src/platform/http/controllers/local-imports-controller.js';
import { WorkspaceSkillsController } from '../../../src/platform/http/controllers/workspace-skills-controller.js';
import { registerTenantContext } from '../../../src/platform/http/tenant-context.js';
import { JianCloud } from '../../../src/platform/plugins/jian-cloud.js';
import { skillDocument } from '../../../src/platform/runtime/skill-document.js';

const owner = 'Bearer synthetic-owner';
const other = 'Bearer synthetic-other';
const resolver = {
  execute: async (token: string) =>
    token === 'synthetic-owner' || token === 'synthetic-other' ? token : null,
} as ResolveTenantUseCase;

function server(mode: 'local' | 'cloud') {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerTenantContext(app, {
    mode,
    resolveTenant: resolver,
    localAccessToken: 'synthetic-owner',
  });
  return app;
}

describe('Customize HTTP', () => {
  it('uses tenant ownership and rejects stale skill mutations', async () => {
    const app = server('cloud');
    const key = (tenant: string, name: string) => `${tenant}:${name}`;
    const rows = new Map<string, WorkspaceSkill>();
    const store: WorkspaceSkillStore = {
      async list(tenant) {
        return [...rows].filter(([id]) => id.startsWith(`${tenant}:`)).map(([, row]) => row);
      },
      async read(tenant, name) {
        return rows.get(key(tenant, name));
      },
      async create(tenant, agent, definition) {
        const id = key(tenant, definition.name);
        if (rows.has(id)) return undefined;
        const row = {
          ...definition,
          authorProfileId: agent,
          writtenBy: null,
          version: 1,
          available: true,
          origin: null,
          updatedAt: new Date(),
        };
        rows.set(id, row);
        return row;
      },
      async revisions() {
        return [];
      },
      async revise(tenant, name, expectedVersion, patch) {
        const id = key(tenant, name);
        const current = rows.get(id);
        if (!current || current.version !== expectedVersion) return undefined;
        const next = { ...current, ...patch, version: current.version + 1 };
        rows.set(id, next);
        return next;
      },
      async delete(tenant, name, expectedVersion) {
        const id = key(tenant, name);
        return rows.get(id)?.version === expectedVersion && rows.delete(id);
      },
    };
    new WorkspaceSkillsController({
      workspaceSkills: new WorkspaceSkills(store, skillDocument),
    }).register(app);
    const run = (payload: object, authorization?: string) =>
      app.inject({
        method: 'POST',
        url: '/v1/workspace/skills',
        payload,
        headers: authorization ? { authorization } : {},
      });
    try {
      expect((await run({ action: 'list' })).statusCode).toBe(401);
      const markdown =
        '---\nname: greenhouse\ndescription: Water the plants.\n---\n\nCheck the soil first.';
      expect((await run({ action: 'create', markdown }, owner)).json()).toMatchObject({
        name: 'greenhouse',
        source: 'owner',
        version: 1,
      });
      expect((await run({ action: 'list' }, other)).json().skills).toEqual([]);
      expect((await run({ action: 'read', name: 'greenhouse' }, other)).json()).toHaveProperty(
        'error',
      );
      expect(
        (
          await run(
            { action: 'set_available', name: 'greenhouse', expectedVersion: 1, available: false },
            owner,
          )
        ).json(),
      ).toMatchObject({ available: false, version: 2 });
      expect(
        (await run({ action: 'delete', name: 'greenhouse', expectedVersion: 1 }, owner)).json(),
      ).toHaveProperty('error');
      expect((await run({ action: 'read', name: 'greenhouse' }, owner)).json()).toMatchObject({
        version: 2,
        markdown: `${markdown}\n`,
      });
    } finally {
      await app.close();
    }
  });

  it('isolates local MCP management and does not disclose connection credentials', async () => {
    const rows = new Map<string, McpConnection>();
    const localImports = new LocalImports({
      localImportSourceReader: { read: async () => [] },
      localImportStore: {
        add: async () => [],
        async connectMcp(_tenant, connection) {
          rows.set(connection.name, connection);
          return true;
        },
        async listMcp() {
          return [...rows.values()].map((connection) => ({
            ...connection,
            transport: 'http' as const,
          }));
        },
        async disconnectMcp(_tenant, name) {
          return rows.delete(name);
        },
      },
    });
    const local = server('local');
    const cloud = server('cloud');
    const listOfficialTools = vi.fn(async (plugin: string, name: string) =>
      plugin === 'github' && name === 'work-github'
        ? [{ name: 'get_issue', description: 'Read an issue.' }]
        : undefined,
    );
    const toolCatalog = {
      listOfficialTools,
      githubRepositories: vi.fn(async () => ({
        connected: false,
        hasMore: false,
        incomplete: false,
        repositories: [],
      })),
    };
    const jianCloud = new JianCloud('https://cloud.example.test', {
      read: async () => undefined,
      replace: async () => false,
    });
    new LocalImportsController({
      localImports,
      jianCloud,
      tenancyMode: 'local',
      toolCatalog,
    }).register(local);
    new LocalImportsController({
      localImports,
      jianCloud,
      tenancyMode: 'cloud',
      toolCatalog,
    }).register(cloud);
    const url = '/v1/local/mcp/servers';
    const headers = { authorization: owner };
    try {
      expect((await local.inject({ url })).statusCode).toBe(401);
      expect((await cloud.inject({ url, headers })).statusCode).toBe(404);
      expect(
        (
          await local.inject({
            method: 'POST',
            url,
            headers,
            payload: {
              name: 'garden-tools',
              url: 'https://tools.example.com/mcp',
              bearerToken: 'synthetic-token',
            },
          })
        ).statusCode,
      ).toBe(201);
      expect((await local.inject({ url, headers })).json()).toEqual([
        { name: 'garden-tools', transport: 'http' },
      ]);
      expect(
        (await local.inject({ method: 'DELETE', url: `${url}/garden-tools`, headers })).statusCode,
      ).toBe(200);
      expect((await local.inject({ url, headers })).json()).toEqual([]);
      const plugins = '/v1/local/plugins';
      expect((await cloud.inject({ url: plugins, headers })).statusCode).toBe(404);
      const tools = `${plugins}/github/accounts/work-github/tools`;
      expect((await local.inject({ url: tools })).statusCode).toBe(401);
      expect((await cloud.inject({ url: tools, headers })).statusCode).toBe(404);
      expect(
        (await local.inject({ url: tools, headers, remoteAddress: '192.0.2.1' })).statusCode,
      ).toBe(404);
      expect(listOfficialTools).not.toHaveBeenCalled();
      expect((await local.inject({ url: tools, headers })).json()).toEqual([
        { name: 'get_issue', description: 'Read an issue.' },
      ]);
      expect(listOfficialTools).toHaveBeenCalledWith(
        'github',
        'work-github',
        expect.any(AbortSignal),
      );
      const catalog = (await local.inject({ url: plugins, headers })).json();
      expect(catalog).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'github' })]));
      expect(
        (
          await local.inject({
            method: 'POST',
            url: `${plugins}/github`,
            headers,
            payload: { bearerToken: 'synthetic-token', url: 'https://wrong.example.com' },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await local.inject({
            method: 'POST',
            url: `${plugins}/github`,
            headers,
            payload: { name: 'work-github', bearerToken: 'synthetic-token' },
          })
        ).statusCode,
      ).toBe(201);
      expect(rows.get('work-github')).toMatchObject({
        url: 'https://api.githubcopilot.com/mcp/',
        officialPlugin: 'github',
      });
      expect((await local.inject({ url, headers })).json()).toEqual([
        { name: 'work-github', transport: 'http', officialPlugin: 'github' },
      ]);
    } finally {
      await Promise.all([local.close(), cloud.close()]);
    }
  });
});
