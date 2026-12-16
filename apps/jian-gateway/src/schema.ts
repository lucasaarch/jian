/**
 * The active Gateway's PostgreSQL schema. Drizzle uses these declarations for queries and
 * migration generation. The jian namespace has its own migration history and can be created
 * in a database that still contains the previous Gateway's public tables.
 *
 * Agents, provider accounts and in-progress device logins belong to a tenant.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const jian = pgSchema('jian');
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const tenants = jian.table(
  'tenants',
  {
    id: text('id').primaryKey(),
    createdAt: createdAt(),
    agentSetupComplete: boolean('agent_setup_complete').notNull().default(false),
  },
  (table) => [check('tenants_id_format', sql`${table.id} ~ '^[a-z0-9]{1,48}$'`)],
);

const tenantId = () =>
  text('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });
const encryptedBytes = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

export const agents = jian.table(
  'agents',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    name: text('name').notNull(),
    instructions: text('instructions').notNull().default(''),
    avatar: text('avatar'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('agents_tenant_created').on(table.tenantId, table.createdAt, table.id),
    unique('agents_tenant_id_unique').on(table.tenantId, table.id),
    // Spell out the data URL separator so drizzle-kit keeps the CHECK in one SQL statement.
    check(
      'agents_avatar_format',
      sql`${table.avatar} IS NULL OR ${table.avatar} LIKE 'bot:%' OR (
        octet_length(${table.avatar}) <= 100000 AND
        ${table.avatar} ~ ('^data:image/(jpeg|png|webp)' || chr(59) || 'base64,[A-Za-z0-9+/]+={0,2}$')
      )`,
    ),
  ],
);

export const providerKind = jian.enum('provider_kind', [
  'openai',
  'anthropic',
  'google',
  'openrouter',
  'groq',
  'xai',
  'openai-compatible',
  'replicate',
]);
export const providerMode = jian.enum('provider_mode', ['api', 'subscription']);

export const defaultField = jian.enum('default_field', [
  'conversationModel',
  'webSearchProvider',
  'audioAccountId',
  'liveVoice',
  'speech',
  'imageGenerationModel',
]);

export const defaultSearchProvider = jian.enum('default_search_provider', ['tavily', 'brave']);

/**
 * A missing agent row inherits the tenant's value. A present row with no value
 * explicitly clears it. A null agent ID designates the tenant-wide default.
 */
export const defaultSelections = jian.table(
  'default_selections',
  {
    tenantId: tenantId(),
    agentId: uuid('agent_id'),
    field: defaultField('field').notNull(),
    accountId: uuid('account_id'),
    provider: providerKind('provider'),
    modelId: text('model_id'),
    searchProvider: defaultSearchProvider('search_provider'),
    voiceId: text('voice_id'),
    language: text('language'),
    voiceDisabled: boolean('voice_disabled').notNull().default(false),
  },
  (table) => [
    unique('default_selections_scope')
      .on(table.tenantId, table.agentId, table.field)
      .nullsNotDistinct(),
    foreignKey({
      columns: [table.tenantId, table.agentId],
      foreignColumns: [agents.tenantId, agents.id],
    }).onDelete('cascade'),
  ],
);

export const gatewayChangeResource = jian.enum('gateway_change_resource', [
  'agents',
  'providers',
  'defaults',
]);
export const gatewayChangeAction = jian.enum('gateway_change_action', [
  'created',
  'updated',
  'deleted',
]);

export const gatewayEventCursors = jian.table('gateway_event_cursors', {
  tenantId: tenantId().primaryKey(),
  cursor: bigint('cursor', { mode: 'bigint' }).notNull(),
});

/** Committed catalog changes in tenant-local cursor order. */
export const gatewayChangeEvents = jian.table(
  'gateway_change_events',
  {
    tenantId: tenantId(),
    cursor: bigint('cursor', { mode: 'bigint' }).notNull(),
    resource: gatewayChangeResource('resource').notNull(),
    action: gatewayChangeAction('action').notNull(),
    id: uuid('resource_id'),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.cursor] })],
);

/** The credential is sealed against the tenant and account ID before the row is written. */
export const providers = jian.table(
  'providers',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    kind: providerKind('kind').notNull(),
    mode: providerMode('mode').notNull(),
    label: text('label').notNull(),
    baseUrl: text('base_url'),
    active: boolean('active').notNull().default(true),
    credential: encryptedBytes('credential').notNull(),
    credentialVersion: uuid('credential_version').notNull().defaultRandom(),
    createdAt: createdAt(),
  },
  (table) => [
    index('providers_tenant_created').on(table.tenantId, table.createdAt, table.id),
    uniqueIndex('providers_active_per_kind_mode')
      .on(table.tenantId, table.kind, table.mode)
      .where(sql`${table.active}`),
  ],
);

export const deviceLoginStatus = jian.enum('provider_device_login_status', [
  'pending',
  'connected',
  'failed',
]);

/** A durable sign-in challenge and its polling claim, shared by all replicas. */
export const providerDeviceLogins = jian.table(
  'provider_device_logins',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    accountId: uuid('account_id'),
    challenge: encryptedBytes('challenge'),
    intervalMs: integer('interval_ms').notNull(),
    nextPollAt: timestamp('next_poll_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    status: deviceLoginStatus('status').notNull().default('pending'),
    resultAccountId: uuid('result_account_id'),
    error: text('error'),
  },
  (table) => [
    index('provider_device_logins_tenant_status').on(table.tenantId, table.status),
    index('provider_device_logins_poll').on(table.status, table.nextPollAt),
    index('provider_device_logins_expiration').on(table.expiresAt),
  ],
);
