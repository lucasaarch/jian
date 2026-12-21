/**
 * The active Gateway's PostgreSQL schema. Drizzle uses these declarations for queries and
 * migration generation. The jian namespace has its own migration history and can be created
 * in a database that still contains the previous Gateway's public tables.
 *
 * Agents, provider accounts, conversations and execution state belong to a tenant.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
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
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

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
const binaryBytes = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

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
  'conversations',
  'artifacts',
  'usage',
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
    agentId: uuid('agent_id'),
    conversationId: uuid('conversation_id'),
    artifactId: uuid('artifact_id'),
    focusArtifact: boolean('focus_artifact').notNull().default(false),
    notice: text('notice').$type<'completed' | 'waiting' | 'failed'>(),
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
    credential: binaryBytes('credential').notNull(),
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
    challenge: binaryBytes('challenge'),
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

export const conversationProtection = jian.enum('conversation_protection', ['auto', 'full']);
export const conversationRole = jian.enum('conversation_role', [
  'system',
  'user',
  'assistant',
  'tool',
]);
export const turnStatus = jian.enum('turn_status', [
  'running',
  'completed',
  'failed',
  'interrupted',
]);

export const turnReasoningEffort = jian.enum('turn_reasoning_effort', [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
]);

/** Sources are selected by the Desktop when it creates a conversation. */
export type ConversationSources =
  | { kind: 'folders'; folders: string[] }
  | { kind: 'repositories'; repositories: string[] };

export const conversations = jian.table(
  'conversations',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    agentId: uuid('agent_id').notNull(),
    title: text('title'),
    protection: conversationProtection('protection').notNull().default('full'),
    sources: jsonb('sources').$type<ConversationSources>(),
    contextSummary: text('context_summary'),
    contextSummaryThroughSequence: integer('context_summary_through_sequence'),
    contextSummarizedAt: timestamp('context_summarized_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    lastCompletedAt: timestamp('last_completed_at', { withTimezone: true }),
    mediaIndexed: boolean('media_indexed').notNull().default(false),
    channel: text('channel').$type<'whatsapp' | 'telegram'>(),
    channelProvider: providerKind('channel_provider'),
    channelAccountId: uuid('channel_account_id'),
    channelModelId: text('channel_model_id'),
    channelEffort: turnReasoningEffort('channel_effort'),
    channelFast: boolean('channel_fast'),
  },
  (table) => [
    unique('conversations_tenant_id_unique').on(table.tenantId, table.id),
    unique('conversations_agent_id_unique').on(table.tenantId, table.agentId, table.id),
    index('conversations_agent_updated').on(
      table.tenantId,
      table.agentId,
      table.updatedAt,
      table.id,
    ),
    foreignKey({
      columns: [table.tenantId, table.agentId],
      foreignColumns: [agents.tenantId, agents.id],
    }).onDelete('cascade'),
  ],
);

