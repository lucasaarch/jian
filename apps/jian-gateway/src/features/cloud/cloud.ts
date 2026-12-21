/**
 * Connect Gateway turns and plugin routes to the user's Jian Cloud account.
 * A Desktop can delegate an expiring account token to its local or managed
 * Gateway. For a self-hosted Gateway, device linking stores a tenant-scoped
 * encrypted credential in PostgreSQL. Gateway authentication and authorization
 * to call Cloud plugins use separate tokens with separate audiences.
 */
import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import { config } from '#gateway/config.js';
import { credentials } from '#gateway/credentials.js';
import { db, type JianTransaction } from '#gateway/database/default.js';
import { providerFetch } from '#gateway/features/providers/transport.js';
import { cloudGatewayLinks } from '#gateway/schema.js';
import {
  type CloudGatewayLink,
  type CloudPlugin,
  cloudGatewayLink,
  cloudLinkStart,
  type cloudLinkStatus,
  cloudRepositories,
  type githubApiOperation,
  githubConnection,
  type githubGraphQLOperation,
  upstreamLinkStatus,
} from './protocol.js';

const cloudOrigin = new URL(config.JIAN_CLOUD_URL ?? 'https://cloud.usejian.app').origin;
const cloudKeys = createRemoteJWKSet(new URL('/.well-known/jwks.json', cloudOrigin));
const localLinkEnabled = config.TENANCY_MODE === 'local' && Boolean(config.JIAN_LOCAL_ACCESS_TOKEN);
type CloudStatus = 400 | 403 | 404 | 409 | 429 | 502 | 503;

export class JianCloudError extends Error {
  constructor(
    readonly status: CloudStatus,
    message: string,
  ) {
    super(message);
  }
}

async function readBoundedCloudResponse(response: Response) {
  const maxBytes = 2_000_000;
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new JianCloudError(502, 'Jian Cloud returned a response that is too large.');
  }
  if (!response.body) return '';

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new JianCloudError(502, 'Jian Cloud returned a response that is too large.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function readCloudLink(tenantId: string, query: Pick<JianTransaction, 'select'> = db) {
  const [saved] = await query
    .select()
    .from(cloudGatewayLinks)
    .where(eq(cloudGatewayLinks.tenantId, tenantId));
  if (!saved) return undefined;
  return cloudGatewayLink.parse(
    JSON.parse(await credentials.open(`cloud-link:${tenantId}`, saved.credential)),
  );
}

/**
 * Update the link only while it is still the link the caller read. Serialize
 * attempts before the first row exists, so a disconnect or new pairing can
 * safely supersede an older polling request from another replica.
 */
