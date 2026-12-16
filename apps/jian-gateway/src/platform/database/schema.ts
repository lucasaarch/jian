/**
 * PostgreSQL schema for the retired Gateway composition. Retained for reference and regression
 * tests. The active Gateway uses src/schema.ts and a separate migration journal.
 *
 * Tenant-owned tables carry a tenant ID so queries can scope rows before reading or changing
 * them. Composite foreign keys also enforce ownership where a row references another tenant
 * or agent resource. Some columns retain the SQL name profile_id for existing installations
 * and now reference agents. Keep those names aligned with their migrations.
 *
 * Use columns for values the Gateway filters, sorts, or constrains. JSONB holds records read
 * as a unit, such as frozen model choices, protocol payloads, and encrypted envelopes.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type {
  ControlRequest,
  ControlSteering,
  ControlWorker,
  Objective,
  Protection,
} from '#gateway/core/autonomy/store.js';
import type { ChatProviderKind } from '#gateway/core/providers/provider.js';
import type { SkillRevision } from '#gateway/core/skills/workspace-skills.js';

type JsonObject = Record<string, unknown>;
type AgentCallOrigin = JsonObject;
type ChannelMessages = JsonObject;
type ContextPolicy = JsonObject;
type GroupTurn = JsonObject;
type Identity = JsonObject;
type McpServer = JsonObject;
type Message = { reactions?: unknown; channelMessage?: unknown };
type ModelConfig = JsonObject;
type ModelSelection = JsonObject;
type Profile = JsonObject;
type ProviderCredential = 'api-key' | 'subscription-token' | 'key' | 'subscription';
type ReasoningEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
type RunApproval = { kind: string };
type RunProgress = JsonObject;
type RunQuestion = JsonObject;
type ScheduleModel = { provider: ChatProviderKind; modelId: string; accountId?: string };
type Schedule = { model?: ScheduleModel | null };
type ScheduleRunInput = {
  name: string;
  instruction: string;
  conversationId: string | null;
  model?: ScheduleModel | null;
};
type ScheduleRunStatus = 'queued' | 'running' | 'succeeded' | 'failed';
type SessionArtifactAuthor = 'agent' | 'owner';
type SessionArtifactType = string;
type SessionArtifactVisibility = 'private' | 'shared';
export type RunAutonomy = {
  requests: (ControlRequest & { answer?: string })[];
  workers: ControlWorker[];
  steering: (ControlSteering & { consumed?: true })[];
  sealedAttempt?: string;
};
type SkillOrigin = JsonObject;
type Subagent = JsonObject;
type Usage = JsonObject;
type RunAction = {
  toolName: string;
  toolCallId: string;
  kind: string;
  input: unknown;
  state: 'pending' | 'approved';
};

// Tenants and durable change feed

const createdAt = timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const tenants = pgTable(
  'tenants',
  {
    id: text('id').primaryKey(),
    createdAt,
    agentSetupComplete: boolean('agent_setup_complete').notNull().default(false),
  },
  (table) => [check('tenants_id_format', sql`${table.id} ~ '^[a-z0-9]{1,48}$'`)],
);

const tenantIdColumn = () =>
  text('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

export const tenantTokens = pgTable(
  'tenant_tokens',
  {
    tokenHash: text('token_hash').primaryKey(),
    tenantId: tenantIdColumn(),
    createdAt,
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    check('tenant_tokens_hash_format', sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
    index('tenant_tokens_tenant').on(table.tenantId),
    uniqueIndex('tenant_tokens_one_active')
      .on(table.tenantId)
      .where(sql`${table.revokedAt} IS NULL`),
  ],
);

export const gatewayEventCursors = pgTable('gateway_event_cursors', {
  tenantId: tenantIdColumn().primaryKey(),
  cursor: bigint('cursor', { mode: 'bigint' }).notNull(),
});

export const gatewayChangeEvents = pgTable(
  'gateway_change_events',
  {
    tenantId: tenantIdColumn(),
    cursor: bigint('cursor', { mode: 'bigint' }).notNull(),
    resource: text('resource').notNull(),
    action: text('action').notNull(),
    resourceId: uuid('resource_id'),
    agentId: uuid('agent_id'),
    notice: text('notice'),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.cursor] }),
    check(
      'gateway_change_events_resource',
      sql`${table.resource} IN ('agents', 'providers', 'conversations', 'usage', 'memories')`,
    ),
    check(
      'gateway_change_events_action',
      sql`${table.action} IN ('created', 'updated', 'deleted')`,
    ),
  ],
);

// Agent profiles and revision history

export const agents = pgTable(
  'agents',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantIdColumn(),
    name: text('name').notNull(),
    // Historical role values are retained for existing databases and older Gateway versions.
    role: text('role'),
    instructions: text('instructions').notNull(),
    // Avatars travel with the agent. Loading a profile must never contact an image host.
    avatar: text('avatar'),
    model: jsonb('model').$type<ModelConfig>().notNull(),
    identity: jsonb('identity').$type<Identity>().notNull(),
    contextPolicy: jsonb('context_policy').$type<ContextPolicy>().notNull(),
    // Deprecated product switch — always on; column kept for older rows / API compatibility.
    allowShell: boolean('allow_shell').notNull().default(true),
    version: integer('version').notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt,
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'agents_avatar_format',
      sql`${table.avatar} IS NULL OR ${table.avatar} LIKE 'bot:%' OR (octet_length(${table.avatar}) <= 100000 AND ${table.avatar} ~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$')`,
    ),
    index('agents_tenant_created').on(table.tenantId, table.createdAt),
  ],
);

/** One row per version. A run points at the version it froze instead of copying the profile. */
export const profileRevisions = pgTable(
  'profile_revisions',
  {
    tenantId: tenantIdColumn(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    document: jsonb('document').$type<Profile>().notNull(),
    createdAt,
  },
  (table) => [
    primaryKey({ columns: [table.profileId, table.version] }),
    index('profile_revisions_recent').on(table.profileId, table.version.desc()),
  ],
);

// Providers, credentials, and runtime integrations

export const providerKind = pgEnum('provider_kind', [
  'openai',
  'anthropic',
  'google',
  'openrouter',
  'groq',
  'xai',
  'ollama',
  'openai-compatible',
  'replicate',
]);

/** A connected computer is shared across agents; access is granted per agent, default empty. */
export const remoteMachines = pgTable('remote_machines', {
  tenantId: tenantIdColumn(),
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  platform: text('platform').notNull(),
  tokenHash: text('token_hash').notNull(),
  /** From the worker’s x-jian-remote-capabilities header on poll. */
  capabilities: jsonb('capabilities').$type<string[]>().notNull().default([]),
  /**
   * From x-jian-remote-ui-state on poll: unlocked | locked | display_asleep | unknown.
   * Independent of online (lastSeenAt); a locked Mac can still poll.
   */
  uiState: text('ui_state')
    .$type<'unlocked' | 'locked' | 'display_asleep' | 'unknown'>()
    .notNull()
    .default('unknown'),
  /** From x-jian-remote-version on poll: the release the worker runs. */
  version: text('version'),
  /** From x-jian-system on poll, or from create: the OS by name and version. */
  system: text('system'),
  createdAt,
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
});

export const remoteTasks = pgTable(
  'remote_tasks',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    machineId: uuid('machine_id')
      .notNull()
      .references(() => remoteMachines.id, { onDelete: 'cascade' }),
    /** The agent's profile; none when the owner asked from the panel. */
    profileId: uuid('profile_id').references(() => agents.id, { onDelete: 'cascade' }),
    kind: text('kind')
      .$type<'shell' | 'computer' | 'update' | 'browser' | 'files'>()
      .notNull()
      .default('shell'),
    command: text('command').notNull().default(''),
    cwd: text('cwd'),
    /** Computer-use params when kind is computer; the target release when kind is update. */
    payload: jsonb('payload').$type<Record<string, unknown>>(),
    timeoutMs: integer('timeout_ms').notNull(),
    status: text('status').$type<'queued' | 'running' | 'completed' | 'failed'>().notNull(),
    result: jsonb('result'),
    createdAt,
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('remote_tasks_pending').on(table.machineId, table.status, table.createdAt)],
);