/** One execution per conversation at a time. The caller's request ID is the replay key. */
export const conversationRuns = jian.table(
  'conversation_runs',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    agentId: uuid('agent_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    requestId: uuid('request_id').notNull(),
    requestFingerprint: text('request_fingerprint').notNull(),
    status: turnStatus('status').notNull().default('running'),
    provider: providerKind('provider').notNull(),
    accountId: uuid('account_id').notNull(),
    modelId: text('model_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    leaseUntil: timestamp('lease_until', { withTimezone: true }).notNull(),
    retryAt: timestamp('retry_at', { withTimezone: true }),
    retryCount: integer('retry_count').notNull().default(0),
    cancelRequestedAt: timestamp('cancel_requested_at', { withTimezone: true }),
    createdAt: createdAt(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    inputTokens: integer('input_tokens'),
    contextInputTokens: integer('context_input_tokens'),
    outputTokens: integer('output_tokens'),
    totalTokens: integer('total_tokens'),
    cachedInputTokens: integer('cached_input_tokens'),
    costUsd: doublePrecision('cost_usd'),
    contextActivitySummary: text('context_activity_summary'),
    contextActivityThroughStep: integer('context_activity_through_step').notNull().default(0),
  },
  (table) => [
    unique('conversation_runs_request').on(table.tenantId, table.agentId, table.requestId),
    uniqueIndex('conversation_runs_active')
      .on(table.tenantId, table.conversationId)
      .where(sql`${table.status} = 'running'`),
    index('conversation_runs_conversation').on(
      table.tenantId,
      table.conversationId,
      table.createdAt,
    ),
    index('conversation_runs_usage')
      .on(table.tenantId, table.createdAt)
      .where(sql`${table.status} = 'completed'`),
    index('conversation_runs_expiry').on(table.leaseUntil).where(sql`${table.status} = 'running'`),
    foreignKey({
      columns: [table.tenantId, table.agentId, table.conversationId],
      foreignColumns: [conversations.tenantId, conversations.agentId, conversations.id],
    }).onDelete('cascade'),
  ],
);

/** The admitted inference settings needed to finish an open run, including after a takeover. */
export const conversationRunSettings = jian.table('conversation_run_settings', {
  runId: uuid('run_id')
    .primaryKey()
    .references(() => conversationRuns.id, { onDelete: 'cascade' }),
  agentName: text('agent_name').notNull(),
  instructions: text('instructions').notNull(),
  maxOutputTokens: integer('max_output_tokens'),
  temperature: doublePrecision('temperature'),
  reasoningEffort: turnReasoningEffort('reasoning_effort'),
  fast: boolean('fast'),
  inspectorBrowser: boolean('inspector_browser').notNull().default(false),
  cloudCredential: binaryBytes('cloud_credential'),
  titlePrompt: text('title_prompt'),
  objectiveContinuation: boolean('objective_continuation').notNull().default(false),
  forceContextCompaction: boolean('force_context_compaction').notNull().default(false),
  workerReportsThrough: integer('worker_reports_through').notNull().default(0),
  contextActivitySummary: text('context_activity_summary'),
  contextActivityThroughStep: integer('context_activity_through_step').notNull().default(0),
  referenceContext: text('reference_context'),
  queuedVoiceMessageId: uuid('queued_voice_message_id'),
});

export const objectiveStatus = jian.enum('objective_status', [
  'active',
  'blocked',
  'completed',
  'cancelled',
]);

/** The agent owns one objective per conversation, including while the thread is idle. */
export const conversationObjectives = jian.table(
  'conversation_objectives',
  {
    tenantId: tenantId(),
    agentId: uuid('agent_id').notNull(),
    conversationId: uuid('conversation_id').primaryKey(),
    text: text('text').notNull(),
    status: objectiveStatus('status').notNull().default('active'),
    note: text('note'),
    continuations: integer('continuations').notNull().default(0),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.agentId, table.conversationId],
      foreignColumns: [conversations.tenantId, conversations.agentId, conversations.id],
    }).onDelete('cascade'),
  ],
);

export const workerStatus = jian.enum('conversation_worker_status', [
  'running',
  'completed',
  'cancelled',
  'failed',
]);

/** Workers are scoped through their run. The original tool call fixes their identity. */
export const conversationWorkers = jian.table(
  'conversation_workers',
  {
    id: uuid('id').primaryKey(),
    runId: uuid('run_id')
      .notNull()
      .references(() => conversationRuns.id, { onDelete: 'cascade' }),
    toolId: uuid('tool_id').notNull(),
    ordinal: integer('ordinal').notNull(),
    attempts: integer('attempts').notNull().default(0),
    brief: text('brief').notNull(),
    status: workerStatus('status').notNull().default('running'),
    result: text('result'),
    createdAt: createdAt(),
  },
  (table) => [unique('conversation_workers_tool').on(table.runId, table.toolId, table.ordinal)],
);

/** Plain text in its own column. Multipart messages carry a variable list of media or text parts. */
export const conversationMessages = jian.table(
  'conversation_messages',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    conversationId: uuid('conversation_id').notNull(),
    runId: uuid('run_id').references(() => conversationRuns.id, { onDelete: 'cascade' }),
    sequence: integer('sequence').notNull(),
    role: conversationRole('role').notNull(),
    text: text('text'),
    parts: jsonb('parts').$type<unknown[]>(),
    createdAt: createdAt(),
    inProgress: boolean('in_progress').notNull().default(false),
    liveDelegated: boolean('live_delegated').notNull().default(false),
    referenceOnly: boolean('reference_only').notNull().default(false),
  },
  (table) => [
    unique('conversation_messages_sequence').on(
      table.tenantId,
      table.conversationId,
      table.sequence,
    ),
    index('conversation_messages_run').on(table.runId),
    foreignKey({
      columns: [table.tenantId, table.conversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }).onDelete('cascade'),
    check('conversation_messages_content', sql`num_nonnulls(${table.text}, ${table.parts}) = 1`),
  ],
);

