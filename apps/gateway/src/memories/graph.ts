import type {
  GraphQuery,
  MapQuery,
  Memory,
  MemoryConflict,
  MemoryEdge,
  MemoryGraph,
  MemoryMap,
  MemoryRecall,
} from '@jian/contracts';
import { type SQL, sql } from 'drizzle-orm';
import type { Queryable } from '../storage/database.js';
import { findMemories, matches, withLinks } from './repository.js';

export async function rows<T>(db: Queryable, statement: SQL): Promise<T[]> {
  return ((await db.execute(statement)) as unknown as { rows: T[] }).rows;
}
export const values = (items: string[]) =>
  sql`ARRAY[${sql.join(
    items.map((item) => sql`${item}`),
    sql`,`,
  )}]::text[]`;
const edgeFields = sql`e.id,e.a_key as source,e.b_key as target,e.relation,e.strength,e.origin,e.created_at as "createdAt",e.source_session_id as "sourceSessionId"`;
function edge(row: MemoryEdge): MemoryEdge {
  const { sourceSessionId, ...fields } = row;
  return {
    ...fields,
    createdAt: new Date(row.createdAt).toISOString(),
    ...(sourceSessionId ? { sourceSessionId } : {}),
  };
}

const active = sql`not m.disputed and m.valid_until is null and (m.valid_from is null or m.valid_from<=now())`;
export type Association = { memory: Memory; path: MemoryEdge[]; score: number };

// Each origin uses two bounded index scans. A popular topic cannot consume the entire frontier.
export async function expand(
  db: Queryable,
  profile: string,
  seeds: Memory[],
  depth = 2,
  explore = false,
  at?: string,
) {
  const visited = new Set(seeds.map((m) => m.key));
  let frontier = seeds.map(
    (memory, index): Association => ({ memory, path: [], score: 1 / (1 + index * 0.08) }),
  );
  const found: Association[] = [];
  const limit = explore ? 200 : 150;
  const width = explore ? 40 : 8;
  for (let step = 0; step < depth && frontier.length && visited.size < limit; step++) {
    const parents = new Map(frontier.map((item) => [item.memory.key, item]));
    const scan = (
      column: SQL,
    ) => sql`(select e.* from memory_edges e where e.profile_id=${profile} and ${column}=seed.key
   and ${at ? sql`e.created_at<=${at} and (e.valid_until is null or e.valid_until>${at})` : sql`e.valid_until is null`}
   ${explore ? sql.empty() : sql`and e.relation not in ('contradicts','supersedes')`}
   order by e.strength desc,e.id limit ${width})`;
    const edges = await rows<MemoryEdge & { parent: string }>(
      db,
      sql`
   select seed.key as parent,${edgeFields} from unnest(${values([...parents.keys()])}) seed(key)
   cross join lateral (select * from (${scan(sql`e.a_key`)} union all ${scan(sql`e.b_key`)}) bothways
   order by strength desc,id limit ${width}) e
   join memories m on m.profile_id=e.profile_id and m.key=case when e.a_key=seed.key then e.b_key else e.a_key end
   ${explore ? sql.empty() : sql`where ${active}`}`,
    );
    const degree = new Map<string, number>();
    for (const e of edges) degree.set(e.parent, (degree.get(e.parent) ?? 0) + 1);
    const candidates = new Map<string, { path: MemoryEdge[]; score: number }>();
    for (const { parent, ...item } of edges) {
      const previous = parents.get(parent);
      const key = item.source === parent ? item.target : item.source;
      if (!previous || visited.has(key)) continue;
      const general = item.relation === 'related_to';
      if (!explore && step > 0 && (general || previous.path[0]?.relation === 'related_to'))
        continue;
      const age = Math.max(0, Date.now() - new Date(item.createdAt).getTime()) / 86400000;
      const decay = item.origin === 'inferred' ? 1 / (1 + age / 180) : 1;
      const score =
        (previous.score * (item.strength ?? 0.75) * decay * (general ? 0.5 : 0.8)) /
        Math.sqrt(degree.get(parent) ?? 1);
      if (score > (candidates.get(key)?.score ?? -1))
        candidates.set(key, { score, path: [...previous.path, edge(item)] });
    }
    const keys = [...candidates.keys()]
      .sort((a, b) => (candidates.get(b)?.score ?? 0) - (candidates.get(a)?.score ?? 0))
      .slice(0, limit - visited.size);
    const nodes = await findMemories(db, profile, keys);
    frontier = [];
    for (const memory of nodes) {
      const entry = candidates.get(memory.key);
      if (!entry) continue;
      visited.add(memory.key);
      frontier.push({
        ...entry,
        memory,
        score: entry.score * (0.75 + (memory.importance ?? 0.5) / 2),
      });
    }
    frontier.sort((a, b) => b.score - a.score);
    found.push(...frontier);
    if (!explore) frontier = frontier.slice(0, 12);
  }
  return found.sort((a, b) => b.score - a.score);
}

