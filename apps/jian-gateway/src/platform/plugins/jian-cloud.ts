import { randomBytes } from 'node:crypto';
import { z } from 'zod';

export const cloudPlugin = z.enum(['github', 'notion']);
export type CloudPlugin = z.infer<typeof cloudPlugin>;

const installation = z.object({ id: z.string(), login: z.string() });
const workspace = z.object({ workspaceId: z.string(), workspaceName: z.string().nullable() });
const state = z.enum(['pending', 'exchanging', 'ready', 'claimed', 'failed']);
export const cloudStart = z.object({
  id: z.guid(),
  expiresAt: z.iso.datetime(),
  authorizeUrl: z.url({ protocol: /^https$/ }),
  installUrl: z.url({ protocol: /^https$/ }).optional(),
});
export const cloudStatus = z.union([
  z.object({
    status: z.union([state, z.literal('install_required')]),
    installations: z.array(installation),
  }),
  z.object({ status: state, workspace: workspace.nullable() }),
]);
const githubConnection = z.object({ id: z.guid(), installationId: z.string(), login: z.string() });
const notionConnection = workspace.extend({ id: z.guid() });
export const cloudConnection = z.union([githubConnection, notionConnection]);
export const cloudRepositories = z.object({
  items: z.array(z.object({ name: z.string(), private: z.boolean() })),
  nextPage: z.number().int().nullable(),
});
export const cloudPages = z.object({
  items: z.array(z.object({ id: z.guid(), title: z.string(), url: z.url().nullable() })),
  nextCursor: z.string().nullable(),
});

export const cloudLinkStart = z.object({
  id: z.guid(),
  code: z.string().regex(/^[A-F0-9]{8}$/),
  expiresAt: z.iso.datetime(),
  authorizeUrl: z.url({ protocol: /^https$/ }),
});
const upstreamLinkStatus = z.discriminatedUnion('status', [
  z.object({ status: z.literal('connected'), login: z.string() }),
  z.object({ status: z.literal('pending') }),
]);
export const cloudLinkStatus = z.discriminatedUnion('status', [
  ...upstreamLinkStatus.options,
  z.object({ status: z.literal('disconnected') }),
  cloudLinkStart.extend({ status: z.literal('authorizing') }),
]);
export const cloudGatewayLink = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  draft: cloudLinkStart.optional(),
});
export type CloudGatewayLink = z.infer<typeof cloudGatewayLink>;
export interface CloudLinkStore {
  read(tenantId: string): Promise<CloudGatewayLink | undefined>;
  replace(tenantId: string, previousToken?: string, value?: CloudGatewayLink): Promise<boolean>;
}

type CloudStatus = 400 | 404 | 409 | 429 | 502 | 503;

export class JianCloudError extends Error {
  constructor(
    readonly status: CloudStatus,
    message: string,
  ) {
    super(message);
  }
}

export class JianCloud {
  constructor(
    private readonly origin: string,
    private readonly links: CloudLinkStore,
    private readonly enabled = true,
  ) {}

  async configured(tenantId: string) {
    const link = this.enabled ? await this.links.read(tenantId) : undefined;
    return !!link && !link.draft;
  }

  async startLink(tenantId: string) {
    if (!this.enabled)
      throw new JianCloudError(503, 'Enable gateway authentication before linking Jian Cloud.');
    let current = await this.links.read(tenantId);
    if (current?.draft && Date.parse(current.draft.expiresAt) <= Date.now()) {
      await this.linkStatus(tenantId);
      current = await this.links.read(tenantId);
    }
    if (current && !current.draft)
      throw new JianCloudError(409, 'Disconnect this gateway before linking a different account.');
    if (current?.draft && Date.parse(current.draft.expiresAt) > Date.now()) return current.draft;
    const token = randomBytes(32).toString('base64url');
    const draft = await this.fetchCloud(token, '/v1/auth/gateway/link', cloudLinkStart, {
      method: 'POST',
    });
    if (await this.links.replace(tenantId, current?.token, { token, draft })) return draft;
    await this.fetchCloud(token, '/v1/auth/gateway/link', z.undefined(), {
      method: 'DELETE',
    }).catch(() => {});
    const winner = await this.links.read(tenantId);
    if (winner?.draft) return winner.draft;
    throw new JianCloudError(409, 'The gateway link changed. Try again.');
  }