export const conversationMediaOrigin = jian.enum('conversation_media_origin', [
  'received',
  'generated',
]);

export const conversationArtifactType = jian.enum('conversation_artifact_type', [
  'html',
  'react',
  'markdown',
  'svg',
  'mermaid',
]);
export const conversationArtifactVisibility = jian.enum('conversation_artifact_visibility', [
  'private',
  'public',
]);

/** Durable call history. The voice socket remains on the replica that admitted it. */
export const liveCalls = jian.table(
  'live_calls',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    agentId: uuid('agent_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    messageId: uuid('message_id')
      .notNull()
      .unique()
      .references(() => conversationMessages.id, { onDelete: 'cascade' }),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    transcript: text('transcript').notNull().default(''),
    summary: text('summary'),
    summaryReady: boolean('summary_ready').notNull().default(false),
  },
  (table) => [
    uniqueIndex('live_calls_active_tenant').on(table.tenantId).where(sql`${table.endedAt} IS NULL`),
    foreignKey({
      columns: [table.tenantId, table.agentId, table.conversationId],
      foreignColumns: [conversations.tenantId, conversations.agentId, conversations.id],
    }).onDelete('cascade'),
  ],
);

/**
 * Stable file IDs for chat attachments. Received files point to the original
 * saved message part. Generated files carry their bytes here so SSE frames and
 * resumed model conversations only need to keep the content ID.
 */
export const conversationMedia = jian.table(
  'conversation_media',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    agentId: uuid('agent_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    messageId: uuid('message_id').references(() => conversationMessages.id, {
      onDelete: 'cascade',
    }),
    partIndex: integer('part_index'),
    toolId: uuid('tool_id'),
    origin: conversationMediaOrigin('origin').notNull(),
    name: text('name').notNull(),
    mimeType: text('mime_type').notNull(),
    bytes: integer('bytes').notNull(),
    content: binaryBytes('content'),
    transcript: text('transcript'),
    createdAt: createdAt(),
  },
  (table) => [
    unique('conversation_media_received_part').on(table.messageId, table.partIndex),
    unique('conversation_media_tool').on(table.toolId),
    index('conversation_media_scope_date').on(
      table.tenantId,
      table.agentId,
      table.conversationId,
      table.createdAt,
    ),
    foreignKey({
      columns: [table.tenantId, table.agentId, table.conversationId],
      foreignColumns: [conversations.tenantId, conversations.agentId, conversations.id],
    }).onDelete('cascade'),
    check(
      'conversation_media_storage',
      sql`(
      ${table.origin} = 'received' AND ${table.messageId} IS NOT NULL AND ${table.partIndex} IS NOT NULL AND ${table.content} IS NULL
    ) OR (
      ${table.origin} = 'generated' AND ${table.toolId} IS NOT NULL AND ${table.content} IS NOT NULL
    )`,
    ),
  ],
);

/** Agent-authored documents shown beside one conversation, with an immutable version history. */
export const conversationArtifacts = jian.table(
  'conversation_artifacts',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    agentId: uuid('agent_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    sourceToolId: uuid('source_tool_id').notNull().unique(),
    title: text('title').notNull(),
    type: conversationArtifactType('type').notNull(),
    visibility: conversationArtifactVisibility('visibility').notNull().default('private'),
    publicToken: text('public_token'),
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index('conversation_artifacts_conversation_updated').on(
      table.tenantId,
      table.agentId,
      table.conversationId,
      table.updatedAt,
    ),
    uniqueIndex('conversation_artifacts_public_token')
      .on(table.publicToken)
      .where(sql`${table.publicToken} IS NOT NULL`),
    foreignKey({
      columns: [table.tenantId, table.agentId, table.conversationId],
      foreignColumns: [conversations.tenantId, conversations.agentId, conversations.id],
    }).onDelete('cascade'),
    check('conversation_artifacts_version_positive', sql`${table.version} >= 1`),
    check(
      'conversation_artifacts_visibility_token',
      sql`(${table.visibility} = 'private' AND ${table.publicToken} IS NULL) OR (${table.visibility} = 'public' AND ${table.publicToken} IS NOT NULL)`,
    ),
  ],
);

