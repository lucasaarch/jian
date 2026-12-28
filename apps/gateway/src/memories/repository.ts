import type { Memory } from '@jian/contracts';
import { and, desc, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm';
import type { Queryable } from '../storage/database.js';
import { memories, memoryEdges, memoryProjects, projects } from '../storage/schema.js';

type Row = typeof memories.$inferSelect;

/** The contract addresses a memory by one string; the table keys it by profile and key. */
export const memoryId = (profileId: string, key: string) => `${profileId}:${key}`;

function toMemory(row: Row): Memory {
  return {
    id: memoryId(row.profileId, row.key),
    profileId: row.profileId,
    key: row.key,
    content: row.content,
    ...(row.sharedFrom ? { sharedFrom: row.sharedFrom } : {}),
    title: row.title || row.key,
    kind: row.kind,
    aliases: row.aliases,
    importance: row.importance,
    ...(row.createdAt ? { createdAt: row.createdAt.toISOString() } : {}),
    ...(row.validFrom ? { validFrom: row.validFrom.toISOString() } : {}),
    ...(row.validUntil ? { validUntil: row.validUntil.toISOString() } : {}),
    ...(row.disputed ? { disputed: true } : {}),
    version: row.version,
    ...(row.sourceSessionId ? { sourceSessionId: row.sourceSessionId } : {}),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export const available = and(
  eq(memories.disputed, false),
  isNull(memories.validUntil),
  sql`(${memories.validFrom} is null or ${memories.validFrom} <= now())`,
);
/** Preferences apply without a search match. A shared copy remains evidence, not authority. */
export async function preferenceInstructions(
  db: Queryable,
  profileId: string,
  projectIds: string[],
) {
  const scope = projectScope(profileId, projectIds);
  return db
    .select({ key: memories.key, content: memories.content })
    .from(memories)
    .where(
      and(
        eq(memories.profileId, profileId),
        eq(memories.kind, 'preference'),
        isNull(memories.sharedFrom),
        available,
        scope,
      ),
    )
    .orderBy(memories.updatedAt, memories.key);
}

export async function listMemories(
  db: Queryable,
  profileId: string,
  limit = 100,
): Promise<Memory[]> {
  const rows = await db
    .select()
    .from(memories)
    .where(eq(memories.profileId, profileId))
    .orderBy(desc(memories.updatedAt))
    .limit(limit);

  return rows.map(toMemory);
}

export async function findMemory(
  db: Queryable,
  profileId: string,
  key: string,
): Promise<Memory | null> {
  const [row] = await db
    .select()
    .from(memories)
    .where(and(eq(memories.profileId, profileId), eq(memories.key, key)))
    .limit(1);

  return row ? toMemory(row) : null;
}

/**
 * Whatever mentions any of the words. The vector repeats the `memories_search` expression
 * verbatim — a different one is a different expression, and Postgres then scans the table.
 * Each word becomes its own `plainto_tsquery`, OR-ed into one query, so a word carrying
 * tsquery punctuation is text to match rather than syntax to parse.
 */
export function matches(profileId: string, query: SQL) {
  return sql`select key from memories where profile_id=${profileId} and (to_tsvector('simple',key||' '||content) @@ (${query}) or to_tsvector('simple',title) @@ (${query}))
 union select key from memory_aliases where profile_id=${profileId} and to_tsvector('simple',alias) @@ (${query})`;
}
export async function searchMemories(
  db: Queryable,
  profileId: string,
  words: string[],
  limit = 100,
  recall?: { projectIds?: string[] },
): Promise<Memory[]> {
  if (words.length === 0) {
    return [];
  }

  const query = sql.join(
    words.map((word) => sql`plainto_tsquery('simple', ${word})`),
    sql` || `,
  );

  const rows = await db
    .select()
    .from(memories)
    .where(
      and(
        eq(memories.profileId, profileId),
        available,
        sql`${memories.key} in (${matches(profileId, query)})`,
        recall ? projectScope(profileId, recall.projectIds) : undefined,
      ),
    )
    .orderBy(
      ...(recall
        ? [
            sql`(
        3 * ts_rank(to_tsvector('simple',key||' '||title||' '||array_to_string(aliases,' ')), (${query}), 8)
        + ts_rank(to_tsvector('simple',content), (${query}), 8)
      ) desc`,
          ]
        : []),
      desc(memories.updatedAt),
      memories.key,
    )
    .limit(limit);

  return rows.map(toMemory);
}

/**
 * The write behind the version check. An absent key is an insert, which the primary key lets
 * happen once; a present one is updated only while it still carries the version that was read.
 * A race lost between the read and the write touches nothing and returns false, so the
 * caller reports the same conflict it would have reported from the read.
 */
export async function writeMemory(
  db: Queryable,
  memory: Memory,
  expectedVersion: number,
): Promise<boolean> {
  const values = {
    profileId: memory.profileId,
    key: memory.key,
    content: memory.content,
    sharedFrom: memory.sharedFrom ?? null,
    title: memory.title ?? memory.key,
    kind: memory.kind ?? ('fact' as const),
    aliases: memory.aliases ?? [],
    importance: memory.importance ?? 0.5,
    createdAt: new Date(memory.createdAt ?? memory.updatedAt),
    validFrom: new Date(memory.validFrom ?? memory.updatedAt),
    version: memory.version,
    sourceSessionId: memory.sourceSessionId ?? null,
    updatedAt: new Date(memory.updatedAt),
  };

  const written = await db
    .insert(memories)
    .values(values)
    .onConflictDoUpdate({
      target: [memories.profileId, memories.key],
      set: {
        content: values.content,
        title: values.title,
        kind: values.kind,
        aliases: values.aliases,
        importance: values.importance,
        validFrom: values.validFrom,
        version: values.version,
        sourceSessionId: values.sourceSessionId,
        updatedAt: values.updatedAt,
      },
      setWhere: eq(memories.version, expectedVersion),
    })
    .returning({ key: memories.key });

  return written.length > 0;
}

export async function deleteMemory(db: Queryable, profileId: string, key: string): Promise<void> {
  await db.delete(memories).where(and(eq(memories.profileId, profileId), eq(memories.key, key)));
}

/** A link is stored once, the smaller key first: a to b and b to a are the same row. */
const pair = (a: string, b: string) => (a < b ? { aKey: a, bKey: b } : { aKey: b, bKey: a });

/** Each memory's linked keys, for the given keys. */
export async function linksOf(
  db: Queryable,
  profileId: string,
  keys: string[],
): Promise<Map<string, string[]>> {
  const links = new Map<string, string[]>();

  if (keys.length === 0) return links;

  // Bound both directions separately so a popular entity cannot flood a page or a prompt.
  const origins = sql`array[${sql.join(
    keys.map((key) => sql`${key}`),
    sql`,`,
  )}]::text[]`;
  const result =
    await db.execute(sql`select seed.key,neighbor.target from unnest(${origins}) seed(key)
  cross join lateral (
    (select b_key as target from memory_edges where profile_id=${profileId} and a_key=seed.key and valid_until is null order by strength desc,id limit 40)
    union all
    (select a_key as target from memory_edges where profile_id=${profileId} and b_key=seed.key and valid_until is null order by strength desc,id limit 40)
  ) neighbor`);
  for (const { key, target } of (result as unknown as { rows: { key: string; target: string }[] })
    .rows) {
    const linked = links.get(key) ?? [];
    if (!linked.includes(target)) linked.push(target);
    links.set(key, linked);
  }
  return links;
}

// Scope is only implicit in a project conversation. A deliberate search can cross projects.
function projectScope(profileId: string, projectIds?: string[]) {
  if (!projectIds) return undefined;
  const assigned = sql`select 1 from memory_projects p where p.profile_id=${profileId} and p.memory_key=${memories.key}`;
  if (!projectIds.length) return sql`not exists (${assigned})`;
  return sql`(not exists (${assigned}) or exists (${assigned} and p.project_id in (${sql.join(
    projectIds.map((id) => sql`${id}`),
    sql`, `,
  )})))`;
}

/** Each given memory's pinned project ids. */
export async function projectsOf(
  db: Queryable,
  profileId: string,
  keys: string[],
): Promise<Map<string, string[]>> {
  const pinned = new Map<string, string[]>();

  if (keys.length === 0) return pinned;

  const rows = await db
    .select({ key: memoryProjects.memoryKey, projectId: memoryProjects.projectId })
    .from(memoryProjects)
    .where(and(eq(memoryProjects.profileId, profileId), inArray(memoryProjects.memoryKey, keys)));

  for (const { key, projectId } of rows) pinned.set(key, [...(pinned.get(key) ?? []), projectId]);

  return pinned;
}

/** The memories with the keys they are linked to and the projects they are pinned to. */
export async function withLinks(
  db: Queryable,
  profileId: string,
  list: Memory[],
): Promise<Memory[]> {
  const keys = list.map((memory) => memory.key);
  const [links, pinned] = await Promise.all([
    linksOf(db, profileId, keys),
    projectsOf(db, profileId, keys),
  ]);

  return list.map((memory) => ({
    ...memory,
    links: (links.get(memory.key) ?? []).sort(),
    projectIds: (pinned.get(memory.key) ?? []).sort(),
  }));
}

/** How many of these ids are projects of this profile. */
export async function countProjects(
  db: Queryable,
  profileId: string,
  ids: string[],
): Promise<number> {
  if (ids.length === 0) return 0;

  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.profileId, profileId), inArray(projects.id, ids)));

  return rows.length;
}