function replaceCloudLink(
  tenantId: string,
  previous: string | undefined,
  value?: CloudGatewayLink,
) {
  return db.transaction(async (tx) => {
    const key = `cloud-link:${tenantId}`;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`);
    if ((await readCloudLink(tenantId, tx))?.token !== previous) return false;
    if (!value) {
      await tx.delete(cloudGatewayLinks).where(eq(cloudGatewayLinks.tenantId, tenantId));
    } else {
      const credential = await credentials.seal(key, JSON.stringify(value));
      await tx
        .insert(cloudGatewayLinks)
        .values({ tenantId, credential })
        .onConflictDoUpdate({ target: cloudGatewayLinks.tenantId, set: { credential } });
    }
    return true;
  });
}

/** A Desktop session delegates only a short-lived Cloud token for the authenticated tenant. */
export async function verifyCloudDelegation(
  tenantId: string,
  token: string | string[] | undefined,
) {
  if (
    (!localLinkEnabled && config.TENANCY_MODE !== 'cloud') ||
    typeof token !== 'string' ||
    token.length > 4096
  )
    return undefined;
  try {
    const { payload } = await jwtVerify(token, cloudKeys, {
      algorithms: ['ES256'],
      typ: 'at+jwt',
      issuer: cloudOrigin,
      audience: 'jian-cloud',
      requiredClaims: ['sub', 'exp', 'iat'],
    });
    if (typeof payload.sub !== 'string' || payload.sub.replaceAll('-', '') !== payload.tenant_id)
      return undefined;
    return localLinkEnabled || payload.tenant_id === tenantId ? token : undefined;
  } catch {
    return undefined;
  }
}

export async function cloudConfigured(tenantId: string, accessToken?: string) {
  if (accessToken) return true;
  const link = localLinkEnabled ? await readCloudLink(tenantId) : undefined;
  return !!link && !link.draft;
}

export async function startCloudLink(tenantId: string) {
  if (!localLinkEnabled)
    throw new JianCloudError(503, 'Enable gateway authentication before linking Jian Cloud.');
  let current = await readCloudLink(tenantId);
  if (current?.draft && Date.parse(current.draft.expiresAt) <= Date.now()) {
    await cloudLinkStatusFor(tenantId);
    current = await readCloudLink(tenantId);
  }
  if (current && !current.draft)
    throw new JianCloudError(409, 'Disconnect this gateway before linking a different account.');
  if (current?.draft && Date.parse(current.draft.expiresAt) > Date.now()) return current.draft;
  const token = randomBytes(32).toString('base64url');
  const draft = await fetchCloud(token, '/v1/auth/gateway/link', cloudLinkStart, {
    method: 'POST',
  });
  if (await replaceCloudLink(tenantId, current?.token, { token, draft })) return draft;
  await fetchCloud(token, '/v1/auth/gateway/link', z.undefined(), {
    method: 'DELETE',
  }).catch(() => {});
  const winner = await readCloudLink(tenantId);
  if (winner?.draft) return winner.draft;
  throw new JianCloudError(409, 'The gateway link changed. Try again.');
}

export async function cloudLinkStatusFor(
  tenantId: string,
): Promise<z.infer<typeof cloudLinkStatus>> {
  const current = localLinkEnabled ? await readCloudLink(tenantId) : undefined;
  if (!current) return { status: 'disconnected' };
  try {
    const status = await fetchCloud(current.token, '/v1/auth/gateway/link', upstreamLinkStatus);
    if (status.status === 'connected' && current.draft) {
      if (!(await replaceCloudLink(tenantId, current.token, { token: current.token })))
        return { status: 'disconnected' };
    }
    if (status.status === 'pending' && current.draft)
      return { status: 'authorizing', ...current.draft };
    return status;
  } catch (error) {
    if (!(error instanceof JianCloudError) || error.status !== 404) throw error;
    await replaceCloudLink(tenantId, current.token);
    return { status: 'disconnected' };
  }
}

export async function disconnectCloud(tenantId: string) {
  const current = localLinkEnabled ? await readCloudLink(tenantId) : undefined;
  if (!current) return;
  await fetchCloud(current.token, '/v1/auth/gateway/link', z.undefined(), {
    method: 'DELETE',
  });
  await replaceCloudLink(tenantId, current.token);
}

export async function githubRepositories(tenantId: string, page: number, accessToken?: string) {
  const result = {
    connected: false,
    incomplete: false,
    hasMore: false,
    repositories: [] as z.infer<typeof cloudRepositories>['items'],
  };
  if (!(await cloudConfigured(tenantId, accessToken))) return result;
  const accounts = await cloudRequest(
    tenantId,
    'github',
    '/connections',
    z.array(githubConnection),
    { accessToken },
  ).catch(() => null);
  if (!accounts) return { ...result, incomplete: true };
  // One failed installation should still allow repositories from the other installations.
  const pages = await Promise.allSettled(
    accounts.map(({ id }) =>
      cloudRequest(tenantId, 'github', `/connections/${id}/repositories`, cloudRepositories, {
        query: { page: String(page) },
        accessToken,
      }),
    ),
  );
  return {
    connected: accounts.length > 0,
    incomplete: pages.some((entry) => entry.status === 'rejected'),
    hasMore: pages.some((entry) => entry.status === 'fulfilled' && entry.value.nextPage !== null),
    repositories: pages.flatMap((entry) => (entry.status === 'fulfilled' ? entry.value.items : [])),
  };
}

export async function runGitHubApiOperation(
  tenantId: string,
  connectionId: string,
  request: z.infer<typeof githubApiOperation>,
  accessToken?: string,
) {
  return cloudRequest(tenantId, 'github', `/connections/${connectionId}/operations`, z.unknown(), {
    method: 'POST',
    body: request,
    accessToken,
  });
}

export async function runGitHubGraphQLOperation(
  tenantId: string,
  connectionId: string,
  request: z.infer<typeof githubGraphQLOperation>,
  accessToken?: string,
) {
  return cloudRequest(tenantId, 'github', `/connections/${connectionId}/graphql`, z.unknown(), {
    method: 'POST',
    body: request,
    accessToken,
  });
}

async function readGitHubError(response: Response) {
  try {
    const parsed = z
      .object({ error: z.string().min(1).max(512) })
      .safeParse(JSON.parse(await readBoundedCloudResponse(response)));
    if (!parsed.success) return undefined;
    const message = parsed.data.error.trim();
    return message.startsWith('github_') || message.startsWith('invalid_github_')
      ? message
      : undefined;
  } catch {
    return undefined;
  }
}

/** Git receives a Cloud credential for the proxy; the GitHub grant remains in Jian Cloud. */
export async function cloudGitProxyAccess(tenantId: string, accessToken?: string) {
  if (accessToken) return { token: accessToken, origin: cloudOrigin };
  const link = localLinkEnabled ? await readCloudLink(tenantId) : undefined;
  if (link && !link.draft) return { token: link.token, origin: cloudOrigin };
  throw new JianCloudError(503, 'Sign in to Jian Cloud for this gateway first.');
}

export async function cloudRequest<Output>(
  tenantId: string,
  plugin: CloudPlugin,
  path: string,
  schema: z.ZodType<Output>,
  options: {
    method?: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    body?: object;
    query?: Record<string, string>;
    accessToken?: string;
  } = {},
): Promise<Output> {
  if (options.accessToken) {
    return fetchCloud(options.accessToken, `/v1/plugins/${plugin}${path}`, schema, options);
  }
  const link = localLinkEnabled ? await readCloudLink(tenantId) : undefined;
  if (!link || link.draft)
    throw new JianCloudError(503, 'Sign in to Jian Cloud for this gateway first.');
  return fetchCloud(link.token, `/v1/plugins/${plugin}${path}`, schema, options);
}

async function fetchCloud<Output>(
  token: string,
  path: string,
  schema: z.ZodType<Output>,
  options: {
    method?: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    body?: object;
    query?: Record<string, string>;
    accessToken?: string;
  } = {},
): Promise<Output> {
  const url = new URL(path, cloudOrigin);
  if (options.query) url.search = new URLSearchParams(options.query).toString();
  try {
    const response = await providerFetch(url, {
      method: options.method ?? 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        ...(options.body ? { 'content-type': 'application/json' } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    const githubError = response.ok ? undefined : await readGitHubError(response);
    if (response.status === 400)
      throw new JianCloudError(400, githubError ?? 'Jian Cloud rejected the request.');
    if (response.status === 403)
      throw new JianCloudError(
        403,
        githubError ?? 'The GitHub connection does not have permission for this operation.',
      );
    if (response.status === 404)
      throw new JianCloudError(
        404,
        githubError ?? 'The Jian Cloud connection, flow, or plugin is unavailable.',
      );
    if (response.status === 409)
      throw new JianCloudError(
        409,
        githubError ?? 'The Jian Cloud connection is not ready or needs reconnecting.',
      );
    if (response.status === 429)
      throw new JianCloudError(429, 'Too many attempts. Try again in a moment.');
    if (response.status === 413)
      throw new JianCloudError(400, 'The GitHub request body is too large.');
    if (response.status === 401)
      throw new JianCloudError(503, 'The gateway credential was rejected by Jian Cloud.');
    if (!response.ok) throw new JianCloudError(502, 'Jian Cloud could not complete the request.');
    if (response.status === 204) return schema.parse(undefined);
    const body = await readBoundedCloudResponse(response);
    return schema.parse(JSON.parse(body));
  } catch (error) {
    if (error instanceof JianCloudError) throw error;
    throw new JianCloudError(502, 'Jian Cloud is unavailable or returned an unexpected response.');
  }
}
