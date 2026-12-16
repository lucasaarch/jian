/**
 * Serves defaults for Desktop settings and the composer. PostgreSQL stores one
 * typed row per setting. A row with no agent ID belongs to the tenant. For an agent,
 * an absent row inherits the tenant setting and a row with a null value clears it.
 *
 * Updates preserve omitted fields. Agent updates can remove overrides with `inherit`. Provider-dependent choices are validated while
 * holding the tenant lock, so an account cannot be switched or revoked between
 * validation and the commit. The event commits alongside the settings it announces.
 */
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { JianDatabase, JianTransaction } from '#gateway/database/default.js';
import { recordGatewayChange } from '#gateway/features/events/changes.js';
import { lockTenantForProviderWrites } from '#gateway/features/providers/accounts.js';
import { agents, defaultField, defaultSelections, tenants } from '#gateway/schema.js';
import { type Defaults, defaultsSchema, type Field, patchSchema } from './settings.js';
import { validateSelections } from './validation.js';

type SelectionRow = typeof defaultSelections.$inferSelect;
type SelectionScope = { tenantId: string; agentId: string | null };
type Database = JianDatabase | JianTransaction;
const emptyDefaults: Defaults = {
  conversationModel: null,
  webSearchProvider: null,
  audioAccountId: null,
  liveVoice: null,
  speech: null,
  imageGenerationModel: null,
};

// Mapping between public settings and typed rows

function toSelectionRow(
  scope: SelectionScope,
  field: Field,
  value: Defaults[Field],
): typeof defaultSelections.$inferInsert {
  if (value === null) return { ...scope, field };
  if (typeof value === 'string') {
    if (field === 'webSearchProvider') {
      return {
        ...scope,
        field,
        searchProvider: defaultsSchema.shape.webSearchProvider.parse(value),
      };
    }
    return { ...scope, field, accountId: value };
  }
  if ('disabled' in value) return { ...scope, field, voiceDisabled: true };

  return {
    ...scope,
    field,
    accountId: value.accountId,
    provider: value.provider,
    ...('modelId' in value ? { modelId: value.modelId } : {}),
    ...('voiceId' in value ? { voiceId: value.voiceId } : {}),
    ...('language' in value ? { language: value.language } : {}),
  };
}

function readSelectionValue(row: SelectionRow) {
  if (row.field === 'webSearchProvider') return row.searchProvider;
  if (row.field === 'audioAccountId') return row.accountId;
  if (row.field === 'liveVoice' && row.voiceDisabled) return { disabled: true };
  if (!row.accountId || !row.provider) return null;

  const account = { accountId: row.accountId, provider: row.provider };
  if (row.field === 'conversationModel' || row.field === 'imageGenerationModel') {
    return { ...account, modelId: row.modelId };
  }
  return { ...account, voiceId: row.voiceId ?? undefined, language: row.language ?? undefined };
}

function savedSelections(rows: SelectionRow[]): Partial<Defaults> {
  return patchSchema.parse(
    Object.fromEntries(rows.map((row) => [row.field, readSelectionValue(row)])),
  );
}

function forScope({ tenantId, agentId }: SelectionScope) {
  return and(
    eq(defaultSelections.tenantId, tenantId),
    agentId ? eq(defaultSelections.agentId, agentId) : isNull(defaultSelections.agentId),
  );
}

// Reading tenant settings and agent overrides

export async function readTenantDefaults(db: Database, tenantId: string): Promise<Defaults> {
  const rows = await db
    .select()
    .from(defaultSelections)
    .where(forScope({ tenantId, agentId: null }));
  return { ...emptyDefaults, ...savedSelections(rows) };
}

async function readAgentSelections(db: Database, tenantId: string, agentId: string) {
  const rows = await db
    .select()
    .from(defaultSelections)
    .where(
      and(
        eq(defaultSelections.tenantId, tenantId),
        or(isNull(defaultSelections.agentId), eq(defaultSelections.agentId, agentId)),
      ),
    );
  const tenantRows = rows.filter((row) => row.agentId === null);
  const agentRows = rows.filter((row) => row.agentId === agentId);
  const inherited = { ...emptyDefaults, ...savedSelections(tenantRows) };
  const overrides = savedSelections(agentRows);
  return { inherited, overrides, effective: { ...inherited, ...overrides } };
}