/** Provider credentials are shared by agents belonging to one tenant. */
export const providers = pgTable(
  'providers',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    kind: providerKind('kind').notNull(),
    authMode: text('auth_mode').$type<'api' | 'subscription' | 'codex'>(),
    // Which of Anthropic's two credentials this is. Null for every other vendor, and for a row
    // written before the panel asked, where the credential's own prefix answers instead.
    credential: text('credential').$type<ProviderCredential>(),
    apiKeyEnv: text('api_key_env'),
    // Where an OpenAI-compatible server's API is; null for every vendor with a fixed address.
    baseUrl: text('base_url'),
    // A row is one account of its vendor; the owner may name it ("Work"). Null only on a row
    // revoked before accounts existed.
    label: text('label'),
    // The account runs use. Several may be live for one vendor and mode; one of them is active.
    active: boolean('active').notNull().default(true),
    createdAt,
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    // One active account per vendor and mode: what runs use is never a choice between two.
    uniqueIndex('providers_active_per_kind_auth')
      .on(table.tenantId, table.kind, sql`coalesce(${table.authMode}, 'api')`)
      .where(sql`${table.revokedAt} is null and ${table.active}`),
  ],
);

/**
 * Secrets the tenant owns, kept apart from the per-agent ones so deleting an agent leaves shared
 * credentials alone.
 */
export const gatewaySecrets = pgTable(
  'gateway_secrets',
  {
    tenantId: tenantIdColumn(),
    name: text('name').notNull(),
    envelope: jsonb('envelope').notNull(),
    createdAt,
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.name] })],
);

/**
 * Credentials the owner and agents keep for agents' commands, each one or more fields
 * (`secret_fields`). No value is here: each is in `gateway_secrets` under its field's `vault_key`.
 * A Secret is the installation's, as a provider key is, so one key several agents use is typed and
 * replaced once. Which agents may use it is `secret_agents`. The table is `secret_entries` because
 * `secrets` is the per-agent vault.
 */
export const secretEntries = pgTable('secret_entries', {
  tenantId: tenantIdColumn(),
  id: uuid('id').primaryKey().defaultRandom(),
  title: text('title').notNull(),
  description: text('description'),
  /** Origins it may be used on, such as https://app.example.com. */
  sites: text('sites').array().notNull().default(sql`'{}'`),
  /** The agent that made it, which alone may change it; null when the owner made it. */
  createdByProfileId: uuid('created_by_profile_id').references(() => agents.id, {
    onDelete: 'set null',
  }),
  createdAt,
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
});

/**
 * One environment variable of a Secret. `env_name` is unique within a tenant: a command
 * handed two Secrets would otherwise get only one of two values under one name. `vault_key` is
 * stored, not derived, because a field carried from a command secret keeps `command:<name>`.
 */
export const secretFields = pgTable(
  'secret_fields',
  {
    tenantId: tenantIdColumn(),
    secretId: uuid('secret_id')
      .notNull()
      .references(() => secretEntries.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    label: text('label').notNull(),
    envName: text('env_name').notNull(),
    /** Masked in output and never returned; a plain value is shown and may be short. */
    sensitive: boolean('sensitive').notNull(),
    vaultKey: text('vault_key').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.secretId, table.envName] }),
    uniqueIndex('secret_fields_tenant_env').on(table.tenantId, table.envName),
  ],
);

/**
 * The agents whose commands may receive a Secret, and who let them. A deleted agent loses its
 * rows; a Secret no agent may use any more goes with it (`Secrets.forgetAgent`).
 */
export const secretAgents = pgTable(
  'secret_agents',
  {
    tenantId: tenantIdColumn(),
    secretId: uuid('secret_id')
      .notNull()
      .references(() => secretEntries.id, { onDelete: 'cascade' }),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    /** The agent that shared it; null when the owner chose it, or the agent is gone. */
    grantedByProfileId: uuid('granted_by_profile_id').references(() => agents.id, {
      onDelete: 'set null',
    }),
    grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.secretId, table.profileId] }),
    index('secret_agents_profile').on(table.profileId),
  ],
);

/**
 * The installation's MCP servers, reached by every agent. The document keeps no typed value:
 * those live in `gateway_secrets`, addressed by the server's name. `position` is the owner's
 * order, which is the order a run's tool catalog reads in.
 */
export const mcpServers = pgTable(
  'mcp_servers',
  {
    tenantId: tenantIdColumn(),
    name: text('name').notNull(),
    server: jsonb('server').$type<McpServer>().notNull(),
    position: integer('position').notNull(),
    createdAt,
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.name] })],
);

/**
 * The tenant's shared skill library. Authorship survives edits and availability changes.
 */
export const skills = pgTable(
  'skills',
  {
    tenantId: tenantIdColumn(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    instructions: text('instructions').notNull(),
    version: integer('version').notNull().default(1),
    available: boolean('available').notNull().default(true),
    revisions: jsonb('revisions').$type<SkillRevision[]>().notNull().default([]),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    origin: jsonb('origin').$type<SkillOrigin>(),
    writtenBy: text('written_by').$type<'agent'>(),
    authorProfileId: uuid('author_profile_id').references(() => agents.id, {
      onDelete: 'set null',
    }),
    createdAt,
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.name] })],
);

/**
 * Per-agent MCP secrets still waiting to become the installation's. Migration 0071 records one
 * row per server it kept; the gateway moves the secrets when it starts, because a ciphertext is
 * bound to its profile and only code holding the key can re-encrypt it.
 */
export const mcpSecretMoves = pgTable(
  'mcp_secret_moves',
  {
    tenantId: tenantIdColumn(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    fromName: text('from_name').notNull(),
    toName: text('to_name').notNull(),
  },
  (table) => [primaryKey({ columns: [table.profileId, table.fromName] })],
);

/**
 * The installation's SSH keys, shared by every agent. The private half is in the gateway vault
 * as `ssh-key:<id>`; each run writes the keys where git finds them on this host.
 */
export const sshKeys = pgTable(
  'ssh_keys',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    publicKey: text('public_key').notNull(),
    fingerprint: text('fingerprint').notNull(),
    createdAt,
  },
  (table) => [uniqueIndex('ssh_keys_public_key').on(table.tenantId, table.publicKey)],
);

/** GitHub App installations belong to the Jian installation, not an individual agent. */
export const githubInstallations = pgTable(
  'github_installations',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    installationId: bigint('installation_id', { mode: 'number' }).notNull(),
    accountId: bigint('account_id', { mode: 'number' }).notNull(),
    login: text('login').notNull(),
    type: text('type').$type<'User' | 'Organization'>().notNull(),
    avatarUrl: text('avatar_url'),
    connectedAt: timestamp('connected_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('github_installations_installation_id').on(table.tenantId, table.installationId),
  ],
);

