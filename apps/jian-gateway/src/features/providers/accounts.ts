/**
 * Owns provider account and credential operations. The Desktop catalog reads public
 * account metadata. Model discovery narrows the selection to an active account in the
 * authenticated tenant before it opens a credential. ChatGPT device sign-in uses the
 * same account writes as setup by API key.
 *
 * Credential material is encrypted and stored separately from public provider fields;
 * listing and selection must not open it. Replacement advances a persisted version so
 * dependent model caches can invalidate without exposing secrets.
 *
 * The tenant row serializes account writes. Creating or activating an account changes
 * the active account for one provider and mode in a single transaction. The partial
 * unique index enforces that invariant if another writer bypasses the service. User
 * changes publish catalog events in the same transaction as the account change.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, eq, ne } from 'drizzle-orm';
import { z } from 'zod';
import type { JianGatewayConfig } from '#gateway/config.js';
import type { JianDatabase, JianTransaction } from '#gateway/database/default.js';
import { recordGatewayChange } from '#gateway/features/events/changes.js';
import { providerKind, providerMode, providers, tenants } from '#gateway/schema.js';
import { codexTokens } from './codex-auth.js';

// Public account contracts

const providerSchema = z.enum(providerKind.enumValues);
const modeSchema = z.enum(providerMode.enumValues);
export const chatModelProviders = providerSchema.exclude(['replicate']);
export type ProviderKind = z.infer<typeof providerSchema>;
export type ProviderMode = typeof providers.$inferSelect.mode;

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

export interface ConnectProviderInput {
  provider: ProviderKind;
  mode: ProviderMode;
  credential: string;
  label?: string;
  baseUrl?: string;
}

export type ProviderAccount = z.infer<typeof providerResponse>;
type ProviderRow = typeof providers.$inferSelect;
type ProviderDatabase = JianDatabase | JianTransaction;

export interface ProviderCredentials {
  seal(scope: string, value: string): Promise<Buffer>;
  open(scope: string, envelope: Buffer): Promise<string>;
}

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

function normalizeBaseUrl(
  input: ConnectProviderInput,
  tenancyMode: JianGatewayConfig['TENANCY_MODE'],
) {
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

/** Read public account metadata without opening its credential. */
export async function listProviders(db: ProviderDatabase, tenantId: string) {
  const rows = await db
    .select(publicAccountColumns)
    .from(providers)
    .where(eq(providers.tenantId, tenantId))
    .orderBy(asc(providers.createdAt), asc(providers.id));
  return rows.map(toAccount);
}

/** Find an account only within the authenticated tenant. */
export async function findProvider(db: ProviderDatabase, tenantId: string, accountId: string) {
  const [row] = await db
    .select(publicAccountColumns)
    .from(providers)
    .where(accountScope(tenantId, accountId));
  return row ? toAccount(row) : null;
}

type NewProviderAccount = {
  id: string;
  tenantId: string;
  kind: ProviderKind;
  mode: ProviderMode;
  label: string;
  baseUrl: string | null;
  credential: Buffer;
};

async function prepareActiveAccount(
  credentials: ProviderCredentials,
  tenantId: string,
  kind: ProviderKind,
  mode: ProviderMode,
  label: string,
  baseUrl: string | null,
  clearCredential: string,
) {
  const id = randomUUID();
  const credential = await credentials.seal(credentialScope(tenantId, id), clearCredential);
  return { id, tenantId, kind, mode, label, baseUrl, credential } satisfies NewProviderAccount;
}

async function insertActiveAccount(tx: JianTransaction, account: NewProviderAccount) {
  // The partial unique index requires deactivating the former account first. Keep both
  // changes in one transaction so readers never observe a provider with no active row.
  await tx
    .update(providers)
    .set({ active: false })
    .where(activeAccountsInGroup(account.tenantId, account.kind, account.mode));

  const [created] = await tx.insert(providers).values(account).returning(publicAccountColumns);
  if (!created) throw new Error('The provider account was not returned by PostgreSQL.');

  await recordGatewayChange(tx, account.tenantId, {
    resource: 'providers',
    action: 'created',
    id: account.id,
  });
  return toAccount(created);
}

async function replaceAccountCredential(
  tx: JianTransaction,
  tenantId: string,
  id: string,
  credential: Buffer,
) {
  const [account] = await tx
    .update(providers)
    .set({ credential, credentialVersion: randomUUID() })
    .where(accountScope(tenantId, id))
    .returning(publicAccountColumns);
  if (!account) return null;

  await recordGatewayChange(tx, tenantId, { resource: 'providers', action: 'updated', id });
  return toAccount(account);
}

