/**
 * Read and write the memories used by the Desktop and the agent's runtime
 * tools. Reads omit expired entries. Mutations lock the owning agent row to
 * serialize version checks, link limits, and changes across Gateway replicas.
 */
import { and, desc, eq, gt, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, type JianDatabase, type JianTransaction } from '#gateway/database/default.js';
import { AgentNotFoundError } from '#gateway/features/agents/profile.js';
import { agents, agentMemoryLinks as links, agentMemories as memories } from '#gateway/schema.js';

export const memoryKey = z.string().regex(/^[a-z0-9_-]{1,100}$/);
export const memoryKind = z.enum(['permanent', 'flash']);
export const memoryQuery = z
  .string()
  .trim()
  .max(200)
  .refine((value) => !value.includes('\0'));
export const memoryWrite = z.strictObject({
  content: z
    .string()
    .min(1)
    .max(4000)
    .regex(/\S/u)
    .refine((value) => !value.includes('\0')),
  expectedVersion: z.number().int().min(0).max(2147483647),
  flash: z.boolean().optional(),
  expiresInHours: z.number().int().min(1).max(24).optional(),
});
export type MemoryScope = { tenantId: string; agentId: string; conversationId?: string };
type Query = JianDatabase | JianTransaction;
type Memory = typeof memories.$inferSelect;
export class MemoryError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

function memoryScope({ tenantId, agentId }: MemoryScope) {
  return and(eq(memories.tenantId, tenantId), eq(memories.agentId, agentId));
}
function linkScope({ tenantId, agentId }: MemoryScope) {
  return and(eq(links.tenantId, tenantId), eq(links.agentId, agentId));
}
function active() {
  return or(isNull(memories.expiresAt), gt(memories.expiresAt, sql`clock_timestamp()`));
}

async function requireAgent(query: Query, scope: MemoryScope, lock = false) {
  const select = query
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.tenantId, scope.tenantId), eq(agents.id, scope.agentId)));
  const [row] = await (lock ? select.for('update') : select);
  if (!row) throw new AgentNotFoundError();
}

async function present(query: Query, scope: MemoryScope, rows: Memory[]) {
  if (!rows.length) return [];
  const keys = rows.map(({ key }) => key);
  const edges = await query
    .select()
    .from(links)
    .where(
      and(linkScope(scope), or(inArray(links.firstKey, keys), inArray(links.secondKey, keys))),
    );
  const nearby = [...new Set(edges.flatMap(({ firstKey, secondKey }) => [firstKey, secondKey]))];
  const visible = new Set(
    nearby.length
      ? (
          await query
            .select({ key: memories.key })
            .from(memories)
            .where(and(memoryScope(scope), active(), inArray(memories.key, nearby)))
        ).map(({ key }) => key)
      : [],
  );

  return rows.map(({ key, content, version, sourceConversationId, updatedAt, expiresAt }) => ({
    key,
    content,
    version,
    sourceConversationId,
    updatedAt: updatedAt.toISOString(),
    expiresAt: expiresAt?.toISOString() ?? null,
    links: edges
      .flatMap(({ firstKey, secondKey }) => {
        if (firstKey === key && visible.has(secondKey)) return [secondKey];
        if (secondKey === key && visible.has(firstKey)) return [firstKey];
        return [];
      })
      .sort(),
  }));
}

export async function listMemories(
  scope: MemoryScope,
  {
    query,
    kind,
    limit = 24,
    offset = 0,
  }: {
    query?: string;
    kind?: z.infer<typeof memoryKind>;
    limit?: number;
    offset?: number;
  } = {},
) {
  await requireAgent(db, scope);
  const rows = await db
    .select()
    .from(memories)
    .where(
      and(
        memoryScope(scope),
        active(),
        kind === 'flash'
          ? isNotNull(memories.expiresAt)
          : kind === 'permanent'
            ? isNull(memories.expiresAt)
            : undefined,
        query
          ? or(
              sql`strpos(lower(${memories.key}), lower(${query})) > 0`,
              sql`strpos(lower(${memories.content}), lower(${query})) > 0`,
            )
          : undefined,
      ),
    )
    .orderBy(desc(memories.updatedAt), memories.key)
    .offset(offset)
    .limit(limit + 1);
  return {
    items: await present(db, scope, rows.slice(0, limit)),
    nextOffset: rows.length > limit ? offset + limit : null,
  };
}

/**
 * Recall a small set for the current turn. Prefer memories from this conversation,
 * then lexical matches from the same agent and links from those seeds. Keep
 * expired entries out of both queries and bound the context added to inference.
 */