/**
 * A short-lived, single-use correlation for GitHub's callbacks. `installation` installs the App,
 * `authorization` only signs a GitHub user in to find the installations they reach, and
 * `registration` creates the App itself.
 */
export const githubInstallationStates = pgTable('github_installation_states', {
  tenantId: tenantIdColumn(),
  hash: text('hash').primaryKey(),
  returnOrigin: text('return_origin').notNull(),
  purpose: text('purpose')
    .$type<'installation' | 'authorization' | 'registration'>()
    .notNull()
    .default('installation'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt,
});

/**
 * An installation a member of an organization asked its owners for, started from this gateway,
 * by the GitHub user who asked. When an owner approves, GitHub tells the App's webhook and names
 * that user; only an approval matching one of these is connected. The App is public, so any
 * other installation of it never binds here. The user's token is never kept.
 */
export const githubInstallationRequests = pgTable(
  'github_installation_requests',
  {
    tenantId: tenantIdColumn(),
    githubUserId: bigint('github_user_id', { mode: 'number' }).notNull(),
    login: text('login').notNull(),
    returnOrigin: text('return_origin').notNull(),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.githubUserId] })],
);

/**
 * A review an agent was asked for on a pull request, and the chat it works in. `repository` is
 * GitHub's `owner/name` in lower case, as GitHub matches it. An automatic review is started once
 * per head commit, which a redelivered webhook cannot start again. The chat is not a foreign
 * key: deleting it leaves the record, and the panel only fails to open it.
 */
export const githubReviews = pgTable(
  'github_reviews',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    repository: text('repository').notNull(),
    number: integer('number').notNull(),
    headSha: text('head_sha').notNull(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id').notNull(),
    trigger: text('trigger').$type<'manual' | 'auto'>().notNull(),
    createdAt,
  },
  (table) => [
    index('github_reviews_pull').on(table.repository, table.number, table.createdAt),
    uniqueIndex('github_reviews_auto_once')
      .on(table.tenantId, table.repository, table.number, table.headSha)
      .where(sql`${table.trigger} = 'auto'`),
  ],
);

/**
 * An X account connected through the installation's own developer app. Tokens live in the gateway
 * vault, under the row's id: what is here is what the panel may show.
 */
export const xAccounts = pgTable(
  'x_accounts',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    xUserId: text('x_user_id').notNull(),
    handle: text('handle').notNull(),
    name: text('name').notNull(),
    status: text('status').$type<'connected' | 'needs_attention'>().notNull(),
    /** What X granted, so a tool needing more can say to reconnect instead of failing oddly. */
    scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
    connectedAt: timestamp('connected_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [uniqueIndex('x_accounts_x_user_id').on(table.tenantId, table.xUserId)],
);

/** One sign-in on its way through X's page: single-use, short-lived, kept only by its hash. */
export const xConnectStates = pgTable('x_connect_states', {
  tenantId: tenantIdColumn(),
  hash: text('hash').primaryKey(),
  verifier: text('verifier').notNull(),
  returnTo: text('return_to').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt,
});

/**
 * The installation's models, one row per role so a role added later needs no column. Every
 * agent runs on these; a conversation may choose its own over them.
 */
export const modelDefaults = pgTable(
  'model_defaults',
  {
    tenantId: tenantIdColumn(),
    role: text('role').notNull(),
    // Null on both means the role is configured as empty, which is not the same as unset.
    providerId: uuid('provider_id'),
    modelId: text('model_id'),
    reasoningEffort: text('reasoning_effort').$type<ReasoningEffort>(),
    voiceName: text('voice_name'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.role] })],
);

// Conversation workspaces and outputs

/** Repositories belong to one profile; a chat can reference only that profile's project. */
/** Absent on nearly every session: a chat with one repository or none needs nothing here. */
export type SessionWorkspace = {
  projectIds?: string[];
  folders?: string[];
  cloneInto?: string;
  chatSources?: import('#gateway/core/llm/chat-sources.js').ChatSources;
  chatProject?: { kind: 'folder'; path: string } | { kind: 'github'; repository: string };
};

export const projects = pgTable(
  'projects',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    repositoryUrl: text('repository_url').notNull(),
    githubAccountId: uuid('github_account_id').references(() => githubInstallations.id, {
      onDelete: 'set null',
    }),
    githubRepositoryId: bigint('github_repository_id', { mode: 'number' }),
    createdAt,
  },
  (table) => [uniqueIndex('projects_profile_id_id').on(table.profileId, table.id)],
);

export const sessions = pgTable(
  'sessions',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    title: text('title'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    pinned: boolean('pinned').notNull().default(false),
    channel: text('channel').notNull(),
    origin: text('origin').$type<'channel' | 'agent' | 'group'>(),
    projectId: uuid('project_id'),
    // A deleted machine stays as the session target so work never silently falls back to local.
    remoteMachineId: uuid('remote_machine_id'),
    // What the chat works on beyond one project: its folders, or several repositories.
    workspace: jsonb('workspace').$type<SessionWorkspace>(),
    // Which app the owner last wrote here from; every run in the session goes by it, whatever
    // started that run. Empty for anything but the desktop app.
    lastClient: text('last_client'),
    // Set on the session a pair of agents shares; the peer never reads it.
    peerProfileId: uuid('peer_profile_id').references(() => agents.id, { onDelete: 'set null' }),
    // On a channel conversation: 'direct' or 'group', kept here so it outlives its contact.
    scope: text('scope').$type<'direct' | 'group'>(),
    summary: text('summary'),
    summarizedUpTo: timestamp('summarized_up_to', { withTimezone: true }),
    summarizedThroughId: uuid('summarized_through_id'),
    model: jsonb('model').$type<ModelSelection>(),
    ponytailMode: text('ponytail_mode')
      .$type<'lite' | 'full' | 'ultra' | 'off'>()
      .notNull()
      .default('full'),
    cavemanMode: text('caveman_mode')
      .$type<'lite' | 'full' | 'ultra' | 'off'>()
      .notNull()
      .default('off'),
    // Absent until the owner or agent sets what this conversation is working toward.
    objective: jsonb('objective').$type<Objective>(),
    protection: text('protection').$type<Protection>().notNull().default('auto'),
    // When the owner last read it in the panel; a chat the agent wrote in since is unread.
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt,
  },
  (table) => [
    index('sessions_recent').on(table.profileId, table.createdAt.desc()),
    index('sessions_peer').on(table.profileId, table.peerProfileId),
    check('sessions_protection', sql`${table.protection} IN ('auto', 'full')`),
    foreignKey({
      columns: [table.profileId, table.projectId],
      foreignColumns: [projects.profileId, projects.id],
      name: 'sessions_project_profile_fk',
    }),
    uniqueIndex('sessions_learning').on(table.profileId).where(sql`${table.channel} = 'learning'`),
  ],
);

/**
 * A conversation's isolated checkout of a folder: a branch of its own in a folder of its own, so
 * the agent never edits what the owner has open. Removed rows stay as history; `removedAt` frees
 * the source and the name for the next one.
 */