/** Connect a provider API key or supported Claude Code subscription credential. */
export async function connectProvider(
  db: JianDatabase,
  credentials: ProviderCredentials,
  tenancyMode: JianGatewayConfig['TENANCY_MODE'],
  tenantId: string,
  input: ConnectProviderInput,
) {
  if (input.mode === 'subscription' && input.provider !== 'anthropic') {
    throw new InvalidProviderError(
      input.provider === 'openai'
        ? 'Connect ChatGPT subscription through device sign-in.'
        : 'Subscription sign-in is not available for this provider.',
    );
  }

  const clearCredential = normalizeCredential(input.provider, input.mode, input.credential);
  const label = input.label === undefined ? labels[input.provider] : normalizeLabel(input.label);
  const baseUrl = normalizeBaseUrl(input, tenancyMode);
  const newAccount = await prepareActiveAccount(
    credentials,
    tenantId,
    input.provider,
    input.mode,
    label,
    baseUrl,
    clearCredential,
  );

  return db.transaction(async (tx) => {
    await tx.insert(tenants).values({ id: tenantId }).onConflictDoNothing();
    await lockTenantForProviderWrites(tx, tenantId);
    return insertActiveAccount(tx, newAccount);
  });
}

/** Change only the public display label. */
export async function renameProvider(
  db: JianDatabase,
  tenantId: string,
  id: string,
  input: string,
) {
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

/** Replace an account credential and advance its cache version. */
export async function reconnectProvider(
  db: JianDatabase,
  credentials: ProviderCredentials,
  tenantId: string,
  id: string,
  input: string,
) {
  const current = await findProvider(db, tenantId, id);
  if (!current) return null;

  const clearCredential = normalizeCredential(current.provider, current.mode, input);
  const credential = await credentials.seal(credentialScope(tenantId, id), clearCredential);
  return db.transaction((tx) => replaceAccountCredential(tx, tenantId, id, credential));
}

/**
 * Save a device-login result in the transaction that also completes the login. The caller holds
 * the tenant provider-write lock before its login row lock so account changes serialize with
 * setup, activation, and reconnect.
 */
export async function connectCodex(
  tx: JianTransaction,
  credentials: ProviderCredentials,
  tenantId: string,
  tokens: z.infer<typeof codexTokens>,
  accountId?: string,
) {
  const value = normalizeCredential('openai', 'subscription', JSON.stringify(tokens));

  if (accountId) {
    const current = await findProvider(tx, tenantId, accountId);
    if (!current) return null;
    if (current.provider !== 'openai' || current.mode !== 'subscription') return null;

    const credential = await credentials.seal(credentialScope(tenantId, accountId), value);
    return replaceAccountCredential(tx, tenantId, accountId, credential);
  }

  const newAccount = await prepareActiveAccount(
    credentials,
    tenantId,
    'openai',
    'subscription',
    'ChatGPT',
    null,
    value,
  );
  return insertActiveAccount(tx, newAccount);
}

/** Make the selected account the only active account for its provider and mode. */
export async function activateProvider(db: JianDatabase, tenantId: string, id: string) {
  return db.transaction(async (tx) => {
    if (!(await lockTenantForProviderWrites(tx, tenantId))) return null;

    const scope = accountScope(tenantId, id);
    const [target] = await tx.select(publicAccountColumns).from(providers).where(scope);
    if (!target) return null;
    if (target.active) return toAccount(target);

    await tx
      .update(providers)
      .set({ active: false })
      .where(and(activeAccountsInGroup(tenantId, target.kind, target.mode), ne(providers.id, id)));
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

/** Revoke an account after serializing against activation and device-login completion. */
export async function revokeProvider(db: JianDatabase, tenantId: string, id: string) {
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

export async function openProviderCredential(
  credentials: ProviderCredentials,
  account: ProviderRow,
) {
  return credentials.open(credentialScope(account.tenantId, account.id), account.credential);
}

/**
 * Rotate refresh tokens exclusively per account. The row lock lets concurrent callers use the
 * first request's refreshed tokens. Reconnect and revoke wait for this update to finish.
 */
export async function refreshCodexAccount(
  db: JianDatabase,
  credentials: ProviderCredentials,
  account: ProviderRow,
  refresh: (credential: string) => Promise<{ accessToken: string; next?: string }>,
) {
  return db.transaction(async (tx) => {
    const scope = and(accountScope(account.tenantId, account.id), eq(providers.active, true));
    const [current] = await tx.select().from(providers).where(scope).for('update');
    if (!current) throw new ProviderSelectionError('The ChatGPT account is no longer active.');

    const { accessToken, next } = await refresh(await openProviderCredential(credentials, current));
    if (!next) return { token: accessToken, version: current.credentialVersion };

    const version = randomUUID();
    const credential = await credentials.seal(credentialScope(current.tenantId, current.id), next);
    await tx.update(providers).set({ credential, credentialVersion: version }).where(scope);

    // Model caches key by this persisted version, so silent rotation needs no catalog event.
    return { token: accessToken, version };
  });
}