/** Makes the pinned projects of one memory exactly `ids`. */
export async function setProjects(
  db: Queryable,
  profileId: string,
  key: string,
  ids: string[],
): Promise<void> {
  await db
    .delete(memoryProjects)
    .where(and(eq(memoryProjects.profileId, profileId), eq(memoryProjects.memoryKey, key)));

  if (ids.length > 0) {
    await db
      .insert(memoryProjects)
      .values(ids.map((projectId) => ({ profileId, memoryKey: key, projectId })));
  }
}

/** The memories pinned to a project, newest first. */
export async function memoriesOfProject(
  db: Queryable,
  profileId: string,
  projectId: string,
  limit = 10,
): Promise<Memory[]> {
  const rows = await db
    .select({ memory: memories })
    .from(memoryProjects)
    .innerJoin(
      memories,
      and(
        eq(memories.profileId, memoryProjects.profileId),
        eq(memories.key, memoryProjects.memoryKey),
      ),
    )
    .where(
      and(
        eq(memoryProjects.profileId, profileId),
        eq(memoryProjects.projectId, projectId),
        available,
      ),
    )
    .orderBy(desc(memories.updatedAt))
    .limit(limit);

  return rows.map(({ memory }) => toMemory(memory));
}

export async function findMemories(
  db: Queryable,
  profileId: string,
  keys: string[],
): Promise<Memory[]> {
  if (keys.length === 0) return [];

  const rows = await db
    .select()
    .from(memories)
    .where(and(eq(memories.profileId, profileId), inArray(memories.key, keys)));

  return rows.map(toMemory);
}

export async function addLink(db: Queryable, profileId: string, a: string, b: string) {
  await db
    .insert(memoryEdges)
    .values({ profileId, ...pair(a, b) })
    .onConflictDoNothing();
}

export async function removeLink(db: Queryable, profileId: string, a: string, b: string) {
  const { aKey, bKey } = pair(a, b);

  await db
    .update(memoryEdges)
    .set({ validUntil: sql`now()` })
    .where(
      and(
        eq(memoryEdges.profileId, profileId),
        isNull(memoryEdges.validUntil),
        eq(memoryEdges.relation, 'related_to'),
        eq(memoryEdges.aKey, aKey),
        eq(memoryEdges.bKey, bKey),
      ),
    );
}
