/**
 * Owns provider accounts and credentials for `/v1/providers`. The Desktop catalog
 * and account management routes read public account metadata. Model discovery narrows
 * the selection to an active account in the authenticated tenant before it opens a
 * credential. ChatGPT device sign-in uses the same account writes as setup by API key.
 *
 * The tenant row serializes account writes. Creating or activating an account changes
 * the active account for one provider and mode in a single transaction. The partial
 * unique index enforces that invariant if another writer bypasses the service. User
 * changes publish catalog events in the same transaction as the account change.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, eq, ne } from 'drizzle-orm';
import type { FastifySchema } from 'fastify';
import { z } from 'zod';
import type { JianGatewayConfig } from '#gateway/config.js';
import type { createCredentials } from '#gateway/credentials.js';
import type { JianDatabase, JianTransaction } from '#gateway/database.js';
import { recordGatewayChange } from '#gateway/features/events.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '#gateway/routes.js';
import { providerKind, providerMode, providers, tenants } from '#gateway/schema.js';
import { codexTokens } from './codex-auth.js';

// Public account contracts

const providerSchema = z.enum(providerKind.enumValues);
const modeSchema = z.enum(providerMode.enumValues);
export const chatModelProviders = providerSchema.exclude(['replicate']);
type ProviderKind = z.infer<typeof providerSchema>;

const labels: Record<ProviderKind, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Gemini',
  openrouter: 'OpenRouter',
  groq: 'Groq',
  xai: 'xAI',
  replicate: 'Replicate',
  'openai-compatible': 'OpenAI-compatible server',
};

export const providerSummary = z.object({
  id: z.uuid(),
  provider: providerSchema,
  mode: modeSchema,
  label: z.string(),
  active: z.boolean(),
});

export const providerResponse = providerSummary.extend({
  credentialKind: z.enum(['api-key', 'subscription-token']),
  createdAt: z.iso.datetime(),
  baseUrl: z.string().nullable(),
});

const credentialInput = z.string().min(1).max(16_384);
const connectBody = z.object({
  provider: providerSchema,
  mode: modeSchema,
  credential: credentialInput,
  label: z.string().max(60).optional(),
  baseUrl: z.string().max(500).optional(),
});
const providerParams = z.object({ id: z.uuid() });

type ProviderAccount = z.infer<typeof providerResponse>;
type ProviderRow = typeof providers.$inferSelect;
type ProviderMode = ProviderRow['mode'];
type ConnectProvider = z.infer<typeof connectBody>;
type Credentials = ReturnType<typeof createCredentials>;
type ProviderDatabase = JianDatabase | JianTransaction;

export class InvalidProviderError extends Error {}
export class ProviderSelectionError extends Error {}

const publicAccountColumns = {
  id: providers.id,
  kind: providers.kind,
  mode: providers.mode,
  label: providers.label,
  active: providers.active,
  createdAt: providers.createdAt,
  baseUrl: providers.baseUrl,
};

function toAccount(
  row: Omit<ProviderRow, 'tenantId' | 'credential' | 'credentialVersion'>,
): ProviderAccount {
  return {
    id: row.id,
    provider: row.kind,
    mode: row.mode,
    credentialKind: row.mode === 'api' ? 'api-key' : 'subscription-token',
    label: row.label,
    active: row.active,
    createdAt: row.createdAt.toISOString(),
    baseUrl: row.baseUrl,
  };
}

function credentialScope(tenantId: string, accountId: string) {
  return `provider:${tenantId}:${accountId}`;
}

function accountScope(tenantId: string, accountId: string) {
  return and(eq(providers.tenantId, tenantId), eq(providers.id, accountId));
}

function activeAccountsInGroup(tenantId: string, kind: ProviderKind, mode: ProviderMode) {
  return and(
    eq(providers.tenantId, tenantId),
    eq(providers.kind, kind),
    eq(providers.mode, mode),
    eq(providers.active, true),
  );
}

// Account input

function normalizeLabel(value: string) {
  const label = value.trim();
  if (
    !label ||
    label.length > 60 ||
    [...label].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  ) {
    throw new InvalidProviderError(
      'Label must be 1 to 60 characters and contain no control characters.',
    );
  }
  return label;
}

function normalizeCredential(kind: ProviderKind, mode: ProviderMode, input: string) {
  const credential = input.trim();
  if (credential.length < 8 || credential.length > 16_384 || /[\r\n]/.test(credential)) {
    throw new InvalidProviderError('Credential must be between 8 and 16384 characters.');
  }
  if (kind === 'anthropic') {
    const expected = mode === 'api' ? 'sk-ant-api' : 'sk-ant-oat';
    if (!credential.startsWith(expected)) {
      throw new InvalidProviderError(
        mode === 'api'
          ? 'Claude API connection requires an Anthropic API key.'
          : 'Claude subscription requires a Claude Code setup token.',
      );
    }
  }
  if (kind === 'openai' && mode === 'subscription') {
    try {
      return JSON.stringify(codexTokens.parse(JSON.parse(credential)));
    } catch {
      throw new InvalidProviderError('ChatGPT sign-in returned an invalid token set.');
    }
  }
  return credential;
}

function normalizeBaseUrl(input: ConnectProvider, tenancyMode: JianGatewayConfig['TENANCY_MODE']) {
  if (input.provider !== 'openai-compatible') return null;

  const url = URL.parse(input.baseUrl?.trim() ?? '');
  if (
    !url ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new InvalidProviderError(
      'Provide an HTTP or HTTPS base URL without credentials, query or fragment.',
    );
  }
  if (tenancyMode === 'cloud' && url.protocol !== 'https:') {
    throw new InvalidProviderError('Cloud connections require an HTTPS base URL.');
  }
  return url.href.replace(/\/+$/, '');
}

// Account operations

/**
 * Serialize account activation, defaults validation and device-login capacity for
 * one tenant. Acquire this lock before touching the dependent rows. NO KEY UPDATE
 * lets event writes acquire the foreign key's key-share lock on the same tenant.
 * Return false if the tenant row does not exist.
 */