/** Resolve a turn's model against the defaults visible in its admission transaction. */
export async function readDefaultConversationModel(
  db: Database,
  tenantId: string,
  agentId: string,
) {
  const rows = await db
    .select()
    .from(defaultSelections)
    .where(
      and(
        eq(defaultSelections.tenantId, tenantId),
        eq(defaultSelections.field, 'conversationModel'),
        or(isNull(defaultSelections.agentId), eq(defaultSelections.agentId, agentId)),
      ),
    );
  const selected = rows.find((row) => row.agentId === agentId) ?? rows.find((row) => !row.agentId);
  if (!selected) return null;
  return defaultsSchema.shape.conversationModel.parse(readSelectionValue(selected));
}

// Applying a patch and publishing its change

async function saveSelections(
  tx: JianTransaction,
  scope: SelectionScope,
  changes: Partial<Defaults>,
  inherit: Field[],
) {
  const explicit = { ...changes };
  // Inherit takes precedence if a caller sends the same field in both lists.
  for (const field of inherit) delete explicit[field];

  const rows = defaultField.enumValues.flatMap((field) => {
    const value = explicit[field];
    return value === undefined ? [] : [toSelectionRow(scope, field, value)];
  });
  if (!rows.length && !inherit.length) return;

  await validateSelections(tx, scope.tenantId, explicit);
  if (rows.length) {
    await tx
      .insert(defaultSelections)
      .values(rows)
      .onConflictDoUpdate({
        target: [defaultSelections.tenantId, defaultSelections.agentId, defaultSelections.field],
        set: {
          accountId: sql`excluded.account_id`,
          provider: sql`excluded.provider`,
          modelId: sql`excluded.model_id`,
          searchProvider: sql`excluded.search_provider`,
          voiceId: sql`excluded.voice_id`,
          language: sql`excluded.language`,
          voiceDisabled: sql`excluded.voice_disabled`,
        },
      });
  }
  if (inherit.length) {
    await tx
      .delete(defaultSelections)
      .where(and(forScope(scope), inArray(defaultSelections.field, inherit)));
  }

  await recordGatewayChange(tx, scope.tenantId, {
    resource: 'defaults',
    action: 'updated',
    id: scope.agentId,
  });
}

function findAgent(db: Database, tenantId: string, agentId: string) {
  return db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.tenantId, tenantId), eq(agents.id, agentId)));
}

export async function readAgentDefaults(db: JianDatabase, tenantId: string, agentId: string) {
  // Read ownership and settings from one snapshot, even if the agent is deleted concurrently.
  return db.transaction(
    async (tx) => {
      const [agent] = await findAgent(tx, tenantId, agentId);
      return agent ? readAgentSelections(tx, tenantId, agentId) : null;
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

export function updateTenantDefaults(
  db: JianDatabase,
  tenantId: string,
  changes: Partial<Defaults>,
) {
  return db.transaction(async (tx) => {
    await tx.insert(tenants).values({ id: tenantId }).onConflictDoNothing();
    await lockTenantForProviderWrites(tx, tenantId);
    await saveSelections(tx, { tenantId, agentId: null }, changes, []);
    return readTenantDefaults(tx, tenantId);
  });
}

export function updateAgentDefaults(
  db: JianDatabase,
  tenantId: string,
  agentId: string,
  changes: Partial<Defaults>,
  inherit: Field[],
) {
  return db.transaction(async (tx) => {
    await lockTenantForProviderWrites(tx, tenantId);
    // Keep the referenced agent alive until the patch and its event commit.
    const [agent] = await findAgent(tx, tenantId, agentId).for('key share');
    if (!agent) return null;

    await saveSelections(tx, { tenantId, agentId }, changes, inherit);
    return readAgentSelections(tx, tenantId, agentId);
  });
}