export const sessionWorktrees = pgTable(
  'session_worktrees',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    branch: text('branch').notNull(),
    // The branch the source had checked out when this began; a merge goes back only into it.
    base: text('base').notNull(),
    // The folder it was made from.
    source: text('source').notNull(),
    path: text('path').notNull(),
    // `gateway`, or the id of the machine the folder is on.
    place: text('place').notNull(),
    createdAt,
    removedAt: timestamp('removed_at', { withTimezone: true }),
  },
  (table) => [
    // One live worktree per folder in a conversation, and a name that points at one only.
    uniqueIndex('session_worktrees_source')
      .on(table.sessionId, table.source)
      .where(sql`${table.removedAt} is null`),
    uniqueIndex('session_worktrees_name')
      .on(table.sessionId, table.name)
      .where(sql`${table.removedAt} is null`),
    index('session_worktrees_active_source')
      .on(table.source)
      .where(sql`${table.removedAt} is null`),
  ],
);

/**
 * A folder the owner made on the Artifacts page to keep some of an agent's Artifacts together.
 * An Artifact in none of them is shown under the project of its conversation, which needs no row.
 */
export const artifactFolders = pgTable(
  'artifact_folders',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdAt,
  },
  (table) => [index('artifact_folders_profile').on(table.profileId, table.name)],
);

/**
 * An Artifact the agent made for the owner to see drawn in the Inspector, in the conversation it
 * was made in. Not `artifacts`, which holds a run's stored tool results.
 */
export const sessionArtifacts = pgTable(
  'session_artifacts',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    // The conversation it was made in, which may be gone: an Artifact outlives it (migration
    // 0119), so no key holds it, and every route under that conversation still reaches it.
    sessionId: uuid('session_id').notNull(),
    // The project that conversation was in, written as the conversation is deleted
    // (`keepArtifactsOf`); null while it lives, as its own project is read then.
    projectId: uuid('project_id'),
    title: text('title').notNull(),
    type: text('type').$type<SessionArtifactType>().notNull(),
    // Its latest version, kept here so two updates at once never claim the same number.
    version: integer('version').notNull().default(1),
    visibility: text('visibility').$type<SessionArtifactVisibility>().notNull().default('private'),
    // The whole proof of whoever reads a public one; null while private, and new each time it
    // is made public, so an old link stops working.
    publicToken: text('public_token').unique(),
    // The password its link asks for, as a salted hash (artifacts/password.ts); null for none.
    // It outlives the link, so a link made anew asks for it too (migration 0117).
    publicPassword: text('public_password'),
    // Kept first on the owner's page of them. Nothing the agent does changes it.
    pinned: boolean('pinned').notNull().default(false),
    // The owner's folder it was moved to, of the same profile (the service checks; the key
    // cannot). Null is where every one starts and where a deleted folder leaves its own.
    folderId: uuid('folder_id').references(() => artifactFolders.id, { onDelete: 'set null' }),
    createdAt,
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('session_artifacts_session').on(table.sessionId, table.createdAt)],
);

/**
 * Every content an Artifact had, numbered from 1; an update adds one and changes none. A deck's
 * content is its slides in JSON (`deckContentSchema`), so a version is always the whole deck.
 */
export const sessionArtifactVersions = pgTable(
  'session_artifact_versions',
  {
    tenantId: tenantIdColumn(),
    artifactId: uuid('artifact_id')
      .notNull()
      .references(() => sessionArtifacts.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    content: text('content').notNull(),
    // Who wrote it: the agent with its tools, or the owner editing it by hand in the panel.
    author: text('author').$type<SessionArtifactAuthor>().notNull().default('agent'),
    // The owner's editing stretch that wrote it (migration 0111): while it is the latest version,
    // a save with the same key replaces its content instead of adding a version.
    editKey: text('edit_key'),
    createdAt,
  },
  (table) => [primaryKey({ columns: [table.artifactId, table.version] })],
);

// Agent runs and conversation history

export const runStatus = pgEnum('run_status', [
  'queued',
  'running',
  'waiting',
  'completed',
  'failed',
  'interrupted',
  'cancelled',
]);

export const runs = pgTable(
  'runs',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    subagent: jsonb('subagent').$type<Subagent>(),
    subagentReportedAt: timestamp('subagent_reported_at', { withTimezone: true }),
    // The profile this run froze. The snapshot is read from the revision, never copied here.
    profileVersion: integer('profile_version').notNull(),
    requestKey: text('request_key').notNull(),
    input: text('input').notNull(),
    status: runStatus('status').notNull(),
    output: text('output'),
    error: text('error'),
    usage: jsonb('usage').$type<Usage>(),
    continuationOf: uuid('continuation_of'),
    model: jsonb('model').$type<ModelConfig>(),
    modelSelection: jsonb('model_selection').$type<ModelSelection>(),
    contextPolicy: jsonb('context_policy').$type<ContextPolicy>(),
    call: jsonb('call').$type<AgentCallOrigin>(),
    group: jsonb('group_turn').$type<GroupTurn>(),
    // Overwritten many times while a run is live and cleared when it ends; never history.
    progress: jsonb('progress').$type<RunProgress>(),
    autonomy: jsonb('autonomy').$type<RunAutonomy>(),
    commentary: jsonb('commentary').$type<string[]>(),
    // Set when the agent that asked stopped waiting: the answer is carried into that session
    // as a turn of its own instead of being lost with the caller's run.
    relayTo: uuid('relay_to').references(() => sessions.id, { onDelete: 'set null' }),
    // Owner question that parked this run; present only while status is waiting.
    question: jsonb('question').$type<RunQuestion>(),
    // The action that parked this run, and later how it was decided.
    approval: jsonb('approval').$type<RunApproval>(),
    // The action itself, exactly as the agent called it: never served, only executed. Pending
    // on the run that parked; approved on the continuation that runs it, once.
    action: jsonb('action').$type<RunAction>(),
    // What the person said while this run was already going. Read and cleared between steps.
    steer: text('steer'),
    leaseOwner: text('lease_owner'),
    leaseUntil: bigint('lease_until', { mode: 'number' }),
    createdAt,
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Submitting the same request twice returns the first run instead of starting another.
    uniqueIndex('runs_request_key').on(table.profileId, table.sessionId, table.requestKey),
    index('runs_activity').on(table.profileId, table.status, table.createdAt.desc()),
    // Recovery sweeps every profile's running rows, so this one is not scoped by profile.
    index('runs_running').on(table.status).where(sql`${table.status} = 'running'`),
    index('runs_queued').on(table.status).where(sql`${table.status} = 'queued'`),
    index('runs_session').on(table.profileId, table.sessionId, table.createdAt.desc()),
    uniqueIndex('runs_subagent_spawn')
      .on(
        table.profileId,
        sql`(${table.subagent}->>'parentRunId')`,
        sql`(${table.subagent}->>'spawnKey')`,
      )
      .where(sql`${table.subagent} IS NOT NULL`),
    index('runs_unreported_subagent')
      .on(table.status)
      .where(sql`${table.subagent} IS NOT NULL AND ${table.subagentReportedAt} IS NULL`),
  ],
);

export const messageRole = pgEnum('message_role', ['user', 'assistant']);