/** Source revisions are append-only; a tool call can create at most one revision. */
export const conversationArtifactVersions = jian.table(
  'conversation_artifact_versions',
  {
    artifactId: uuid('artifact_id')
      .notNull()
      .references(() => conversationArtifacts.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    toolId: uuid('tool_id').notNull().unique(),
    content: text('content').notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.artifactId, table.version] }),
    check('conversation_artifact_versions_number_positive', sql`${table.version} >= 1`),
    check(
      'conversation_artifact_versions_content_size',
      sql`length(${table.content}) BETWEEN 1 AND 400000`,
    ),
  ],
);

export const conversationToolStatus = jian.enum('conversation_tool_status', [
  'pending',
  'running',
  'done',
]);

/** A proposed call survives inference retries. A started call cannot be assumed safe to repeat. */
export const conversationToolCalls = jian.table(
  'conversation_tool_calls',
  {
    id: uuid('id').primaryKey(),
    runId: uuid('run_id')
      .notNull()
      .references(() => conversationRuns.id, { onDelete: 'cascade' }),
    draftId: uuid('draft_id')
      .notNull()
      .references(() => conversationMessages.id, { onDelete: 'cascade' }),
    step: integer('step').notNull(),
    position: integer('position').notNull(),
    textOffset: integer('text_offset').notNull(),
    callId: text('call_id').notNull(),
    name: text('name').notNull(),
    input: jsonb('input').notNull(),
    status: conversationToolStatus('status').notNull().default('pending'),
    browserDeadline: timestamp('browser_deadline', { withTimezone: true }),
    browserClaimedAt: timestamp('browser_claimed_at', { withTimezone: true }),
    output: jsonb('output'),
    isError: boolean('is_error').notNull().default(false),
  },
  (table) => [
    unique('conversation_tool_calls_position').on(table.draftId, table.step, table.position),
    index('conversation_tool_calls_run').on(table.runId),
  ],
);

/** Replayable SSE frames. Event payload shape depends on the frame type. */
export const conversationRunEvents = jian.table(
  'conversation_run_events',
  {
    runId: uuid('run_id')
      .notNull()
      .references(() => conversationRuns.id, { onDelete: 'cascade' }),
    sequence: integer('sequence').notNull(),
    event: jsonb('event').$type<Record<string, unknown>>().notNull(),
  },
  (table) => [primaryKey({ columns: [table.runId, table.sequence] })],
);

/** Follow-ups are ordered under the conversation lock and consumed in the same run. */
export const conversationRunInputs = jian.table(
  'conversation_run_inputs',
  {
    runId: uuid('run_id')
      .notNull()
      .references(() => conversationRuns.id, { onDelete: 'cascade' }),
    id: uuid('id').notNull(),
    sequence: integer('sequence').notNull(),
    text: text('text').notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.id] }),
    unique('conversation_run_inputs_sequence').on(table.runId, table.sequence),
  ],
);

/** A Stop can arrive before the matching POST is admitted on another HTTP connection. */
export const conversationTurnCancellations = jian.table(
  'conversation_turn_cancellations',
  {
    tenantId: tenantId(),
    agentId: uuid('agent_id').notNull(),
    requestId: uuid('request_id').notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.agentId, table.requestId] }),
    index('conversation_turn_cancellations_created').on(table.createdAt),
    foreignKey({
      columns: [table.tenantId, table.agentId],
      foreignColumns: [agents.tenantId, agents.id],
    }).onDelete('cascade'),
  ],
);

