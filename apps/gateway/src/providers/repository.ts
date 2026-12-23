import {
  effectiveModels,
  type ModelDefaultsRecord,
  type ModelRole,
  type ModelSelection,
  modelDefaultsRecordSchema,
  modelRoleSchema,
  optionalModelRoles,
  type ProviderRecord,
  providerRecordSchema,
} from '@jian/contracts';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Queryable } from '../storage/database.js';
import { modelDefaults, providers } from '../storage/schema.js';
import { readAgentOverrides } from './agent-defaults.js';

type Row = typeof providers.$inferSelect;
// An older gateway reads this as a selected but unavailable provider, failing closed on rollback.
const DISABLED_PROVIDER_ID = '00000000-0000-0000-0000-000000000000';

/** One selection per role; optional roles without a row start disabled. */
export type RoleSelections = Record<ModelRole, ModelSelection | 'disabled' | null>;

/**
 * Columns come back as dates and as nulls, while the contract speaks ISO strings and leaves an
 * unset field out entirely; the parse is the boundary.
 */
export function toProviderRecord(row: Row): ProviderRecord {
  return providerRecordSchema.parse({
    id: row.id,
    name: row.name,
    kind: row.kind,
    ...(row.authMode ? { authMode: row.authMode } : {}),
    ...(row.credential ? { credential: row.credential } : {}),
    ...(row.apiKeyEnv ? { apiKeyEnv: row.apiKeyEnv } : {}),
    ...(row.baseUrl ? { baseURL: row.baseUrl } : {}),
    ...(row.label ? { label: row.label } : {}),
    createdAt: row.createdAt.toISOString(),
    ...(row.revokedAt ? { revokedAt: row.revokedAt.toISOString() } : {}),
    active: !row.revokedAt && row.active,
  });
}

/**
 * Postgres reports a broken unique index as 23505, and the driver error reaches here wrapped by
 * drizzle, so the whole cause chain is walked instead of the outermost code.
 */
export function isUniqueViolation(error: unknown): boolean {
  let cursor: unknown = error;

  while (cursor instanceof Error) {
    if ((cursor as { code?: unknown }).code === '23505') {
      return true;
    }

    cursor = cursor.cause;
  }

  return false;
}

export async function findProvider(db: Queryable, id: string): Promise<ProviderRecord | null> {
  const [row] = await db.select().from(providers).where(eq(providers.id, id)).limit(1);

  return row ? toProviderRecord(row) : null;
}

/**
 * What runs can use: each vendor's active account. The others stay out, so a client that predates
 * accounts still sees one credential per vendor and mode, and so does every automatic choice.
 */
export async function listProviders(db: Queryable): Promise<ProviderRecord[]> {
  const rows = await db
    .select()
    .from(providers)
    .where(and(isNull(providers.revokedAt), eq(providers.active, true)))
    .orderBy(providers.createdAt)
    .limit(100);

  return rows.map(toProviderRecord);
}

/**
 * Upgrades the old OpenAI-compatible setup that pointed at Ollama, after its enum migration has
 * committed. Drizzle applies a whole migration batch in one transaction, so this cannot run in
 * the same SQL migration that adds the enum value.
 */
export async function migrateLocalOllamaProvider(db: Queryable): Promise<void> {
  const [ollama] = await db
    .select({ id: providers.id })
    .from(providers)
    .where(and(eq(providers.kind, 'ollama'), isNull(providers.revokedAt)))
    .limit(1);
  if (ollama) return;

  await db
    .update(providers)
    .set({ kind: 'ollama', name: 'Ollama', baseUrl: 'http://localhost:11434' })
    .where(
      and(
        eq(providers.kind, 'openai-compatible'),
        isNull(providers.revokedAt),
        sql`lower(${providers.baseUrl}) = 'http://localhost:11434/v1'`,
      ),
    );
}