export const messages = pgTable(
  'messages',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    // Null on what the agent read in a group without being called.
    runId: uuid('run_id').references(() => runs.id, { onDelete: 'cascade' }),
    role: messageRole('role').notNull(),
    reactions: jsonb('reactions').$type<NonNullable<Message['reactions']>>().notNull().default([]),
    channelMessage: jsonb('channel_message').$type<Message['channelMessage']>(),
    content: text('content').notNull(),
    // Set in a group: who wrote it, by their id on the channel and the name they showed.
    authorId: text('author_id'),
    authorName: text('author_name'),
    call: jsonb('call').$type<{ profileId: string; sessionId: string; runId: string }>(),
    purpose: text('purpose').$type<
      'answer' | 'resume' | 'compact' | 'live-delegation' | 'live-call' | 'live-message'
    >(),
    // Set on a message sent into a turn already running, which has no run of its own to carry the
    // key: a retry of that send finds this row instead of storing and steering it again.
    requestKey: text('request_key'),
    // When the message entered the model's context: the turn it opens began working, or the step
    // that took it as a steer ran. Null until then, and on rows from before this was kept.
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt,
    // The order they were written in. Two lines of one turn can share a millisecond, and an id
    // is random: without this they could swap places in the conversation.
    seq: bigserial('seq', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('messages_session').on(table.sessionId, table.createdAt.desc()),
    index('messages_profile').on(table.profileId, table.createdAt.desc()),
    index('messages_search').using('gin', sql`to_tsvector('simple', ${table.content})`),
    uniqueIndex('messages_request_key')
      .on(table.sessionId, table.requestKey)
      .where(sql`${table.requestKey} IS NOT NULL`),
  ],
);

// Agent memory, schedules, and Gateway state

// Keep a version counter per agent so an old editor cannot write into a recreated key.
export const memoryVersions = pgTable('agent_memory_versions', {
  tenantId: tenantIdColumn(),
  agentId: uuid('agent_id')
    .primaryKey()
    .references(() => agents.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
});

export const memories = pgTable(
  'memories',
  {
    tenantId: tenantIdColumn(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    // One memory per key: the uniqueness the service used to enforce by reading first.
    key: text('key').notNull(),
    content: text('content').notNull(),
    version: integer('version').notNull(),
    sourceSessionId: uuid('source_session_id').references(() => sessions.id, {
      onDelete: 'set null',
    }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    // A flash memory's end: past it, the memory is never read again and the next write of the
    // profile deletes it. Null on a permanent memory.
    expiresAt: timestamp('expires_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.profileId, table.key] }),
    index('memories_recent').on(table.profileId, table.updatedAt.desc()),
    index('memories_expiring')
      .on(table.profileId, table.expiresAt)
      .where(sql`${table.expiresAt} IS NOT NULL`),
    index('memories_search').using(
      'gin',
      sql`to_tsvector('simple', ${table.key} || ' ' || ${table.content})`,
    ),
  ],
);

/** A browser or installed app the owner allowed to show notifications, as its push service names it. */
export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    tenantId: tenantIdColumn(),
    endpoint: text('endpoint').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    createdAt,
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.endpoint] })],
);

/**
 * Something the agent does at a time: once (`at`) or on a repetition (`cron`), in a time zone,
 * in one conversation. `next_run_at` is what the scheduler looks at; it is absent once a
 * single time has passed or while the schedule is switched off.
 */
export const schedules = pgTable(
  'schedules',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    // Null: each run opens a new chat of the panel.
    sessionId: uuid('session_id').references(() => sessions.id, { onDelete: 'cascade' }),
    // What that new chat runs on; a conversation that exists has its own.
    model: jsonb('model').$type<NonNullable<Schedule['model']>>(),
    name: text('name').notNull(),
    instruction: text('instruction').notNull(),
    at: timestamp('at', { withTimezone: true }),
    cron: text('cron'),
    timeZone: text('time_zone').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    lastRunId: uuid('last_run_id'),
    lastError: text('last_error'),
    createdBy: text('created_by').$type<'owner' | 'agent'>().notNull(),
    createdAt,
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('schedules_profile').on(table.profileId, table.createdAt),
    index('schedules_due').on(table.nextRunAt).where(sql`${table.enabled}`),
    check('schedules_timing', sql`(${table.at} IS NULL) <> (${table.cron} IS NULL)`),
  ],
);

/**
 * What a workspace folder told the agent when it was last read: its project instructions, its
 * skills and its other instruction files. One per place — the gateway, or a machine — and path,
 * shared by every conversation working there. The prompt is written from this, never from the
 * disk directly, so a read that finds nothing new leaves the prompt a provider caches alone.
 */
export const workspaceSnapshots = pgTable(
  'workspace_snapshots',
  {
    tenantId: tenantIdColumn(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    // `gateway`, or the id of the machine the folder is on.
    location: text('location').notNull(),
    path: text('path').notNull(),
    content: jsonb('content').$type<Record<string, unknown>>().notNull(),
    hash: text('hash').notNull(),
    readAt: timestamp('read_at', { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.profileId, table.location, table.path] })],
);

/**
 * What a conversation has loaded and keeps: skills, whose instructions stay in its prompt, tools
 * of a deferred group, and MCP tools chosen by search. Kept across turns so nothing is loaded
 * twice, and the prompt a provider caches stays the same from turn to turn. Compaction drops
 * what was not used since the one before (`usedSinceCompaction`).
 */
export const sessionLoads = pgTable(
  'session_loads',
  {
    tenantId: tenantIdColumn(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'skill' | 'tool' | 'mcp' | 'workspace'>().notNull(),
    name: text('name').notNull(),
    loadedAt: timestamp('loaded_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }).notNull(),
    usedSinceCompaction: boolean('used_since_compaction').notNull().default(true),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.kind, table.name] })],
);

/**
 * A pull request the agent created, which the gateway watches for it until it is merged or
 * closed. The agent never opens or ends one. `state` holds only what the next look compares
 * against: ids seen, each check's outcome on the head, and the ETag of each address read.
 * `version` is bumped by the worker that takes a look, so two never deliver the same change.
 */
export const pullWatchers = pgTable(
  'pull_watchers',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    // The conversation told of each change: the one the owner asked in, above any subagent.
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    owner: text('owner').notNull(),
    repo: text('repo').notNull(),
    number: integer('number').notNull(),
    status: text('status').$type<'watching' | 'ended' | 'unreachable'>().notNull(),
    endedReason: text('ended_reason'),
    state: jsonb('state').$type<Record<string, unknown>>().notNull().default({}),
    // Heads the agent pushed itself, through `github_git`: a change to one is its own.
    ownShas: jsonb('own_shas').$type<string[]>().notNull().default([]),
    version: integer('version').notNull().default(0),
    nextPollAt: timestamp('next_poll_at', { withTimezone: true }).notNull(),
    // When the looks started failing in a row; null while GitHub answers.
    failingSince: timestamp('failing_since', { withTimezone: true }),
    createdAt,
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // GitHub reads owners and repositories in any case: one pull request, one watcher.
    uniqueIndex('pull_watchers_pull').on(
      table.profileId,
      sql`lower(${table.owner})`,
      sql`lower(${table.repo})`,
      table.number,
    ),
    index('pull_watchers_due').on(table.nextPollAt).where(sql`${table.status} = 'watching'`),
    index('pull_watchers_session').on(table.sessionId),
  ],
);

/** One time a schedule started, or tried to: kept for thirty days as its history. */
export const scheduleRuns = pgTable(
  'schedule_runs',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    scheduleId: uuid('schedule_id')
      .notNull()
      .references(() => schedules.id, { onDelete: 'cascade' }),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
    manual: boolean('manual').notNull().default(false),
    status: text('status').$type<ScheduleRunStatus>().notNull().default('queued'),
    input: jsonb('input').$type<ScheduleRunInput>(),
    runId: uuid('run_id'),
    conversationId: uuid('conversation_id'),
    error: text('error'),
    leaseOwner: text('lease_owner'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    attempts: integer('attempts').notNull().default(0),
    createdAt,
  },
  (table) => [
    index('schedule_runs_schedule').on(table.scheduleId, table.createdAt.desc()),
    index('schedule_runs_claim')
      .on(table.createdAt)
      .where(sql`${table.status} IN ('queued', 'running')`),
  ],
);