type Revision = Memory & { sourceSessionId?: string };
function fromRevision(row: Revision): Memory {
  const date = (value: string) => new Date(value).toISOString();
  return {
    id: `${row.profileId}:${row.key}`,
    profileId: row.profileId,
    key: row.key,
    title: row.title,
    content: row.content,
    kind: row.kind,
    aliases: row.aliases,
    importance: row.importance,
    version: row.version,
    ...(row.sharedFrom ? { sharedFrom: row.sharedFrom } : {}),
    updatedAt: date(row.updatedAt),
    ...(row.sourceSessionId ? { sourceSessionId: row.sourceSessionId } : {}),
    ...(row.validFrom ? { validFrom: date(row.validFrom) } : {}),
    ...(row.validUntil ? { validUntil: date(row.validUntil) } : {}),
    ...(row.createdAt ? { createdAt: date(row.createdAt) } : {}),
    ...(row.disputed ? { disputed: true } : {}),
  };
}
const fields = sql`r.profile_id as "profileId",r.key,r.version,r.title,r.kind,r.content,r.importance,r.aliases,r.valid_from as "validFrom",
 r.valid_until as "validUntil",r.updated_at as "updatedAt",r.source_session_id as "sourceSessionId",m.created_at as "createdAt",m.shared_from as "sharedFrom"`;

export async function history(db: Queryable, profile: string, key: string) {
  return (
    await rows<Revision>(
      db,
      sql`select ${fields} from memory_revisions r join memories m using(profile_id,key)
 where r.profile_id=${profile} and r.key=${key} order by r.version desc limit 100`,
    )
  ).map(fromRevision);
}
function graphFilters(profile: string, query: GraphQuery, timeline = false) {
  const { q, at, kind, projectId, origin } = query;
  const historical = timeline || at || query.validAt;
  const table = historical
    ? sql`memory_revisions r join memories m using(profile_id,key)`
    : sql`memories r join memories m using(profile_id,key)`;
  const conditions = [sql`r.profile_id=${profile}`];
  if (at) {
    conditions.push(sql`r.updated_at<=${at}`);
    if (!timeline)
      conditions.push(
        sql`r.version=(select max(v.version) from memory_revisions v where v.profile_id=r.profile_id and v.key=r.key and v.updated_at<=${at} and coalesce(v.valid_from,v.updated_at)<=${at})`,
      );
  }
  if (query.validAt) {
    conditions.push(
      sql`coalesce(r.valid_from,r.updated_at)<=${query.validAt} and (r.valid_until is null or r.valid_until>${query.validAt}) and not m.disputed`,
    );
  }

  if (kind) conditions.push(sql`r.kind=${kind}`);
  if (origin)
    conditions.push(
      origin === 'owner' ? sql`r.source_session_id is null` : sql`r.source_session_id is not null`,
    );
  if (projectId)
    conditions.push(
      sql`r.key in(select memory_key from memory_projects where profile_id=${profile} and project_id=${projectId})`,
    );
  if (q?.trim()) {
    const search = sql`plainto_tsquery('simple',${q})`;
    if (!historical)
      conditions.push(sql`r.key in (${matches(profile, search)}
  union select mp.memory_key from memory_projects mp join projects p on p.profile_id=mp.profile_id and p.id=mp.project_id where mp.profile_id=${profile} and strpos(lower(p.name),lower(${q}))>0)`);
    else
      conditions.push(sql`(to_tsvector('simple',r.key||' '||r.content) @@ ${search} or to_tsvector('simple',r.title) @@ ${search}
   or lower(r.title) like lower(${`${q.trim()}%`}) or r.key=lower(${q}) or exists(select 1 from unnest(r.aliases) a where lower(a)=lower(${q})))`);
  }

  return { historical, table, conditions };
}

// Fetch outgoing links once per source, including those across page boundaries.
// Full content, revisions and evidence stay off the wire until a node is opened.
export async function memoryMap(
  db: Queryable,
  profile: string,
  query: MapQuery,
): Promise<MemoryMap> {
  const { at, after } = query;
  const { table, conditions } = graphFilters(profile, query);
  if (after) conditions.push(sql`r.key>${after}`);
  const batch = 1500;
  const nodes = await rows<MemoryMap['nodes'][number]>(
    db,
    sql`
    select r.key,r.title,r.kind,r.importance,${at ? sql`false` : sql`r.disputed`} as disputed
    from ${at ? table : sql`memories r`} where ${sql.join(conditions, sql` and `)}
    order by r.key limit ${batch + 1}`,
  );
  const more = nodes.length > batch;
  if (more) nodes.pop();
  const edges = nodes.length
    ? await rows<MemoryMap['edges'][number]>(
        db,
        sql`
    select a_key as source,b_key as target,relation from memory_edges
    where profile_id=${profile} and a_key=any(${values(nodes.map((n) => n.key))})
    and ${at ? sql`created_at<=${at} and (valid_until is null or valid_until>${at})` : sql`valid_until is null`}`,
      )
    : [];
  const [count] = after
    ? []
    : await rows<{ n: number }>(
        db,
        sql`select count(*)::int n from memory_conflicts where profile_id=${profile}`,
      );
  return { nodes, edges, pending: count?.n ?? 0, ...(more ? { next: nodes[batch - 1]?.key } : {}) };
}