export async function insertProvider(db: Queryable, provider: ProviderRecord): Promise<void> {
  await db.insert(providers).values({
    id: provider.id,
    name: provider.name,
    kind: provider.kind,
    authMode: provider.authMode ?? null,
    credential: provider.credential ?? null,
    apiKeyEnv: provider.apiKeyEnv ?? null,
    baseUrl: provider.baseURL ?? null,
    label: provider.label ?? null,
    active: provider.active ?? true,
    createdAt: new Date(provider.createdAt),
    revokedAt: provider.revokedAt ? new Date(provider.revokedAt) : null,
  });
}

/**
 * Written unconditionally: a second revocation carries the first one's instant, not a new one.
 * A revoked account is never the active one, whatever it was.
 */
export async function markProviderRevoked(db: Queryable, id: string, at: Date): Promise<void> {
  await db.update(providers).set({ revokedAt: at, active: false }).where(eq(providers.id, id));
}

/**
 * A role per row, so the record is assembled rather than read. A row with no provider is a
 * role the owner cleared, which is why clearing everything still dates the record.
 */
export async function readModelDefaults(
  db: Queryable,
  fallbackUpdatedAt: string,
  profileId?: string,
): Promise<ModelDefaultsRecord> {
  const rows = await db.select().from(modelDefaults);
  const supportedRows = rows.filter((row) =>
    modelRoleSchema.options.includes(row.role as ModelRole),
  );

  const byRole = new Map(supportedRows.map((row) => [row.role, row]));
  const selections: Record<string, ModelSelection | 'disabled' | null> = {};

  for (const role of modelRoleSchema.options) {
    const row = byRole.get(role);

    selections[role] =
      !row && optionalModelRoles.has(role)
        ? 'disabled'
        : (row?.modelId === 'disabled' || row?.modelId === 'disabled_legacy_default') &&
            (!row.providerId || row.providerId === DISABLED_PROVIDER_ID)
          ? 'disabled'
          : row?.providerId && row.modelId
            ? {
                providerId: row.providerId,
                modelId: row.modelId,
                ...(row.reasoningEffort ? { reasoningEffort: row.reasoningEffort } : {}),
                ...(row.language ? { language: row.language } : {}),
                ...(row.voiceName ? { voiceName: row.voiceName } : {}),
              }
            : null;
  }

  selections.audio = !byRole.has('audio')
    ? (selections.transcription ?? 'disabled')
    : (selections.audio ?? selections.transcription ?? null);
  selections.transcription =
    selections.audio && selections.audio !== 'disabled' ? selections.audio : null;

  // The record carries one timestamp for what is now several rows: the newest write stands for
  // the set, so a client that polls it still sees a change to any single role.
  const latest = supportedRows.reduce<Date | null>(
    (newest, row) => (!newest || row.updatedAt > newest ? row.updatedAt : newest),
    null,
  );

  const base = modelDefaultsRecordSchema.parse({
    ...selections,
    updatedAt: latest ? latest.toISOString() : fallbackUpdatedAt,
  });
  return profileId ? effectiveModels(base, await readAgentOverrides(db, profileId)) : base;
}

/** Every current role keeps a row; unknown legacy roles remain untouched for safe rollback. */
export async function writeModelDefaults(
  db: Queryable,
  selections: RoleSelections,
  at: Date,
): Promise<void> {
  await db.delete(modelDefaults).where(inArray(modelDefaults.role, modelRoleSchema.options));

  const rows = modelRoleSchema.options.map((role) => {
    const selection = selections[role];

    return {
      role,
      providerId:
        selection === 'disabled' ? DISABLED_PROVIDER_ID : selection ? selection.providerId : null,
      modelId: selection === 'disabled' ? 'disabled' : (selection?.modelId ?? null),
      reasoningEffort:
        selection && selection !== 'disabled' ? (selection.reasoningEffort ?? null) : null,
      language:
        role === 'speech' && selection && selection !== 'disabled'
          ? (selection.language ?? null)
          : null,
      voiceName: selection && selection !== 'disabled' ? (selection.voiceName ?? null) : null,
      updatedAt: at,
    };
  });

  await db.insert(modelDefaults).values(rows);
}