/** Settings of the whole installation, one row per setting. */
export const gatewaySettings = pgTable(
  'gateway_settings',
  {
    tenantId: tenantIdColumn(),
    key: text('key').notNull(),
    value: jsonb('value').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.key] })],
);

/**
 * What the installation spent on the decisions service, per UTC day and use. It holds counts
 * only — never what was asked — for usage reporting.
 */
export const decisionUsage = pgTable(
  'decision_usage',
  {
    tenantId: tenantIdColumn(),
    day: text('day').notNull(),
    use: text('use').notNull(),
    requests: integer('requests').notNull().default(0),
    cached: integer('cached').notNull().default(0),
    inputTokens: bigint('input_tokens', { mode: 'number' }).notNull().default(0),
    outputTokens: bigint('output_tokens', { mode: 'number' }).notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.day, table.use] })],
);

/**
 * Two memories recalled together. A link has no direction, so it is stored once, the smaller
 * key first, and goes when either memory does.
 */
export const memoryLinks = pgTable(
  'memory_links',
  {
    tenantId: tenantIdColumn(),
    profileId: uuid('profile_id').notNull(),
    aKey: text('a_key').notNull(),
    bKey: text('b_key').notNull(),
    createdAt,
  },
  (table) => [
    primaryKey({ columns: [table.profileId, table.aKey, table.bKey] }),
    index('memory_links_b').on(table.profileId, table.bKey),
    check('memory_links_order', sql`${table.aKey} < ${table.bKey}`),
    foreignKey({
      columns: [table.profileId, table.aKey],
      foreignColumns: [memories.profileId, memories.key],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.profileId, table.bKey],
      foreignColumns: [memories.profileId, memories.key],
    }).onDelete('cascade'),
  ],
);

/**
 * A memory the owner pinned to a project. Conversations in that project recall these first.
 * Both sides cascade: forgetting a memory or removing a project drops the pin, never the other.
 */
export const memoryProjects = pgTable(
  'memory_projects',
  {
    tenantId: tenantIdColumn(),
    profileId: uuid('profile_id').notNull(),
    memoryKey: text('memory_key').notNull(),
    projectId: uuid('project_id').notNull(),
    createdAt,
  },
  (table) => [
    primaryKey({ columns: [table.profileId, table.memoryKey, table.projectId] }),
    index('memory_projects_project').on(table.profileId, table.projectId),
    foreignKey({
      columns: [table.profileId, table.memoryKey],
      foreignColumns: [memories.profileId, memories.key],
      name: 'memory_projects_memory_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.profileId, table.projectId],
      foreignColumns: [projects.profileId, projects.id],
      name: 'memory_projects_project_fk',
    }).onDelete('cascade'),
  ],
);

export const checkpoints = pgTable(
  'checkpoints',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    data: jsonb('data').notNull(),
    createdAt,
  },
  (table) => [index('checkpoints_run').on(table.runId, table.createdAt.desc())],
);

export const artifacts = pgTable(
  'artifacts',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    toolName: text('tool_name').notNull(),
    content: text('content').notNull(),
    bytes: integer('bytes').notNull(),
    createdAt,
  },
  (table) => [index('artifacts_run').on(table.runId, table.createdAt.desc())],
);

/** A fenced lock a run holds on a named resource; the fence rises on every acquisition. */
export const leases = pgTable(
  'leases',
  {
    tenantId: tenantIdColumn(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    resource: text('resource').notNull(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    fence: bigserial('fence', { mode: 'number' }).notNull(),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.profileId, table.resource] })],
);

export const mail = pgTable(
  'mail',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    fromSessionId: uuid('from_session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    toSessionId: uuid('to_session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    requestKey: text('request_key').notNull(),
    createdAt,
  },
  (table) => [
    uniqueIndex('mail_request_key').on(table.profileId, table.fromSessionId, table.requestKey),
    index('mail_inbox').on(table.toSessionId, table.createdAt.desc()),
  ],
);

/**
 * Every secret the installation holds, addressed by what owns it — `provider:<id>`,
 * `channel:<id>`, `mcp:<name>`. The address is also the associated data of the envelope, so a
 * ciphertext moved to another owner fails to decrypt.
 */
export const secrets = pgTable(
  'secrets',
  {
    tenantId: tenantIdColumn(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    envelope: jsonb('envelope').notNull(),
    createdAt,
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.profileId, table.name] })],
);

/** A tenant's release read marks, with `scope` separating eras without deleting older state. */
export const releaseReads = pgTable(
  'release_reads',
  {
    tenantId: tenantIdColumn(),
    scope: text('scope').notNull(),
    version: text('version').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.scope] })],
);

/**
 * The types this gateway speaks. The database type also still holds `whatsapp-business`, retired
 * in 0098: Postgres cannot drop an enum value, and its channels stay, revoked, for the history
 * their contacts carry. Every read of a channel keeps to these values, so such a row never
 * reaches the contract.
 */
export const channelType = pgEnum('channel_type', ['api', 'telegram', 'whatsapp', 'email']);

export const channels = pgTable(
  'channels',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    type: channelType('type').notNull(),
    personal: boolean('personal').notNull().default(false),
    // How this connection is addressed on its protocol; how an agent recognises a colleague.
    address: text('address'),
    // The name people type to mention it, where that differs from the address: a Telegram
    // `@username` names the bot without carrying its id.
    handle: text('handle'),
    // The profile picture last put on the account, as `<address>:<hash>` or `<address>:none`.
    pictureSynced: text('picture_synced'),
    allowAllContacts: boolean('allow_all_contacts').notNull().default(false),
    // How approvals and questions read on this channel; absent keeps the defaults.
    messages: jsonb('messages').$type<Partial<ChannelMessages>>(),
    enabled: boolean('enabled').notNull().default(true),
    automationPausedAt: timestamp('automation_paused_at', { withTimezone: true }),
    webhookTokenHash: text('webhook_token_hash').notNull(),
    createdAt,
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    // One live channel per type: the rule the screen now shows as connected or not.
    uniqueIndex('channels_live_per_type')
      .on(table.profileId, table.type, table.personal)
      .where(sql`${table.revokedAt} is null`),
    uniqueIndex('channels_webhook_token').on(table.webhookTokenHash),
  ],
);

/**
 * The address a live email channel holds, lowercased. Unique because a provider's webhook gets
 * every message for its domain: two agents claiming one address would read each other's mail.
 * Deleted on revoke, so a disconnected address can be connected again.
 */
export const emailBindings = pgTable('email_bindings', {
  tenantId: tenantIdColumn(),
  channelId: uuid('channel_id')
    .primaryKey()
    .references(() => channels.id, { onDelete: 'cascade' }),
  address: text('address').notNull().unique(),
});

/**
 * The email thread a reply to a sender continues: the subject and the last message they sent,
 * with the `References` chain an email client groups a conversation by.
 */
export const emailThreads = pgTable(
  'email_threads',
  {
    tenantId: tenantIdColumn(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    chatId: text('chat_id').notNull(),
    subject: text('subject').notNull(),
    messageId: text('message_id').notNull(),
    references: text('references').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.channelId, table.chatId] })],
);

/**
 * Every email an email channel took in or sent, as the agent searches it (`search_email`). Mail
 * is otherwise spread over conversations, held messages and deliveries, none of them keyed by
 * the address on the other side. `address` is the sender of mail received, the recipient of mail
 * sent; the id comes from the provider's email or the delivery, so a retry logs once.
 */