/** Agent memories and their undirected links are confined to a single tenant and agent. */
export const agentMemories = jian.table(
  'agent_memories',
  {
    tenantId: tenantId(),
    agentId: uuid('agent_id').notNull(),
    key: text('key').notNull(),
    content: text('content').notNull(),
    sourceConversationId: uuid('source_conversation_id').references(() => conversations.id, {
      onDelete: 'set null',
    }),
    updatedAt: updatedAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.agentId, table.key] }),
    index('agent_memories_recent').on(table.tenantId, table.agentId, table.updatedAt),
    foreignKey({
      columns: [table.tenantId, table.agentId],
      foreignColumns: [agents.tenantId, agents.id],
    }).onDelete('cascade'),
  ],
);

export const agentMemoryLinks = jian.table(
  'agent_memory_links',
  {
    tenantId: tenantId(),
    agentId: uuid('agent_id').notNull(),
    firstKey: text('first_key').notNull(),
    secondKey: text('second_key').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.agentId, table.firstKey, table.secondKey] }),
    foreignKey({
      columns: [table.tenantId, table.agentId, table.firstKey],
      foreignColumns: [agentMemories.tenantId, agentMemories.agentId, agentMemories.key],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.agentId, table.secondKey],
      foreignColumns: [agentMemories.tenantId, agentMemories.agentId, agentMemories.key],
    }).onDelete('cascade'),
  ],
);

export const webSearchConnections = jian.table(
  'web_search_connections',
  {
    tenantId: tenantId(),
    provider: defaultSearchProvider('provider').notNull(),
    credential: binaryBytes('credential').notNull(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.provider] })],
);

export const skillSource = jian.enum('skill_source', ['imported', 'agent', 'owner']);
export const workspaceSkills = jian.table(
  'workspace_skills',
  {
    tenantId: tenantId(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    instructions: text('instructions').notNull(),
    version: integer('version').notNull().default(1),
    available: boolean('available').notNull().default(true),
    source: skillSource('source').notNull(),
    authorAgentId: uuid('author_agent_id').references(() => agents.id, { onDelete: 'set null' }),
    updatedAt: updatedAt(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.name] })],
);

export const workspaceSkillRevisions = jian.table(
  'workspace_skill_revisions',
  {
    tenantId: tenantId(),
    name: text('name').notNull(),
    version: integer('version').notNull(),
    description: text('description').notNull(),
    instructions: text('instructions').notNull(),
    available: boolean('available').notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.name, table.version] }),
    foreignKey({
      columns: [table.tenantId, table.name],
      foreignColumns: [workspaceSkills.tenantId, workspaceSkills.name],
    }).onDelete('cascade'),
  ],
);

export const disabledAgentSkills = jian.table(
  'disabled_agent_skills',
  {
    tenantId: tenantId(),
    agentId: uuid('agent_id').notNull(),
    name: text('name').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.agentId, table.name] }),
    foreignKey({
      columns: [table.tenantId, table.agentId],
      foreignColumns: [agents.tenantId, agents.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.name],
      foreignColumns: [workspaceSkills.tenantId, workspaceSkills.name],
    }).onDelete('cascade'),
  ],
);

export const cloudGatewayLinks = jian.table('cloud_gateway_links', {
  tenantId: tenantId().primaryKey(),
  credential: binaryBytes('credential').notNull(),
});

/** Transport options are sealed together because imported process arguments may contain secrets. */
export const mcpConnections = jian.table(
  'mcp_connections',
  {
    tenantId: tenantId(),
    name: text('name').notNull(),
    transport: text('transport').$type<'http' | 'stdio'>().notNull(),
    officialPlugin: text('official_plugin'),
    options: binaryBytes('options').notNull(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.name] })],
);

/** The authorization code verifier, registration and tokens are sealed as one document. */
export const mcpOAuthSessions = jian.table(
  'mcp_oauth_sessions',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId(),
    name: text('name').notNull(),
    data: binaryBytes('data').notNull(),
    connected: boolean('connected').notNull().default(false),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    unique('mcp_oauth_sessions_name').on(table.tenantId, table.name),
    index('mcp_oauth_sessions_expiry').on(table.expiresAt).where(sql`NOT ${table.connected}`),
  ],
);

export const backgroundJobState = jian.enum('background_job_state', [
  'queued',
  'running',
  'succeeded',
  'failed',
]);
export const backgroundJobKind = jian.enum('background_job_kind', ['schedule', 'channel']);

