import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import {
  FLASH_HOURS,
  MEMORY_LINK_LIMIT,
  type Memory,
  MemoryError,
  type MemoryRepository,
  type MemoryScope,
  type MemorySearch,
  type MemoryWrite,
} from '#gateway/core/memories/memory.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import {
  agents,
  memories,
  memoryLinks,
  memoryProjects,
  memoryVersions,
  sessions,
} from '#gateway/platform/database/schema.js';

type Transaction = Parameters<Parameters<LegacyJianDatabase['transaction']>[0]>[0];
type Queryable = LegacyJianDatabase | Transaction;
type Row = typeof memories.$inferSelect;

const live = or(isNull(memories.expiresAt), gt(memories.expiresAt, sql`statement_timestamp()`));
const owner = (scope: MemoryScope) =>
  and(eq(memories.tenantId, scope.tenantId), eq(memories.profileId, scope.agentId));
const address = (scope: MemoryScope, key: string) => and(owner(scope), eq(memories.key, key), live);

const conflict = () =>
  new MemoryError('conflict', 'Memory version changed. Reload it and try again.');
const missing = () => new MemoryError('missing', 'Memory not found.');

function toMemory(row: Row, links: string[] = []): Memory {
  return {
    key: row.key,
    content: row.content,
    version: row.version,
    sourceConversationId: row.sourceSessionId,
    updatedAt: row.updatedAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    links,
  };
}

async function withLinks(db: Queryable, scope: MemoryScope, rows: Row[]) {
  if (!rows.length) return [];
  const keys = rows.map(({ key }) => key);
  const { rows: pairs } = await db.execute<{ a_key: string; b_key: string }>(sql`
    SELECT links.a_key, links.b_key
    FROM memory_links links
    JOIN memories a ON a.tenant_id = links.tenant_id AND a.profile_id = links.profile_id AND a.key = links.a_key
    JOIN memories b ON b.tenant_id = links.tenant_id AND b.profile_id = links.profile_id AND b.key = links.b_key
    WHERE links.tenant_id = ${scope.tenantId} AND links.profile_id = ${scope.agentId}
      AND (links.a_key = ANY(ARRAY[${sql.join(
        keys.map((key) => sql`${key}`),
        sql`, `,
      )}]::text[])
        OR links.b_key = ANY(ARRAY[${sql.join(
          keys.map((key) => sql`${key}`),
          sql`, `,
        )}]::text[]))
      AND (a.expires_at IS NULL OR a.expires_at > statement_timestamp())
      AND (b.expires_at IS NULL OR b.expires_at > statement_timestamp())
  `);
  const byKey = new Map(keys.map((key) => [key, [] as string[]]));
  for (const { a_key, b_key } of pairs) {
    byKey.get(a_key)?.push(b_key);
    byKey.get(b_key)?.push(a_key);
  }
  return rows.map((row) => toMemory(row, byKey.get(row.key)?.sort()));
}

async function notify(
  db: Transaction,
  scope: MemoryScope,
  action: 'created' | 'updated' | 'deleted',
) {
  await db.execute(sql`SELECT publish_gateway_change(
    ${scope.tenantId}, 'memories', ${action}, NULL::uuid, ${scope.agentId}
  )`);
}

async function current(db: Queryable, scope: MemoryScope, key: string) {
  const [row] = await db.select().from(memories).where(address(scope, key)).limit(1);
  return row;
}

const commonWords = new Set(
  'about after also can como das dos for from have into just mais mas nos now para por que sobre some tem the their them then there these they this uma você was what when where which will with would you your'.split(
    ' ',
  ),
);

function searchTerms(text: string, keywordsOnly: boolean) {
  const words = [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])];
  const meaningful = words.filter((word) => !commonWords.has(word));
  return (meaningful.length || keywordsOnly ? meaningful : words).slice(0, 24);
}

export class PostgresMemoryRepository implements MemoryRepository {
  private readonly db: LegacyJianDatabase;

  constructor({ database }: { database: { db: LegacyJianDatabase } }) {
    this.db = database.db;
  }