export const emailLog = pgTable(
  'email_log',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    direction: text('direction').$type<'received' | 'sent'>().notNull(),
    address: text('address').notNull(),
    subject: text('subject').notNull(),
    text: text('text').notNull(),
    createdAt,
  },
  (table) => [index('email_log_recent').on(table.profileId, table.createdAt.desc())],
);

/**
 * A service domain the agent expects mail from (`expect_email`), for a while after it signed up:
 * signed mail from it or a subdomain is taken in though its sender is no contact. Automatic mail
 * is kept in the domain's own email conversation, opened at its first email, and starts nothing.
 * One per channel and domain; asking again extends it.
 */
export const emailDomains = pgTable(
  'email_domains',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    domain: text('domain').notNull(),
    reason: text('reason').notNull(),
    // A conversation removed by the owner is opened again at the next email.
    sessionId: uuid('session_id').references(() => sessions.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt,
  },
  (table) => [uniqueIndex('email_domains_per_channel').on(table.channelId, table.domain)],
);

// Contacts and channel conversations

export const contactScope = pgEnum('contact_scope', ['direct', 'group']);
export const contactStatus = pgEnum('contact_status', ['pending', 'approved', 'blocked']);

// An Inspector command is transient, claimed once by a desktop viewing this thread.
export const channelBrowserRequests = pgTable(
  'channel_browser_requests',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantIdColumn(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    command: jsonb('command')
      .$type<import('#gateway/core/runtime/browser-tools.js').BrowserCommand>()
      .notNull(),
    claimed: boolean('claimed').notNull().default(false),
    reply: jsonb('reply').$type<import('#gateway/core/runtime/browser-tools.js').BrowserReply>(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('channel_browser_expiry').on(t.expiresAt)],
);
export const contacts = pgTable(
  'contacts',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    // Owner-confirmed identity across direct channels. Access and history belong to each contact.
    personId: uuid('person_id'),
    isOwner: boolean('is_owner').notNull().default(false),
    scope: contactScope('scope').notNull(),
    // The chat this contact speaks in; for a group, the room itself.
    chatId: text('chat_id').notNull(),
    actorId: text('actor_id').notNull(),
    title: text('title'),
    status: contactStatus('status').notNull(),
    aiEnabled: boolean('ai_enabled').notNull().default(true),
    aiPausedAt: timestamp('ai_paused_at', { withTimezone: true }),
    canApprove: boolean('can_approve').notNull().default(false),
    sessionId: uuid('session_id').references(() => sessions.id, { onDelete: 'set null' }),
    // The first message, kept until approval releases it exactly once.
    heldMessage: jsonb('held_message'),
    heldMessageId: text('held_message_id'),
    heldChannelMessage: jsonb('held_channel_message').$type<Message['channelMessage']>(),
    agentTurns: integer('agent_turns').notNull().default(0),
    seen: jsonb('seen').$type<string[]>().notNull().default([]),
    // The channel's own picture of this contact, small, and when it was last asked for: a
    // contact with none is asked again later, not on every message.
    avatar: text('avatar'),
    avatarCheckedAt: timestamp('avatar_checked_at', { withTimezone: true }),
    createdAt,
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('contacts_identity').on(table.channelId, table.chatId, table.actorId),
    check(
      'contacts_owner_direct',
      sql`not ${table.isOwner} or (${table.scope} = 'direct' and ${table.status} = 'approved')`,
    ),
    index('contacts_person')
      .on(table.tenantId, table.profileId, table.personId)
      .where(sql`${table.personId} IS NOT NULL`),
    index('contacts_avatar_refresh')
      .on(table.avatarCheckedAt)
      .where(sql`${table.status} <> 'blocked'`),
    index('contacts_pending').on(table.profileId, table.status),
  ],
);

/**
 * Someone who wrote in a group through a channel. They are not contacts: the group is the
 * contact the owner approved, and its members come and go without asking. This keeps only what
 * the panel shows beside their messages — the name they last used and their picture.
 */