/**
 * A job ID is also the request ID of its durable conversation turn. Lease claims
 * bind subsequent writes to one attempt. The typed columns snapshot admission
 * so a retried job can still use the same conversation and model after edits.
 */
export const backgroundJobs = jian.table(
  'background_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    agentId: uuid('agent_id').notNull(),
    kind: backgroundJobKind('kind').notNull(),
    subjectId: uuid('subject_id').notNull(),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
    manual: boolean('manual').notNull().default(false),
    state: backgroundJobState('state').notNull().default('queued'),
    nextCheckAt: timestamp('next_check_at', { withTimezone: true }).notNull().defaultNow(),
    leaseId: uuid('lease_id'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    conversationId: uuid('conversation_id'),
    conversationRunId: uuid('conversation_run_id'),
    prompt: text('prompt').notNull(),
    referenceContext: text('reference_context'),
    provider: providerKind('provider'),
    accountId: uuid('account_id'),
    modelId: text('model_id'),
    jobError: text('job_error'),
    resultText: text('result_text'),
    reasoningEffort: turnReasoningEffort('reasoning_effort'),
    fast: boolean('fast'),
    createdAt: createdAt(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.agentId],
      foreignColumns: [agents.tenantId, agents.id],
    }).onDelete('cascade'),
    unique('background_jobs_tenant_id').on(table.tenantId, table.id),
    index('background_jobs_due')
      .on(table.nextCheckAt, table.leaseUntil)
      .where(sql`${table.state} IN ('queued', 'running')`),
    index('background_jobs_subject').on(
      table.tenantId,
      table.kind,
      table.subjectId,
      table.createdAt,
    ),
    uniqueIndex('background_jobs_schedule_due')
      .on(table.tenantId, table.subjectId, table.dueAt)
      .where(sql`${table.kind} = 'schedule' AND NOT ${table.manual}`),
  ],
);

export const agentSchedules = jian.table(
  'agent_schedules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    agentId: uuid('agent_id').notNull(),
    name: text('name').notNull(),
    instruction: text('instruction').notNull(),
    conversationId: uuid('conversation_id'),
    provider: providerKind('provider'),
    accountId: uuid('account_id'),
    modelId: text('model_id'),
    at: timestamp('scheduled_at', { withTimezone: true }),
    cron: text('cron'),
    timeZone: text('time_zone').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }),
    createdBy: text('created_by').$type<'owner' | 'agent'>().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.agentId],
      foreignColumns: [agents.tenantId, agents.id],
    }).onDelete('cascade'),
    index('agent_schedules_agent').on(table.tenantId, table.agentId),
    index('agent_schedules_due').on(table.nextRunAt).where(sql`${table.enabled}`),
    check('agent_schedules_timing', sql`(${table.at} IS NULL) <> (${table.cron} IS NULL)`),
  ],
);

export const channelKind = jian.enum('channel_kind', ['whatsapp', 'telegram']);
export const channelConnectionState = jian.enum('channel_connection_state', [
  'disconnected',
  'connecting',
  'qr',
  'connected',
  'error',
]);

/** Personal links share WhatsApp transport only. Their credentials, history and inbox never mix. */
export const communicationConnections = jian.table(
  'communication_connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    agentId: uuid('agent_id').notNull(),
    type: channelKind('type').notNull(),
    personal: boolean('personal').notNull().default(false),
    label: text('label'),
    address: text('address'),
    enabled: boolean('enabled').notNull().default(true),
    allowAllContacts: boolean('allow_all_contacts').notNull().default(false),
    desired: boolean('desired').notNull().default(true),
    connection: channelConnectionState('connection').notNull().default('connecting'),
    error: text('error'),
    qr: binaryBytes('qr'),
    secret: binaryBytes('secret'),
    generation: uuid('generation').notNull().defaultRandom(),
    leaseId: uuid('lease_id'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    nextConnectAt: timestamp('next_connect_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.agentId],
      foreignColumns: [agents.tenantId, agents.id],
    }).onDelete('cascade'),
    unique('agent_channels_kind').on(table.tenantId, table.agentId, table.type, table.personal),
    uniqueIndex('agent_channels_telegram_bot')
      .on(table.address)
      .where(sql`${table.type} = 'telegram'`),
    unique('agent_channels_tenant_agent_id').on(table.tenantId, table.agentId, table.id),
    index('agent_channels_connect').on(table.nextConnectAt).where(sql`${table.desired}`),
    check(
      'agent_channels_personal_whatsapp',
      sql`NOT ${table.personal} OR ${table.type} = 'whatsapp'`,
    ),
  ],
);

