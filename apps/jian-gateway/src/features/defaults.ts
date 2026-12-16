/**
 * Serves defaults for Desktop settings and the composer. PostgreSQL stores one
 * typed row per setting. A row with no agent ID belongs to the tenant. For an agent,
 * an absent row inherits the tenant setting and a row with a null value clears it.
 *
 * PATCH preserves fields omitted by the caller. The agent endpoint also accepts
 * `inherit` to remove overrides. Provider-dependent choices are validated while
 * holding the tenant lock, so an account cannot be switched or revoked between
 * validation and the commit. The event commits alongside the settings it announces.
 */
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { JianDatabase, JianTransaction } from '#gateway/database.js';
import { recordGatewayChange } from '#gateway/features/events.js';
import { imageProviders } from '#gateway/features/models/contracts.js';
import { supportsImageModel } from '#gateway/features/models/provider-catalog.js';
import {
  chatModelProviders,
  lockTenantForProviderWrites,
} from '#gateway/features/providers/accounts.js';
import {
  errorResponseSchema,
  httpError,
  type RouteHandler,
  tenantRouteErrorResponses,
} from '#gateway/routes.js';
import {
  agents,
  defaultField,
  defaultSearchProvider,
  defaultSelections,
  providers,
  tenants,
} from '#gateway/schema.js';

// Saved settings and validation rules

const speechProviders = z.enum(['google', 'groq', 'openai', 'openrouter', 'xai']);
const liveProviders = z.enum(['openai', 'xai', 'google']);
const liveLanguages = z.enum([
  'pt-BR',
  'pt-PT',
  'en-US',
  'en-GB',
  'es-MX',
  'es-ES',
  'fr-FR',
  'de-DE',
  'it-IT',
  'ja-JP',
  'ko-KR',
  'hi-IN',
  'cmn-CN',
]);
const liveVoices = {
  openai: ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse'],
  google: ['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Leda', 'Orus', 'Aoede'],
};
const groqVoices = {
  en: ['autumn', 'diana', 'hannah', 'austin', 'daniel', 'troy'],
  'ar-SA': ['abdullah', 'fahad', 'sultan', 'lulwa', 'noura', 'aisha'],
};
const voiceId = z.string().regex(/^[a-z0-9_.-]{1,128}$/i);
const modelId = z.string().trim().min(1).max(200);

const defaultsSchema = z.strictObject({
  conversationModel: z
    .strictObject({ provider: chatModelProviders, accountId: z.uuid(), modelId })
    .nullable(),
  webSearchProvider: z.enum(defaultSearchProvider.enumValues).nullable(),
  audioAccountId: z.uuid().nullable(),
  liveVoice: z
    .union([
      z.strictObject({
        provider: liveProviders,
        accountId: z.uuid(),
        voiceId: voiceId.optional(),
        language: liveLanguages.optional(),
      }),
      z.strictObject({ disabled: z.literal(true) }),
    ])
    .nullable(),
  speech: z
    .strictObject({
      provider: speechProviders,
      accountId: z.uuid(),
      language: z
        .string()
        .regex(/^(?:auto|[a-z]{2,3}(?:-[A-Z]{2})?)$/)
        .optional(),
      voiceId,
    })
    .nullable(),
  imageGenerationModel: z
    .strictObject({ provider: imageProviders, accountId: z.uuid(), modelId })
    .nullable(),
});

const patchSchema = defaultsSchema.partial();
const fieldSchema = z.enum(defaultField.enumValues);
type Defaults = z.infer<typeof defaultsSchema>;
type Field = z.infer<typeof fieldSchema>;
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

class InvalidDefaultError extends Error {}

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

// Reading and validating selections