  async list(
    scope: MemoryScope,
    { query, keywordsOnly = false, kind, limit, offset = 0 }: MemorySearch,
  ) {
    const term = query?.trim().toLowerCase();
    const words = term ? searchTerms(term, keywordsOnly) : [];
    if (keywordsOnly && !words.length) return [];
    const tsquery = words.length
      ? sql`(${sql.join(
          words.map((word) => sql`plainto_tsquery('simple', ${word})`),
          sql` || `,
        )})`
      : undefined;
    // Keep the expression identical to memories_search so PostgreSQL can use its GIN index.
    const vector = sql`to_tsvector('simple', ${memories.key} || ' ' || ${memories.content})`;
    const exact = term ? sql`${memories.key} = ${term}` : undefined;
    const contains =
      term && !keywordsOnly
        ? or(
            sql`strpos(${memories.key}, ${term}) > 0`,
            sql`strpos(lower(${memories.content}), ${term}) > 0`,
          )
        : undefined;

    const order = [
      ...(exact ? [desc(exact)] : []),
      ...(tsquery ? [desc(sql`ts_rank_cd(${vector}, ${tsquery})`)] : []),
      desc(memories.updatedAt),
      asc(memories.key),
    ];
    const rows = await this.db
      .select()
      .from(memories)
      .where(
        and(
          owner(scope),
          live,
          kind === 'flash'
            ? isNotNull(memories.expiresAt)
            : kind === 'permanent'
              ? isNull(memories.expiresAt)
              : undefined,
          term ? or(contains, tsquery ? sql`${vector} @@ ${tsquery}` : undefined) : undefined,
        ),
      )
      .orderBy(...order)
      .limit(limit)
      .offset(offset);
    return withLinks(this.db, scope, rows);
  }

  async find(scope: MemoryScope, key: string) {
    const row = await current(this.db, scope, key);
    return row ? (await withLinks(this.db, scope, [row]))[0] : undefined;
  }

  async pinned(scope: MemoryScope, limit: number) {
    if (!scope.conversationId) return [];
    const project = this.db
      .select({ id: sessions.projectId })
      .from(sessions)
      .where(
        and(
          eq(sessions.tenantId, scope.tenantId),
          eq(sessions.profileId, scope.agentId),
          eq(sessions.id, scope.conversationId),
        ),
      );
    const rows = await this.db
      .select({ memory: memories })
      .from(memories)
      .innerJoin(
        memoryProjects,
        and(
          eq(memoryProjects.tenantId, memories.tenantId),
          eq(memoryProjects.profileId, memories.profileId),
          eq(memoryProjects.memoryKey, memories.key),
        ),
      )
      .where(and(owner(scope), live, inArray(memoryProjects.projectId, project)))
      .orderBy(desc(memories.updatedAt), asc(memories.key))
      .limit(limit);
    return withLinks(
      this.db,
      scope,
      rows.map(({ memory }) => memory),
    );
  }

  async linked(scope: MemoryScope, keys: string[]) {
    if (!keys.length) return [];
    const rows = await this.db
      .select()
      .from(memories)
      .where(and(owner(scope), live, inArray(memories.key, keys)));
    const byKey = new Map(rows.map((row) => [row.key, toMemory(row)]));
    return keys.flatMap((key) => byKey.get(key) ?? []);
  }