export async function lockTenantForProviderWrites(tx: JianTransaction, tenantId: string) {
  const [tenant] = await tx
    .select({ id: tenants.id })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .for('no key update');
  return Boolean(tenant);
}

/** Select an active account without opening its credential. Omit the ID only when unambiguous. */
export async function selectActiveProvider(
  db: ProviderDatabase,
  tenantId: string,
  provider: ProviderKind,
  accountId?: string,
) {
  const [account, alternate] = await db
    .select()
    .from(providers)
    .where(
      and(
        eq(providers.tenantId, tenantId),
        eq(providers.kind, provider),
        eq(providers.active, true),
        accountId ? eq(providers.id, accountId) : undefined,
      ),
    )
    .limit(2);

  if (!account) throw new ProviderSelectionError(`No active ${provider} account is connected.`);
  if (alternate) throw new ProviderSelectionError(`Choose an active ${provider} account.`);
  return account;
}

/** Accept a transaction when a device login needs to save its result with the account. */
export function createProviders(
  db: ProviderDatabase,
  credentials: Credentials,
  tenancyMode: JianGatewayConfig['TENANCY_MODE'],
) {
  async function list(tenantId: string) {
    const rows = await db
      .select(publicAccountColumns)
      .from(providers)
      .where(eq(providers.tenantId, tenantId))
      .orderBy(asc(providers.createdAt), asc(providers.id));
    return rows.map(toAccount);
  }

  async function find(tenantId: string, accountId: string) {
    const [row] = await db
      .select(publicAccountColumns)
      .from(providers)
      .where(accountScope(tenantId, accountId));
    return row ? toAccount(row) : null;
  }

  async function addActiveAccount(
    tenantId: string,
    kind: ProviderKind,
    mode: ProviderMode,
    label: string,
    baseUrl: string | null,
    clearCredential: string,
  ) {
    const id = randomUUID();
    const credential = await credentials.seal(credentialScope(tenantId, id), clearCredential);

    return db.transaction(async (tx) => {
      await tx.insert(tenants).values({ id: tenantId }).onConflictDoNothing();
      await lockTenantForProviderWrites(tx, tenantId);

      // The partial unique index requires deactivating the former account first.
      await tx
        .update(providers)
        .set({ active: false })
        .where(activeAccountsInGroup(tenantId, kind, mode));

      const [created] = await tx
        .insert(providers)
        .values({
          id,
          tenantId,
          kind,
          mode,
          label,
          baseUrl,
          credential,
        })
        .returning(publicAccountColumns);
      if (!created) throw new Error('The provider account was not returned by PostgreSQL.');

      await recordGatewayChange(tx, tenantId, { resource: 'providers', action: 'created', id });
      return toAccount(created);
    });
  }

  async function connect(tenantId: string, input: ConnectProvider) {
    if (input.mode === 'subscription' && input.provider !== 'anthropic') {
      throw new InvalidProviderError(
        input.provider === 'openai'
          ? 'Connect ChatGPT subscription through device sign-in.'
          : 'Subscription sign-in is not available for this provider.',
      );
    }

    const credential = normalizeCredential(input.provider, input.mode, input.credential);
    const label = input.label === undefined ? labels[input.provider] : normalizeLabel(input.label);
    const baseUrl = normalizeBaseUrl(input, tenancyMode);
    return addActiveAccount(tenantId, input.provider, input.mode, label, baseUrl, credential);
  }

  async function rename(tenantId: string, id: string, input: string) {
    const label = normalizeLabel(input);
    return db.transaction(async (tx) => {
      const [account] = await tx
        .update(providers)
        .set({ label })
        .where(accountScope(tenantId, id))
        .returning(publicAccountColumns);
      if (!account) return null;
      await recordGatewayChange(tx, tenantId, { resource: 'providers', action: 'updated', id });
      return toAccount(account);
    });
  }

  async function reconnect(tenantId: string, id: string, input: string) {
    const current = await find(tenantId, id);
    if (!current) return null;

    const value = normalizeCredential(current.provider, current.mode, input);
    const credential = await credentials.seal(credentialScope(tenantId, id), value);
    return db.transaction(async (tx) => {
      const [account] = await tx
        .update(providers)
        .set({ credential, credentialVersion: randomUUID() })
        .where(accountScope(tenantId, id))
        .returning(publicAccountColumns);
      if (!account) return null;
      await recordGatewayChange(tx, tenantId, { resource: 'providers', action: 'updated', id });
      return toAccount(account);
    });
  }

  async function connectCodex(
    tenantId: string,
    tokens: z.infer<typeof codexTokens>,
    accountId?: string,
  ) {
    const value = JSON.stringify(tokens);
    return accountId
      ? reconnect(tenantId, accountId, value)
      : addActiveAccount(tenantId, 'openai', 'subscription', 'ChatGPT', null, value);
  }

  async function activate(tenantId: string, id: string) {
    return db.transaction(async (tx) => {
      if (!(await lockTenantForProviderWrites(tx, tenantId))) return null;

      const scope = accountScope(tenantId, id);
      const [target] = await tx.select(publicAccountColumns).from(providers).where(scope);
      if (!target) return null;
      if (target.active) return toAccount(target);

      await tx
        .update(providers)
        .set({ active: false })
        .where(
          and(activeAccountsInGroup(tenantId, target.kind, target.mode), ne(providers.id, id)),
        );
      const [account] = await tx
        .update(providers)
        .set({ active: true })
        .where(scope)
        .returning(publicAccountColumns);
      if (!account) return null;
      await recordGatewayChange(tx, tenantId, { resource: 'providers', action: 'updated', id });
      return toAccount(account);
    });
  }

  async function revoke(tenantId: string, id: string) {
    return db.transaction(async (tx) => {
      if (!(await lockTenantForProviderWrites(tx, tenantId))) return false;

      const deleted = await tx
        .delete(providers)
        .where(accountScope(tenantId, id))
        .returning({ id: providers.id });
      if (!deleted.length) return false;
      await recordGatewayChange(tx, tenantId, { resource: 'providers', action: 'deleted', id });
      return true;
    });
  }

  async function openCredential(account: ProviderRow) {
    return credentials.open(credentialScope(account.tenantId, account.id), account.credential);
  }

  /**
   * Rotating a refresh token is exclusive per account. Reading the encrypted value
   * under the same row lock lets a concurrent caller use the tokens already refreshed
   * by the first one. A manual reconnect or revoke waits for that update to finish.
   */
  async function refreshCodex(
    account: ProviderRow,
    refresh: (credential: string) => Promise<{ accessToken: string; next?: string }>,
  ) {
    return db.transaction(async (tx) => {
      const scope = and(accountScope(account.tenantId, account.id), eq(providers.active, true));
      const [current] = await tx.select().from(providers).where(scope).for('update');
      if (!current) throw new ProviderSelectionError('The ChatGPT account is no longer active.');

      const { accessToken, next } = await refresh(await openCredential(current));
      if (!next) return { token: accessToken, version: current.credentialVersion };

      const version = randomUUID();
      const credential = await credentials.seal(
        credentialScope(current.tenantId, current.id),
        next,
      );
      await tx.update(providers).set({ credential, credentialVersion: version }).where(scope);

      // Model caches key by this persisted version, so silent rotation needs no catalog event.
      return { token: accessToken, version };
    });
  }

  return {
    list,
    find,
    connect,
    rename,
    reconnect,
    connectCodex,
    activate,
    revoke,
    select: (tenantId: string, provider: ProviderKind, accountId?: string) =>
      selectActiveProvider(db, tenantId, provider, accountId),
    openCredential,
    refreshCodex,
  };
}