export async function recallMemories(scope: MemoryScope, prompt: string) {
  const terms = [
    ...new Set(
      prompt
        .slice(0, 4000)
        .toLowerCase()
        .match(/[\p{L}\p{N}]{4,}/gu) ?? [],
    ),
  ].slice(0, 12);
  const matches = or(
    ...(scope.conversationId ? [eq(memories.sourceConversationId, scope.conversationId)] : []),
    ...terms.map((word) =>
      or(
        sql`strpos(lower(${memories.key}), ${word}) > 0`,
        sql`strpos(lower(${memories.content}), ${word}) > 0`,
      ),
    ),
  );
  if (!matches) return [];

  const rows = await db
    .select()
    .from(memories)
    .where(and(memoryScope(scope), active(), matches))
    .orderBy(
      ...(scope.conversationId
        ? [sql`(${memories.sourceConversationId} = ${scope.conversationId}) DESC NULLS LAST`]
        : []),
      desc(memories.updatedAt),
    )
    .limit(12);
  const entries = await present(db, scope, rows);
  const seen = new Set(entries.map(({ key }) => key));
  const linkedKeys = [...new Set(entries.flatMap(({ links }) => links))]
    .filter((key) => !seen.has(key))
    .slice(0, 12);
  const linked = linkedKeys.length
    ? await db
        .select({ key: memories.key, content: memories.content })
        .from(memories)
        .where(and(memoryScope(scope), active(), inArray(memories.key, linkedKeys)))
        .orderBy(desc(memories.updatedAt))
    : [];

  const recalled: { key: string; content: string }[] = [];
  let bytes = 0;
  for (const { key, content } of [...entries, ...linked]) {
    const size = Buffer.byteLength(JSON.stringify({ key, content })) + 1;
    if (bytes + size > 5600) continue;
    recalled.push({ key, content });
    bytes += size;
  }
  return recalled;
}

async function find(query: Query, scope: MemoryScope, key: string) {
  const [row] = await query
    .select()
    .from(memories)
    .where(and(memoryScope(scope), active(), eq(memories.key, key)));
  return row;
}

async function view(query: Query, scope: MemoryScope, row: Memory | undefined) {
  if (!row) throw new MemoryError(404, 'Memory not found.');
  const [memory] = await present(query, scope, [row]);
  if (!memory) throw new MemoryError(404, 'Memory not found.');
  return memory;
}

export async function readMemory(scope: MemoryScope, key: string) {
  await requireAgent(db, scope);
  return view(db, scope, await find(db, scope, key));
}

export function writeMemory(scope: MemoryScope, key: string, input: z.infer<typeof memoryWrite>) {
  return db.transaction(async (tx) => {
    await requireAgent(tx, scope, true);
    const current = await find(tx, scope, key);
    if ((current?.version ?? 0) !== input.expectedVersion)
      throw new MemoryError(409, 'The memory changed. Read its current version.');
    if (input.flash === false && input.expiresInHours !== undefined)
      throw new MemoryError(400, 'A permanent memory cannot expire.');
    const expiresAt =
      input.flash === false
        ? null
        : input.flash || input.expiresInHours !== undefined
          ? new Date(Date.now() + (input.expiresInHours ?? 24) * 3_600_000)
          : (current?.expiresAt ?? null);
    // Allocate from the agent, so a refreshed key cannot reuse a version from
    // before expiration or deletion. An old writer then always gets a conflict.
    const [agent] = await tx
      .update(agents)
      .set({ memoryVersion: sql`${agents.memoryVersion} + 1` })
      .where(and(eq(agents.id, scope.agentId), eq(agents.tenantId, scope.tenantId)))
      .returning({ version: agents.memoryVersion });
    if (!agent) throw new AgentNotFoundError();
    const values = {
      content: input.content.trim(),
      expiresAt,
      version: agent.version,
      sourceConversationId: scope.conversationId ?? current?.sourceConversationId ?? null,
      updatedAt: new Date(),
    };
    if (!current) await tx.delete(memories).where(and(memoryScope(scope), eq(memories.key, key)));
    const [row] = await tx
      .insert(memories)
      .values({ tenantId: scope.tenantId, agentId: scope.agentId, key, ...values })
      .onConflictDoUpdate({
        target: [memories.tenantId, memories.agentId, memories.key],
        set: values,
      })
      .returning();
    return view(tx, scope, row);
  });
}

export function deleteMemory(scope: MemoryScope, key: string, version: number) {
  return db.transaction(async (tx) => {
    await requireAgent(tx, scope, true);
    const row = await find(tx, scope, key);
    if (!row) throw new MemoryError(404, 'Memory not found.');
    if (row.version !== version)
      throw new MemoryError(409, 'The memory changed. Read its current version.');
    await tx.delete(memories).where(and(memoryScope(scope), eq(memories.key, key)));
  });
}

export function linkMemory(scope: MemoryScope, key: string, other: string, linked: boolean) {
  return db.transaction(async (tx) => {
    await requireAgent(tx, scope, true);
    if (key === other) throw new MemoryError(400, 'A memory cannot link to itself.');
    const source = await find(tx, scope, key);
    if (!source || !(await find(tx, scope, other))) throw new MemoryError(404, 'Memory not found.');
    const [firstKey, secondKey] = key < other ? [key, other] : [other, key];
    const where = and(
      linkScope(scope),
      eq(links.firstKey, firstKey),
      eq(links.secondKey, secondKey),
    );
    if (linked) {
      const [existing] = await tx.select().from(links).where(where);
      if (!existing) {
        for (const member of [key, other]) {
          const row = await view(tx, scope, await find(tx, scope, member));
          if (row.links.length >= 12)
            throw new MemoryError(400, 'A memory can have at most 12 active links.');
        }
        await tx
          .insert(links)
          .values({ tenantId: scope.tenantId, agentId: scope.agentId, firstKey, secondKey });
      }
    } else await tx.delete(links).where(where);
    return view(tx, scope, source);
  });
}