  async write(scope: MemoryScope, key: string, input: MemoryWrite) {
    return this.mutate(scope, async (db) => {
      const old = await current(db, scope, key);
      if ((old?.version ?? 0) !== input.expectedVersion) throw conflict();

      const flash = input.flash === true || input.expiresInHours !== undefined;
      if (flash && old && !old.expiresAt) {
        throw new MemoryError(
          'conflict',
          'This key holds a permanent memory. Save temporary details under another key.',
        );
      }
      const expiresAt = flash
        ? sql`statement_timestamp() + make_interval(hours => ${input.expiresInHours ?? FLASH_HOURS.default})`
        : input.flash === false
          ? null
          : (old?.expiresAt ?? null);

      const source = scope.conversationId
        ? db
            .select({ id: sessions.id })
            .from(sessions)
            .where(
              and(
                eq(sessions.tenantId, scope.tenantId),
                eq(sessions.profileId, scope.agentId),
                eq(sessions.id, scope.conversationId),
              ),
            )
        : null;
      const [revision] = await db
        .insert(memoryVersions)
        .values({ tenantId: scope.tenantId, agentId: scope.agentId, version: 1 })
        .onConflictDoUpdate({
          target: memoryVersions.agentId,
          set: { version: sql`${memoryVersions.version} + 1` },
          setWhere: eq(memoryVersions.tenantId, scope.tenantId),
        })
        .returning({ version: memoryVersions.version });
      if (!revision) throw new Error('Could not allocate a memory version.');
      const values = {
        content: input.content,
        version: revision.version,
        sourceSessionId: source ? sql`(${source})` : null,
        expiresAt,
        updatedAt: sql`statement_timestamp()`,
      };
      const [written] = old
        ? await db
            .update(memories)
            .set(values)
            .where(and(address(scope, key), eq(memories.version, input.expectedVersion)))
            .returning()
        : await db
            .insert(memories)
            .values({
              ...values,
              tenantId: scope.tenantId,
              profileId: scope.agentId,
              key,
            })
            .onConflictDoNothing()
            .returning();

      if (!written) throw conflict();
      await notify(db, scope, old ? 'updated' : 'created');
      return (await withLinks(db, scope, [written]))[0] ?? toMemory(written);
    });
  }

  async forget(scope: MemoryScope, key: string, expectedVersion: number) {
    return this.mutate(scope, async (db) => {
      const row = await current(db, scope, key);
      if (!row) throw missing();
      if (row.version !== expectedVersion) throw conflict();
      const [deleted] = await db
        .delete(memories)
        .where(and(address(scope, key), eq(memories.version, expectedVersion)))
        .returning({ key: memories.key });
      if (!deleted) throw conflict();
      await notify(db, scope, 'deleted');
    });
  }

  async link(scope: MemoryScope, key: string, other: string, linked: boolean) {
    return this.mutate(scope, async (db) => {
      const first = await current(db, scope, key);
      const second = await current(db, scope, other);
      if (!first || (linked && !second)) throw missing();
      const aKey = sql`LEAST(${key}::text, ${other}::text)`;
      const bKey = sql`GREATEST(${key}::text, ${other}::text)`;
      const pair = { tenantId: scope.tenantId, profileId: scope.agentId, aKey, bKey };
      if (linked && second) {
        const existing = await withLinks(db, scope, [first, second]);
        if (existing[0]?.links.includes(other)) return existing[0];
        if (existing.some(({ links }) => links.length >= MEMORY_LINK_LIMIT)) {
          throw new MemoryError(
            'conflict',
            `A memory can have at most ${MEMORY_LINK_LIMIT} links.`,
          );
        }
        await db.insert(memoryLinks).values(pair).onConflictDoNothing();
      } else {
        const removed = await db
          .delete(memoryLinks)
          .where(
            and(
              eq(memoryLinks.tenantId, pair.tenantId),
              eq(memoryLinks.profileId, pair.profileId),
              eq(memoryLinks.aKey, pair.aKey),
              eq(memoryLinks.bKey, pair.bKey),
            ),
          )
          .returning({ key: memoryLinks.aKey });
        if (!removed.length) return (await withLinks(db, scope, [first]))[0] ?? toMemory(first);
      }
      await notify(db, scope, 'updated');
      return (await withLinks(db, scope, [first]))[0] ?? toMemory(first);
    });
  }

  private mutate<T>(scope: MemoryScope, action: (db: Transaction) => Promise<T>): Promise<T> {
    return this.db.transaction(async (db) => {
      // A single agent lock protects link counts, expired-key reuse and version checks.
      const [agent] = await db
        .select({ id: agents.id })
        .from(agents)
        .where(and(eq(agents.tenantId, scope.tenantId), eq(agents.id, scope.agentId)))
        .for('no key update');
      if (!agent) throw new MemoryError('missing', 'Agent not found.');
      await db
        .delete(memories)
        .where(and(owner(scope), lte(memories.expiresAt, sql`statement_timestamp()`)));
      return action(db);
    });
  }
}