// HTTP endpoints

function endpoint<const Schema extends FastifySchema>(
  schema: Schema,
  handler: RouteHandler<NoInfer<Schema>>,
) {
  return { schema, handler };
}

const accountResponse = {
  ...tenantRouteErrorResponses,
  200: providerResponse,
  404: errorResponseSchema,
};

export function createProviderEndpoints(accounts: ReturnType<typeof createProviders>) {
  return {
    listProviders: endpoint(
      {
        operationId: 'listProviders',
        summary: 'List connected provider accounts',
        response: { 200: z.array(providerResponse), 401: errorResponseSchema },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        return accounts.list(request.tenantId);
      },
    ),
    connectProvider: endpoint(
      {
        operationId: 'connectProvider',
        summary: 'Connect a provider account',
        body: connectBody,
        response: { ...tenantRouteErrorResponses, 201: providerResponse },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          return reply.code(201).send(await accounts.connect(request.tenantId, request.body));
        } catch (error) {
          if (error instanceof InvalidProviderError)
            return reply.code(400).send({ error: error.message });
          throw error;
        }
      },
    ),
    reconnectProvider: endpoint(
      {
        operationId: 'reconnectProvider',
        summary: 'Replace credentials for a connected account',
        params: providerParams,
        body: z.object({ credential: credentialInput }),
        response: accountResponse,
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          const account = await accounts.reconnect(
            request.tenantId,
            request.params.id,
            request.body.credential,
          );
          return account ?? reply.code(404).send(httpError.notFound);
        } catch (error) {
          if (error instanceof InvalidProviderError)
            return reply.code(400).send({ error: error.message });
          throw error;
        }
      },
    ),
    updateProvider: endpoint(
      {
        operationId: 'updateProvider',
        summary: 'Edit a provider account label',
        params: providerParams,
        body: z.object({ label: z.string().min(1).max(60) }),
        response: accountResponse,
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        try {
          const account = await accounts.rename(
            request.tenantId,
            request.params.id,
            request.body.label,
          );
          return account ?? reply.code(404).send(httpError.notFound);
        } catch (error) {
          if (error instanceof InvalidProviderError)
            return reply.code(400).send({ error: error.message });
          throw error;
        }
      },
    ),
    activateProvider: endpoint(
      {
        operationId: 'activateProvider',
        summary: 'Activate a provider account',
        params: providerParams,
        response: { 200: providerResponse, 401: errorResponseSchema, 404: errorResponseSchema },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        const account = await accounts.activate(request.tenantId, request.params.id);
        return account ?? reply.code(404).send(httpError.notFound);
      },
    ),
    revokeProvider: endpoint(
      {
        operationId: 'revokeProvider',
        summary: 'Revoke a provider account and delete its credential',
        params: providerParams,
        response: { 204: z.null(), 401: errorResponseSchema, 404: errorResponseSchema },
      },
      async (request, reply) => {
        if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
        if (!(await accounts.revoke(request.tenantId, request.params.id))) {
          return reply.code(404).send(httpError.notFound);
        }
        return reply.code(204).send(null);
      },
    ),
  };
}