export async function graph(
  db: Queryable,
  profile: string,
  query: GraphQuery,
  timeline = false,
): Promise<MemoryGraph> {
  const { q, focus, at } = query;
  const offset = Number(query.cursor ?? 0);
  const size = focus ? 200 : 60;
  let keys: string[] | undefined;
  if (focus) {
    const root = await findMemories(db, profile, [focus]);
    const nearby = await expand(db, profile, root, Number(query.depth ?? 1), true, at);
    keys = [focus, ...nearby.map((item) => item.memory.key)];
  }
  const { table, conditions, historical } = graphFilters(profile, query, timeline);
  if (keys) conditions.push(sql`r.key=any(${values(keys)})`);
  const order = query.order === 'title' ? sql`r.title` : sql`r.updated_at desc`;
  const list = await rows<Revision>(
    db,
    sql`select ${fields},${historical ? sql`false` : sql`m.disputed`} as disputed from ${table}
 where ${sql.join(conditions, sql` and `)} order by ${order},r.key,r.version desc limit ${size + 1} offset ${offset}`,
  );
  const nodes = list.slice(0, size).map(fromRevision);
  // Do not reveal a replacement that had not happened at the selected date.
  if (at)
    for (const node of nodes)
      if (node.validUntil && Date.parse(node.validUntil) > Date.parse(at)) delete node.validUntil;
  const ids = values(nodes.map((m) => m.key));
  const edges =
    timeline || !nodes.length
      ? []
      : await rows<MemoryEdge>(
          db,
          sql`select ${edgeFields} from memory_edges e where e.profile_id=${profile}
 and e.a_key=any(${ids}) and e.b_key=any(${ids}) and ${at ? sql`e.created_at<=${at} and (e.valid_until is null or e.valid_until>${at})` : sql`e.valid_until is null`}
 order by e.strength desc limit 800`,
        );
  const groups =
    focus || timeline || q
      ? []
      : await rows<MemoryGraph['groups'][number]>(
          db,
          sql`select r.kind,count(*)::int as count from ${table}
 where ${sql.join(conditions, sql` and `)} group by r.kind order by count(*) desc`,
        );
  const [count] = await rows<{ n: number }>(
    db,
    sql`select count(*)::int n from memory_conflicts c where c.profile_id=${profile}`,
  );
  return {
    nodes: historical ? nodes : await withLinks(db, profile, nodes),
    edges: edges.map(edge),
    groups,
    pending: count?.n ?? 0,
    ...(list.length > size ? { next: String(offset + size) } : {}),
  };
}

export async function conflicts(db: Queryable, profile: string, cursor = '0') {
  const list = await rows<MemoryConflict>(
    db,
    sql`select c.id,c.key,c.other,c.proposal,m.content as current,m.version,c.reason,c.created_at as "createdAt",array_remove(array[m.source_session_id,c.session_id],null) as sources
 from memory_conflicts c join memories m using(profile_id,key) where c.profile_id=${profile} order by c.created_at desc,c.id limit 60 offset ${Number(cursor)}`,
  );
  return list.map(({ other, ...row }) => ({
    ...row,
    ...(other ? { other } : {}),
    createdAt: new Date(row.createdAt).toISOString(),
  }));
}
export async function recalls(
  db: Queryable,
  profile: string,
  by: { key: string } | { runId: string },
) {
  const list = await rows<MemoryRecall>(
    db,
    sql`select c.key,c.version,r.content,c.run_id as "runId",u.session_id as "sessionId",c.reason,c.path,c.created_at as "createdAt",
 array(select distinct v.session_id from memory_evidence v where v.profile_id=c.profile_id and v.key=c.key and v.version=c.version and v.created_at<=c.created_at and v.session_id is not null limit 10) as sources
 from memory_recalls c join memory_revisions r using(profile_id,key,version)
 join runs u on u.id=c.run_id and u.profile_id=c.profile_id
 where c.profile_id=${profile} and ${'key' in by ? sql`c.key=${by.key}` : sql`c.run_id=${by.runId}`}
 order by c.created_at desc limit 100`,
  );
  return list.map((row) => ({ ...row, createdAt: new Date(row.createdAt).toISOString() }));
}

export type Trace = Pick<MemoryRecall, 'key' | 'version' | 'reason' | 'path'>;
export async function recordRecalls(
  store: import('../storage/database.js').Store,
  run: { profileId: string; id: string },
  traces: Trace[],
  historical = false,
) {
  await store.transaction(run.profileId, async (tx) => {
    await tx.execute(sql`insert into memory_recalls(profile_id,run_id,key,version,reason,path)
 select m.profile_id,u.id,t.key,t.version,t.reason,t.path from jsonb_to_recordset(${JSON.stringify(traces)}::jsonb) t(key text,version int,reason text,path jsonb)
 join memories m on m.profile_id=${run.profileId} and m.key=t.key join memory_revisions r on r.profile_id=m.profile_id and r.key=t.key and r.version=t.version join runs u on u.id=${run.id} and u.profile_id=m.profile_id where ${historical ? sql`not m.disputed` : sql`m.version=t.version and ${active}`}
 on conflict do nothing`);
  });
}
