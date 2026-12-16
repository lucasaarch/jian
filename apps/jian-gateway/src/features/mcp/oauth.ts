/**
 * Authenticate a custom HTTP MCP server using the SDK's authorization
 * discovery, registration and PKCE exchange. The Desktop provides a
 * one-time loopback callback. The Gateway persists and seals the challenge
 * and refresh credentials, so either replica can complete authorization.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import {
  auth,
  type OAuthAuthorizationServerInformation,
  type OAuthClientInformation,
  type OAuthClientProvider,
  type OAuthTokens,
} from '@ai-sdk/mcp';
import { and, eq, lt, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { config } from '#gateway/config.js';
import { credentials } from '#gateway/credentials.js';
import { db } from '#gateway/database/default.js';
import { providerFetch } from '#gateway/features/providers/transport.js';
import { ensureTenantRow } from '#gateway/features/tenants.js';
import { mcpConnections, mcpOAuthSessions as sessions } from '#gateway/schema.js';
import { saveMcpConnection } from './connections.js';
import type { completeMcpOAuthSchema, startMcpOAuthSchema } from './protocol.js';

export class McpOAuthError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 502,
    message: string,
  ) {
    super(message);
  }
}

type Startup = z.infer<typeof startMcpOAuthSchema>;
type Callback = z.infer<typeof completeMcpOAuthSchema>;
type Owned = { tenantId: string; id: string };
type Session = Startup & {
  state: string;
  resourceMetadata?: string;
  requestedScope?: string;
  verifier?: string;
  client?: OAuthClientInformation;
  authorization?: OAuthAuthorizationServerInformation;
  tokens?: OAuthTokens;
  tokenExpiresAt?: number;
};

function scope({ tenantId, id }: Owned) {
  return `mcp-oauth:${tenantId}:${id}`;
}

function query({ tenantId, id }: Owned) {
  return and(eq(sessions.tenantId, tenantId), eq(sessions.id, id));
}

async function seal(owner: Owned, data: Session) {
  return credentials.seal(scope(owner), JSON.stringify(data));
}

async function open(row: typeof sessions.$inferSelect) {
  return JSON.parse(await credentials.open(scope(row), row.data)) as Session;
}

function safeUrl(value: string | URL) {
  const url = new URL(value);
  const local =
    config.TENANCY_MODE === 'local' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.hash ||
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
  )
    throw new McpOAuthError(400, 'OAuth requires HTTPS endpoints or a local loopback server.');
  return url;
}

/** A protected MCP endpoint can advertise a resource document and its required scopes. */
async function discoverChallenge(data: Session) {
  const endpoint = safeUrl(data.url);
  const response = await providerFetch(
    endpoint,
    {
      method: 'POST',
      headers: { accept: 'application/json,text/event-stream', 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'Jian', version: '1.0' },
        },
      }),
      signal: AbortSignal.timeout(5500),
    },
    config.TENANCY_MODE === 'cloud',
  ).catch(() => undefined);
  if (!response) return;
  await response.body?.cancel().catch(() => {});
  if (response.status !== 401) return;

  const header = response.headers.get('www-authenticate')?.slice(0, 8192);
  const bearer = /(?:^|,)\s*Bearer\s+(.+)/i.exec(header ?? '')?.[1];
  if (!bearer) return;
  const metadata = /(?:^|,)\s*resource_metadata\s*=\s*"([^"]+)"/i.exec(bearer)?.[1];
  const scope = /(?:^|,)\s*scope\s*=\s*"([^"]+)"/i.exec(bearer)?.[1];
  if (metadata && URL.canParse(metadata)) {
    const url = safeUrl(metadata);
    if (url.origin !== endpoint.origin)
      throw new McpOAuthError(400, 'The MCP resource document must use the server’s origin.');
    data.resourceMetadata = url.href;
  }
  if (scope) data.requestedScope = scope.slice(0, 2048);
}