export const people = pgTable(
  'people',
  {
    tenantId: tenantIdColumn(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    actorId: text('actor_id').notNull(),
    displayName: text('display_name'),
    avatar: text('avatar'),
    avatarCheckedAt: timestamp('avatar_checked_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.channelId, table.actorId] })],
);

export const deliveryStatus = pgEnum('delivery_status', [
  'pending',
  'sending',
  'sent',
  'failed',
  'unknown',
]);

export const errandStatus = pgEnum('errand_status', ['waiting', 'answered', 'expired']);

/**
 * A question the agent put to one of its contacts on behalf of a conversation. The contact
 * answers on their own time, in their own chat; this row is what carries their reply back to
 * the conversation that asked, instead of leaving it where nobody was waiting for it.
 */
export const errands = pgTable(
  'errands',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    // Where the answer goes. A session that is gone leaves nothing to deliver to.
    fromSessionId: uuid('from_session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    question: text('question').notNull(),
    status: errandStatus('status').notNull(),
    answer: text('answer'),
    answerRequestKey: text('answer_request_key'),
    // After this, a message from that contact is a new conversation, not a late reply.
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt,
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // One open question per contact: two at once, and their replies cannot be told apart.
    uniqueIndex('errands_open_per_contact')
      .on(table.contactId)
      .where(sql`${table.status} = 'waiting'`),
    index('errands_waiting').on(table.profileId, table.status),
  ],
);

export const deliveries = pgTable(
  'deliveries',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    // A notice to a stranger has no run behind it.
    runId: uuid('run_id').references(() => runs.id, { onDelete: 'cascade' }),
    // Producer of a media share/errand; does not supply its text or final-answer identity.
    sourceRunId: uuid('source_run_id').references(() => runs.id, { onDelete: 'cascade' }),
    chatId: text('chat_id').notNull(),
    // Gateway-authored text sent without a run, such as the approval notice.
    notice: text('notice'),
    reaction: jsonb('reaction').$type<JsonObject>(),
    mediaId: uuid('media_id'),
    // An email's own: the addresses it copies and the media ids of its files, read when it is
    // sent. Only `send_email` writes it, after the owner saw every one of them.
    email: jsonb('email').$type<{ cc?: string[]; attachments?: string[] }>(),
    status: deliveryStatus('status').notNull(),
    error: text('error'),
    // What the protocol called the message it accepted, for a later receipt to match.
    remoteMessageIds: jsonb('remote_message_ids')
      .$type<Array<string | number>>()
      .notNull()
      .default([]),
    // How much of the run's commentary this chat already received, so a second worker or a
    // second tick never repeats a message that is on the screen.
    saidCount: integer('said_count').notNull().default(0),
    // Which device generation sent it: a receipt from an older pairing is not this one's.
    connectionGeneration: integer('connection_generation'),
    createdAt,
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('deliveries_recent').on(table.profileId, table.createdAt.desc()),
    index('deliveries_phase').on(table.channelId, table.status, table.createdAt),
    // Notices and media shares may omit a run; a run answer may only have one outbound row.
    uniqueIndex('deliveries_one_per_run').on(table.runId).where(sql`${table.runId} is not null`),
  ],
);

export const connectionStatus = pgEnum('connection_status', [
  'disconnected',
  'connecting',
  'qr',
  'connected',
  'error',
]);

/** The desired and observed state of one linked device, plus the lease its worker holds. */
export const personalWhatsAppNames = pgTable(
  'personal_whatsapp_names',
  {
    tenantId: tenantIdColumn(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    chat: text('chat').notNull(),
    envelope: jsonb('envelope').notNull(),
    priority: integer('priority').notNull(),
  },
  (table) => [
    uniqueIndex('personal_whatsapp_name_identity').on(table.tenantId, table.channelId, table.chat),
  ],
);

export const personalWhatsAppChats = pgTable(
  'personal_whatsapp_chats',
  {
    tenantId: tenantIdColumn(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    chat: text('chat').notNull(),
    // Null means unknown. -1 means unread with an unknown count.
    unreadCount: integer('unread_count'),
    archived: boolean('archived'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('personal_whatsapp_chat_identity').on(table.tenantId, table.channelId, table.chat),
  ],
);

export const personalWhatsAppMessages = pgTable(
  'personal_whatsapp_messages',
  {
    tenantId: tenantIdColumn(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    chat: text('chat').notNull(),
    messageId: text('message_id').notNull(),
    envelope: jsonb('envelope').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('personal_whatsapp_message_identity').on(
      table.tenantId,
      table.channelId,
      table.chat,
      table.messageId,
    ),
    index('personal_whatsapp_message_history').on(
      table.tenantId,
      table.channelId,
      table.chat,
      table.receivedAt,
    ),
  ],
);

export const channelConnections = pgTable('channel_connections', {
  tenantId: tenantIdColumn(),
  channelId: uuid('channel_id')
    .primaryKey()
    .references(() => channels.id, { onDelete: 'cascade' }),
  profileId: uuid('profile_id')
    .notNull()
    .references(() => agents.id, { onDelete: 'cascade' }),
  desired: boolean('desired').notNull(),
  generation: integer('generation').notNull(),
  fence: integer('fence'),
  status: connectionStatus('status').notNull(),
  owner: text('owner'),
  leaseUntil: bigint('lease_until', { mode: 'number' }),
  retryAt: bigint('retry_at', { mode: 'number' }),
  accountId: text('account_id'),
  sessionSavedAt: timestamp('session_saved_at', { withTimezone: true }),
  error: text('error'),
  qr: jsonb('qr'),
  qrExpiresAt: bigint('qr_expires_at', { mode: 'number' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// Linked device credentials and inbound queue

/** The linked device's own credentials, encrypted in chunks the gateway never reads. */
export const channelAuth = pgTable('channel_auth', {
  tenantId: tenantIdColumn(),
  channelId: uuid('channel_id')
    .primaryKey()
    .references(() => channels.id, { onDelete: 'cascade' }),
  profileId: uuid('profile_id')
    .notNull()
    .references(() => agents.id, { onDelete: 'cascade' }),
  chunks: jsonb('chunks').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const inboxStatus = pgEnum('inbox_status', ['pending', 'submitted', 'discarded']);

/** What a device received before the gateway could turn it into a run. */
export const channelInbox = pgTable(
  'channel_inbox',
  {
    tenantId: tenantIdColumn(),
    id: text('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    generation: integer('generation').notNull(),
    message: jsonb('message').notNull(),
    status: inboxStatus('status').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('channel_inbox_pending').on(table.channelId, table.status, table.receivedAt)],
);

/** The durable feed the panel follows, ordered by a single sequence. */
export const events = pgTable(
  'events',
  {
    tenantId: tenantIdColumn(),
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    runId: uuid('run_id'),
    type: text('type').notNull(),
    data: jsonb('data'),
    createdAt,
  },
  (table) => [index('events_cursor').on(table.profileId, table.id)],
);

export const mediaAssets = pgTable(
  'media_assets',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id').references(() => sessions.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'cascade' }),
    runId: uuid('run_id').references(() => runs.id, { onDelete: 'cascade' }),
    sourceKey: text('source_key').notNull(),
    mimeType: text('mime_type').notNull(),
    data: text('data').notNull(),
    bytes: integer('bytes').notNull(),
    voice: boolean('voice').notNull().default(false),
    name: text('name'),
    analysis: text('analysis'),
    held: boolean('held').notNull().default(false),
    createdAt,
  },
  (table) => [
    uniqueIndex('media_source').on(table.profileId, table.sourceKey),
    index('media_session').on(table.profileId, table.sessionId),
  ],
);

/**
 * Phones paired to this gateway. A device acts with the owner's access, so only the hash of its
 * token is kept, and a revoked row stays to explain itself rather than being deleted.
 */
export const devices = pgTable(
  'devices',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    // What the phone calls itself; the owner can rename it.
    name: text('name').notNull(),
    platform: text('platform').$type<'ios' | 'android'>().notNull(),
    tokenHash: text('token_hash').notNull(),
    // The Expo push token; one token belongs to one device at a time.
    pushToken: text('push_token'),
    previews: boolean('previews').notNull().default(true),
    // The conversation open on the phone while the app is in the foreground, and when the phone
    // last said so; a focus not renewed for two minutes is ignored.
    focusedSession: uuid('focused_session'),
    focusedAt: timestamp('focused_at', { withTimezone: true }),
    createdAt,
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [uniqueIndex('devices_token_hash').on(table.tokenHash)],
);

/** One-time codes behind a QR code; stored hashed, spent by the first phone to send them. */
export const devicePairings = pgTable('device_pairings', {
  tenantId: tenantIdColumn(),
  codeHash: text('code_hash').primaryKey(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
});

/**
 * A file of the agents' workspace reachable by an unguessable link (`file-links/`). Only the
 * token's SHA-256 is kept, so this table cannot be read back into working links. `path` is the
 * file's real path relative to the workspace root, and `bytes` and `modified_ms` are the file as
 * it was shared: a link serves that file and nothing written over it later.
 */
export const fileLinks = pgTable(
  'file_links',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    // The conversation it was made in, for the record; a link outlives a deleted one.
    sessionId: uuid('session_id').references(() => sessions.id, { onDelete: 'set null' }),
    tokenHash: text('token_hash').notNull(),
    path: text('path').notNull(),
    bytes: bigint('bytes', { mode: 'number' }).notNull(),
    // Whole milliseconds since the epoch, as `stat` reports the modification time.
    modifiedMs: bigint('modified_ms', { mode: 'number' }).notNull(),
    createdAt,
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('file_links_token_hash').on(table.tokenHash),
    index('file_links_profile_expires').on(table.profileId, table.expiresAt),
  ],
);

// Agent groups

// Only group messages are shared. Each participating agent keeps its own inference history.
export const agentGroups = pgTable(
  'agent_groups',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    agentIds: uuid('agent_ids').array().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('agent_groups_recent').on(t.tenantId, t.updatedAt.desc())],
);

export const groupMessages = pgTable(
  'group_messages',
  {
    tenantId: tenantIdColumn(),
    id: uuid('id').primaryKey().defaultRandom(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => agentGroups.id, { onDelete: 'cascade' }),
    requestId: uuid('request_id').notNull(),
    agentId: uuid('agent_id'),
    seq: bigserial('seq', { mode: 'number' }).notNull(),
    text: text('text').notNull(),
    status: text('status').$type<'pending' | 'complete' | 'failed'>().notNull(),
    createdAt,
  },
  (t) => [
    index('group_messages_history').on(t.tenantId, t.groupId, t.seq.desc()),
    uniqueIndex('group_message_request').on(t.groupId, t.requestId, t.agentId),
    uniqueIndex('group_owner_request').on(t.groupId, t.requestId).where(sql`${t.agentId} IS NULL`),
  ],
);