  async linkStatus(tenantId: string): Promise<z.infer<typeof cloudLinkStatus>> {
    const current = this.enabled ? await this.links.read(tenantId) : undefined;
    if (!current) return { status: 'disconnected' };
    try {
      const status = await this.fetchCloud(
        current.token,
        '/v1/auth/gateway/link',
        upstreamLinkStatus,
      );
      if (status.status === 'connected' && current.draft) {
        if (!(await this.links.replace(tenantId, current.token, { token: current.token })))
          return { status: 'disconnected' };
      }
      if (status.status === 'pending' && current.draft)
        return { status: 'authorizing', ...current.draft };
      return status;
    } catch (error) {
      if (!(error instanceof JianCloudError) || error.status !== 404) throw error;
      await this.links.replace(tenantId, current.token);
      return { status: 'disconnected' };
    }
  }

  async disconnect(tenantId: string) {
    const current = this.enabled ? await this.links.read(tenantId) : undefined;
    if (!current) return;
    await this.fetchCloud(current.token, '/v1/auth/gateway/link', z.undefined(), {
      method: 'DELETE',
    });
    await this.links.replace(tenantId, current.token);
  }

  async githubRepositories(tenantId: string, page: number) {
    const result = {
      connected: false,
      incomplete: false,
      hasMore: false,
      repositories: [] as z.infer<typeof cloudRepositories>['items'],
    };
    if (!(await this.configured(tenantId))) return result;
    const accounts = await this.request(
      tenantId,
      'github',
      '/connections',
      z.array(githubConnection),
    ).catch(() => null);
    if (!accounts) return { ...result, incomplete: true };
    // One failed installation should still allow repositories from the other installations.
    const pages = await Promise.allSettled(
      accounts.map(({ id }) =>
        this.request(tenantId, 'github', `/connections/${id}/repositories`, cloudRepositories, {
          query: { page: String(page) },
        }),
      ),
    );
    return {
      connected: accounts.length > 0,
      incomplete: pages.some((entry) => entry.status === 'rejected'),
      hasMore: pages.some((entry) => entry.status === 'fulfilled' && entry.value.nextPage !== null),
      repositories: pages.flatMap((entry) =>
        entry.status === 'fulfilled' ? entry.value.items : [],
      ),
    };
  }

  async request<Output>(
    tenantId: string,
    plugin: CloudPlugin,
    path: string,
    schema: z.ZodType<Output>,
    options: { method?: 'POST' | 'DELETE'; body?: object; query?: Record<string, string> } = {},
  ): Promise<Output> {
    const link = this.enabled ? await this.links.read(tenantId) : undefined;
    if (!link || link.draft)
      throw new JianCloudError(503, 'Sign in to Jian Cloud for this gateway first.');
    return this.fetchCloud(link.token, `/v1/plugins/${plugin}${path}`, schema, options);
  }

  private async fetchCloud<Output>(
    token: string,
    path: string,
    schema: z.ZodType<Output>,
    options: { method?: 'POST' | 'DELETE'; body?: object; query?: Record<string, string> } = {},
  ): Promise<Output> {
    const url = new URL(path, this.origin);
    if (options.query) url.search = new URLSearchParams(options.query).toString();
    try {
      const response = await fetch(url, {
        method: options.method ?? 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          ...(options.body ? { 'content-type': 'application/json' } : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 400)
        throw new JianCloudError(400, 'Jian Cloud rejected the request.');
      if (response.status === 404)
        throw new JianCloudError(404, 'The Jian Cloud connection, flow, or plugin is unavailable.');
      if (response.status === 409)
        throw new JianCloudError(
          409,
          'The Jian Cloud connection is not ready or needs reconnecting.',
        );
      if (response.status === 429)
        throw new JianCloudError(429, 'Too many attempts. Try again in a moment.');
      if (response.status === 401)
        throw new JianCloudError(503, 'The gateway credential was rejected by Jian Cloud.');
      if (!response.ok) throw new JianCloudError(502, 'Jian Cloud could not complete the request.');
      return schema.parse(response.status === 204 ? undefined : await response.json());
    } catch (error) {
      if (error instanceof JianCloudError) throw error;
      throw new JianCloudError(
        502,
        'Jian Cloud is unavailable or returned an unexpected response.',
      );
    }
  }
}