function clientProvider(session: Session, onRedirect?: (url: string) => void): OAuthClientProvider {
  return {
    redirectUrl: session.redirectUri,
    clientMetadata: {
      client_name: 'Jian',
      redirect_uris: [session.redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    state: () => session.state,
    storedState: () => session.state,
    clientInformation: () => session.client,
    saveClientInformation: (client) => {
      session.client = client;
    },
    isClientInformationDynamicallyRegistered: () => Boolean(session.client),
    authorizationServerInformation: () => session.authorization,
    saveAuthorizationServerInformation: (authorization) => {
      session.authorization = authorization;
    },
    validateAuthorizationServerURL: (_server, url) => {
      safeUrl(url);
    },
    saveCodeVerifier: (verifier) => {
      session.verifier = verifier;
    },
    codeVerifier: () => {
      if (!session.verifier) throw new McpOAuthError(409, 'Start a new MCP sign-in.');
      return session.verifier;
    },
    tokens: () => session.tokens,
    saveTokens: (tokens) => {
      session.tokens = {
        ...tokens,
        refresh_token: tokens.refresh_token ?? session.tokens?.refresh_token,
      };
      session.tokenExpiresAt =
        tokens.expires_in === undefined ? undefined : Date.now() + tokens.expires_in * 1000;
    },
    redirectToAuthorization: (value) => {
      if (!onRedirect) throw new McpOAuthError(409, 'Reconnect this MCP server.');
      onRedirect(safeUrl(value).href);
    },
  };
}

async function authorize(session: Session, callback?: Callback, redirect?: (url: string) => void) {
  const signal = AbortSignal.timeout(18_000);
  try {
    return await auth(clientProvider(session, redirect), {
      serverUrl: safeUrl(session.url),
      authorizationCode: callback?.code,
      callbackState: callback?.state,
      callbackIssuer: callback?.issuer,
      scope: session.requestedScope,
      resourceMetadataUrl: session.resourceMetadata ? new URL(session.resourceMetadata) : undefined,
      fetchFn: (input, init) => {
        safeUrl(input instanceof Request ? input.url : String(input));
        return providerFetch(
          input,
          {
            ...init,
            redirect: 'error',
            signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : [])]),
          },
          config.TENANCY_MODE === 'cloud',
        );
      },
    });
  } catch (error) {
    if (error instanceof McpOAuthError) throw error;
    throw new McpOAuthError(502, 'Could not authorize with this MCP server.');
  }
}

export async function startMcpOAuth(tenantId: string, input: Startup) {
  const id = randomUUID();
  const existing = await db
    .select({ name: mcpConnections.name })
    .from(mcpConnections)
    .where(and(eq(mcpConnections.tenantId, tenantId), eq(mcpConnections.name, input.name)))
    .limit(1);
  if (existing.length) throw new McpOAuthError(409, 'This MCP server name is already used.');

  let authorizationUrl: string | undefined;
  const data: Session = { ...input, state: randomBytes(32).toString('hex') };
  await discoverChallenge(data);
  const result = await authorize(data, undefined, (url) => {
    authorizationUrl = url;
  });
  if (result !== 'REDIRECT' || !authorizationUrl)
    throw new McpOAuthError(502, 'This MCP server did not offer an OAuth authorization flow.');

  const expiry = new Date(Date.now() + 10 * 60_000);
  const envelope = await seal({ id, tenantId }, data);
  const [saved] = await db.transaction(async (tx) => {
    await ensureTenantRow(tx, tenantId);
    await tx
      .delete(sessions)
      .where(
        and(
          eq(sessions.tenantId, tenantId),
          eq(sessions.connected, false),
          lt(sessions.expiresAt, sql`clock_timestamp()`),
        ),
      );
    return tx
      .insert(sessions)
      .values({
        id,
        tenantId,
        name: input.name,
        data: envelope,
        expiresAt: expiry,
      })
      .onConflictDoUpdate({
        target: [sessions.tenantId, sessions.name],
        set: { id, data: envelope, expiresAt: expiry },
        setWhere: eq(sessions.connected, false),
      })
      .returning({ id: sessions.id });
  });
  if (!saved) throw new McpOAuthError(409, 'A connection already uses this name.');
  return { id, authorizationUrl };
}

export async function completeMcpOAuth(owner: Owned, input: Callback) {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(sessions).where(query(owner)).for('update');
    if (!row) throw new McpOAuthError(404, 'MCP sign-in was not found.');
    const data = await open(row);
    if (data.state !== input.state)
      throw new McpOAuthError(400, 'Invalid MCP OAuth callback state.');
    if (row.connected) return { name: row.name };
    if (row.expiresAt <= new Date()) throw new McpOAuthError(409, 'Start a new MCP sign-in.');

    if ((await authorize(data, input)) !== 'AUTHORIZED' || !data.tokens)
      throw new McpOAuthError(502, 'The MCP server did not issue a credential.');
    const inserted = await saveMcpConnection(tx, owner.tenantId, {
      name: data.name,
      url: data.url,
      oauthId: owner.id,
    });
    if (!inserted)
      throw new McpOAuthError(
        409,
        'This MCP server name is already used or the connection limit was reached.',
      );
    await tx
      .update(sessions)
      .set({
        connected: true,
        data: await seal(owner, { ...data, verifier: undefined }),
      })
      .where(query(owner));
    return { name: data.name };
  });
}

export async function readMcpOAuthToken(owner: Owned, expectedUrl: string, rejectedToken?: string) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(sessions)
      .where(and(query(owner), eq(sessions.connected, true)))
      .for('update');
    if (!row) return undefined;
    const state = await open(row);
    if (state.url !== expectedUrl || !state.tokens) return undefined;
    if (
      (!rejectedToken || rejectedToken !== state.tokens.access_token) &&
      (state.tokenExpiresAt === undefined || state.tokenExpiresAt > Date.now() + 20_000)
    )
      return state.tokens.access_token;
    if (!state.tokens.refresh_token) return undefined;

    // One row lock serializes refresh-token rotation across Gateway replicas.
    if ((await authorize(state)) !== 'AUTHORIZED') return undefined;
    await tx
      .update(sessions)
      .set({ data: await seal(owner, state) })
      .where(query(owner));
    return state.tokens.access_token;
  });
}