export const linkedWhatsAppKeys = jian.table(
  'linked_whatsapp_keys',
  {
    channelId: uuid('channel_id')
      .notNull()
      .references(() => communicationConnections.id, { onDelete: 'cascade' }),
    category: text('category').notNull(),
    key: text('key_id').notNull(),
    value: binaryBytes('value').notNull(),
  },
  (table) => [primaryKey({ columns: [table.channelId, table.category, table.key] })],
);

export const contactStatus = jian.enum('contact_status', ['pending', 'approved', 'blocked']);
export const channelContacts = jian.table(
  'channel_contacts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    agentId: uuid('agent_id').notNull(),
    channelId: uuid('channel_id').notNull(),
    chatId: text('chat_id').notNull(),
    displayName: text('display_name'),
    handle: text('handle'),
    scope: text('scope').$type<'direct' | 'group'>().notNull(),
    status: contactStatus('status').notNull().default('pending'),
    aiReplies: boolean('ai_replies').notNull().default(true),
    owner: boolean('owner').notNull().default(false),
    personId: uuid('person_id'),
    conversationId: uuid('conversation_id'),
    avatar: text('avatar'),
    avatarCheckedAt: timestamp('avatar_checked_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.agentId, table.channelId],
      foreignColumns: [
        communicationConnections.tenantId,
        communicationConnections.agentId,
        communicationConnections.id,
      ],
    }).onDelete('cascade'),
    unique('channel_contacts_chat').on(table.channelId, table.chatId),
    index('channel_contacts_agent').on(table.tenantId, table.agentId, table.status),
    uniqueIndex('channel_contacts_owner')
      .on(table.tenantId, table.agentId)
      .where(sql`${table.owner}`),
  ],
);

/** The external ID is accepted once. A delivery stays linked to the same job even after retries. */
export const channelInbox = jian.table(
  'channel_inbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => communicationConnections.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => channelContacts.id, { onDelete: 'cascade' }),
    externalId: text('external_id').notNull(),
    body: text('body').notNull(),
    attachment: binaryBytes('attachment'),
    preparedContent: binaryBytes('prepared_content'),
    replyRequested: boolean('reply_requested').notNull(),
    deliveryState: text('delivery_state').$type<'ready' | 'sending' | 'sent' | 'uncertain'>(),
    deliveryStartedAt: timestamp('delivery_started_at', { withTimezone: true }),
    jobId: uuid('job_id').references(() => backgroundJobs.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (table) => [
    unique('channel_inbox_external_id').on(table.channelId, table.externalId),
    index('channel_inbox_contact_order').on(table.contactId, table.createdAt),
    unique('channel_inbox_job').on(table.jobId),
  ],
);

export const personalChats = jian.table(
  'personal_chats',
  {
    channelId: uuid('channel_id')
      .notNull()
      .references(() => communicationConnections.id, { onDelete: 'cascade' }),
    chatId: text('chat_id').notNull(),
    name: text('name'),
    namePriority: integer('name_priority').notNull().default(0),
    archived: boolean('archived'),
    unread: integer('unread'),
    updatedAt: updatedAt(),
  },
  (table) => [primaryKey({ columns: [table.channelId, table.chatId] })],
);

export const personalMessages = jian.table(
  'personal_messages',
  {
    channelId: uuid('channel_id')
      .notNull()
      .references(() => communicationConnections.id, { onDelete: 'cascade' }),
    chatId: text('chat_id').notNull(),
    providerId: text('provider_id').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    fromMe: boolean('from_me').notNull(),
    content: binaryBytes('content').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.channelId, table.chatId, table.providerId] }),
    index('personal_messages_recent').on(table.channelId, table.occurredAt),
    index('personal_messages_chat_recent').on(table.channelId, table.chatId, table.occurredAt),
  ],
);