async function readTenantSelections(db: Database, tenantId: string): Promise<Defaults> {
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

function validateGroqVoice(speech: NonNullable<Defaults['speech']>) {
  // Groq uses the voice ID to select the speech locale. `auto` defers to that voice.
  const voice = Object.entries(groqVoices).find(([, voices]) => voices.includes(speech.voiceId));
  if (!voice || (speech.language && speech.language !== 'auto' && speech.language !== voice[0])) {
    throw new InvalidDefaultError('Choose a Groq voice that matches the spoken language.');
  }
}

/** Validate explicit choices against the tenant's active accounts before saving them. */
async function validateSelections(
  tx: JianTransaction,
  tenantId: string,
  changes: Partial<Defaults>,
) {
  const {
    conversationModel,
    imageGenerationModel,
    liveVoice,
    speech,
    audioAccountId,
    webSearchProvider,
  } = changes;
  const live = liveVoice && 'accountId' in liveVoice ? liveVoice : null;
  const ids = [
    conversationModel?.accountId,
    imageGenerationModel?.accountId,
    live?.accountId,
    speech?.accountId,
    audioAccountId,
  ].filter((id): id is string => Boolean(id));

  if (webSearchProvider) {
    // This Gateway has no web search connections yet. The API also accepts clearing the setting.
    throw new InvalidDefaultError('Connect this web search provider before selecting it.');
  }
  if (!ids.length) return;

  const accounts = await tx
    .select({ id: providers.id, kind: providers.kind, mode: providers.mode })
    .from(providers)
    .where(
      and(eq(providers.tenantId, tenantId), eq(providers.active, true), inArray(providers.id, ids)),
    );
  const activeAccountsById = new Map(accounts.map((account) => [account.id, account]));
  const matchesActiveAccount = (
    choice: { accountId: string; provider: string },
    apiOnly = true,
  ) => {
    const account = activeAccountsById.get(choice.accountId);
    return account?.kind === choice.provider && (!apiOnly || account.mode === 'api');
  };

  if (conversationModel && !matchesActiveAccount(conversationModel, false)) {
    throw new InvalidDefaultError('Choose a model from an active provider account.');
  }
  if (
    imageGenerationModel &&
    (!matchesActiveAccount(imageGenerationModel) ||
      !supportsImageModel(imageGenerationModel.provider, imageGenerationModel.modelId))
  ) {
    throw new InvalidDefaultError('Choose a supported image model from an active API account.');
  }
  if (audioAccountId) {
    const account = activeAccountsById.get(audioAccountId);
    if (account?.mode !== 'api' || !speechProviders.safeParse(account.kind).success) {
      throw new InvalidDefaultError('Choose an active API account that supports transcription.');
    }
  }
  if (live && !matchesActiveAccount(live)) {
    throw new InvalidDefaultError(
      'Choose an active OpenAI, xAI, or Google API account for live calls.',
    );
  }
  if (
    live?.voiceId &&
    live.provider !== 'xai' &&
    !liveVoices[live.provider].includes(live.voiceId)
  ) {
    throw new InvalidDefaultError('Choose an available voice for this live provider.');
  }
  if (speech && !matchesActiveAccount(speech)) {
    throw new InvalidDefaultError('Choose an active API account that supports voice replies.');
  }
  if (speech?.provider === 'groq') validateGroqVoice(speech);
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

function createDefaults(db: JianDatabase) {
  return {
    readTenant: (tenantId: string) => readTenantSelections(db, tenantId),
    async readAgent(tenantId: string, agentId: string) {
      // Read ownership and settings from one snapshot, even if the agent is deleted concurrently.
      return db.transaction(
        async (tx) => {
          const [agent] = await findAgent(tx, tenantId, agentId);
          return agent ? readAgentSelections(tx, tenantId, agentId) : null;
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    },
    updateTenant(tenantId: string, changes: Partial<Defaults>) {
      return db.transaction(async (tx) => {
        await tx.insert(tenants).values({ id: tenantId }).onConflictDoNothing();
        await lockTenantForProviderWrites(tx, tenantId);
        await saveSelections(tx, { tenantId, agentId: null }, changes, []);
        return readTenantSelections(tx, tenantId);
      });
    },
    updateAgent(tenantId: string, agentId: string, changes: Partial<Defaults>, inherit: Field[]) {
      return db.transaction(async (tx) => {
        await lockTenantForProviderWrites(tx, tenantId);
        // Keep the referenced agent alive until the patch and its event commit.
        const [agent] = await findAgent(tx, tenantId, agentId).for('key share');
        if (!agent) return null;

        await saveSelections(tx, { tenantId, agentId }, changes, inherit);
        return readAgentSelections(tx, tenantId, agentId);
      });
    },
  };
}

// HTTP endpoints

const tenantDefaultsResponse = { 200: defaultsSchema, ...tenantRouteErrorResponses };
const agentDefaultsResponse = {
  200: z.object({ inherited: defaultsSchema, overrides: patchSchema, effective: defaultsSchema }),
  404: errorResponseSchema,
  ...tenantRouteErrorResponses,
};
const readTenantSchema = {
  operationId: 'getGatewayDefaults',
  summary: 'Read tenant defaults',
  response: tenantDefaultsResponse,
};
const updateTenantSchema = {
  ...readTenantSchema,
  operationId: 'updateGatewayDefaults',
  summary: 'Update tenant defaults',
  body: patchSchema,
};
const readAgentSchema = {
  operationId: 'getAgentDefaults',
  summary: 'Read defaults for an agent',
  response: agentDefaultsResponse,
  params: z.object({ agentId: z.uuid() }),
};
const updateAgentSchema = {
  ...readAgentSchema,
  operationId: 'saveAgentDefaults',
  summary: 'Update an agent’s default overrides',
  body: z.strictObject({
    values: patchSchema,
    inherit: z.array(fieldSchema).max(defaultField.enumValues.length),
  }),
};

export function createDefaultsEndpoints(db: JianDatabase) {
  const defaults = createDefaults(db);
  const getTenant: RouteHandler<typeof readTenantSchema> = async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    return defaults.readTenant(request.tenantId);
  };
  const patchTenant: RouteHandler<typeof updateTenantSchema> = async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);

    try {
      return await defaults.updateTenant(request.tenantId, request.body);
    } catch (error) {
      if (error instanceof InvalidDefaultError)
        return reply.code(400).send({ error: error.message });
      throw error;
    }
  };
  const getAgent: RouteHandler<typeof readAgentSchema> = async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    const result = await defaults.readAgent(request.tenantId, request.params.agentId);
    return result ?? reply.code(404).send(httpError.notFound);
  };
  const patchAgent: RouteHandler<typeof updateAgentSchema> = async (request, reply) => {
    if (!request.tenantId) return reply.code(401).send(httpError.unauthorized);
    const { values, inherit } = request.body;

    try {
      const result = await defaults.updateAgent(
        request.tenantId,
        request.params.agentId,
        values,
        inherit,
      );
      return result ?? reply.code(404).send(httpError.notFound);
    } catch (error) {
      if (error instanceof InvalidDefaultError)
        return reply.code(400).send({ error: error.message });
      throw error;
    }
  };

  return {
    getTenant: { schema: readTenantSchema, handler: getTenant },
    patchTenant: { schema: updateTenantSchema, handler: patchTenant },
    getAgent: { schema: readAgentSchema, handler: getAgent },
    patchAgent: { schema: updateAgentSchema, handler: patchAgent },
  };
}
