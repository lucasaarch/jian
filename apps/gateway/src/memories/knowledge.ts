import type { Memory, MemoryInput, MemoryMerge, MemoryResolution } from '@jian/contracts';
import { sql } from 'drizzle-orm';
import { assertFound, GatewayError } from '../core/errors.js';
import type { Queryable } from '../storage/database.js';
import { rows } from './graph.js';
import { deleteMemory, findMemory, writeMemory } from './repository.js';

export type Source = { sessionId?: string; runId?: string; learning?: boolean };
type Link = NonNullable<MemoryInput['connections']>[number];
export async function sourceOf(
  tx: Queryable,
  profile: string,
  sessionId?: string,
  runId?: string,
): Promise<Source> {
  if (!runId) return { sessionId };
  const [row] = await rows<{ sessionId: string }>(
    tx,
    sql`select session_id as "sessionId" from runs where profile_id=${profile} and id=${runId}`,
  );
  return { sessionId: assertFound(row, 'Source run').sessionId, runId };
}
export async function addEvidence(tx: Queryable, m: Memory, source: Source) {
  const { sessionId, runId } = source;
  const inserted = await rows<{ id: string }>(
    tx,
    sql`insert into memory_evidence(profile_id,key,version,origin,session_id,run_id,message_id)
 values(${m.profileId},${m.key},${m.version},${sessionId ? 'agent' : 'owner'},${sessionId ?? null},${runId ?? null},
 (select id from messages where profile_id=${m.profileId} and run_id=${runId ?? null} and role='user' order by created_at limit 1))
 on conflict do nothing returning id`,
  );
  // Only distinct conversations count as corroboration. Replaying a tool call adds no weight.
  if (runId && inserted.length && !source.learning)
    await tx.execute(sql`update memories set importance=least(1.0,importance+0.05)
 where profile_id=${m.profileId} and key=${m.key} and version=${m.version}
 and not exists(select 1 from memory_evidence where profile_id=${m.profileId} and key=${m.key} and version=${m.version} and session_id=${sessionId} and run_id<>${runId})
 and exists(select 1 from memory_evidence where profile_id=${m.profileId} and key=${m.key} and version=${m.version} and session_id<>${sessionId})`);
}
export async function snapshot(tx: Queryable, m: Memory, source: Source, carry = false) {
  const { profileId: p, key, version } = m;
  await tx.execute(
    sql`update memory_revisions set valid_until=${m.validFrom ?? m.updatedAt} where profile_id=${p} and key=${key} and version=${version - 1} and valid_until is null`,
  );
  await tx.execute(
    sql`insert into memory_revisions select profile_id,key,version,title,kind,content,importance,aliases,valid_from,valid_until,updated_at,source_session_id from memories where profile_id=${p} and key=${key}`,
  );
  await tx.execute(sql`delete from memory_aliases where profile_id=${p} and key=${key}`);
  await tx.execute(
    sql`insert into memory_aliases select profile_id,key,lower(trim(a)) from memories,unnest(aliases) a where profile_id=${p} and key=${key} on conflict do nothing`,
  );
  if (carry)
    await tx.execute(sql`insert into memory_evidence(profile_id,key,version,origin,session_id,run_id,message_id,created_at)
 select profile_id,key,${version},origin,session_id,run_id,message_id,created_at from memory_evidence where profile_id=${p} and key=${key} and version=${version - 1} on conflict do nothing`);
  else await addEvidence(tx, m, source);
  if (source.learning) {
    await tx.execute(sql`delete from memory_jobs where profile_id=${p} and key=${key}`);
    return;
  }
  await tx.execute(sql`insert into memory_jobs(profile_id,key,version) values(${p},${key},${version})
 on conflict(profile_id,key) do update set version=excluded.version,available_at=now(),review_id=null,attempts=0`);
}
export async function dispute(
  tx: Queryable,
  m: Memory,
  proposal: string,
  source: Source,
  other?: string,
  reason = 'Contradiction',
) {
  await tx.execute(sql`insert into memory_conflicts(profile_id,key,version,other,reason,proposal,session_id,run_id)
 values(${m.profileId},${m.key},${m.version},${other ?? null},${reason},${proposal},${source.sessionId ?? null},${source.runId ?? null}) on conflict do nothing`);
  if (reason === 'Contradiction')
    await tx.execute(
      sql`update memories set disputed=true where profile_id=${m.profileId} and (key=${m.key} or key=${other ?? null})`,
    );
}
export async function connect(
  tx: Queryable,
  p: string,
  key: string,
  link: Link,
  source: Source,
  origin = source.learning ? 'inferred' : source.sessionId ? 'agent' : 'owner',
) {
  const { target, relation } = link;
  if (target === key) throw new GatewayError(400, 'Cannot link a memory to itself');
  const other = assertFound(await findMemory(tx, p, target), 'Target');
  const current = assertFound(await findMemory(tx, p, key), 'Source');
  const [a, b] = relation === 'related_to' && target < key ? [target, key] : [key, target];
  if (relation === 'supersedes') {
    if (other.validUntil) {
      const [same] = await rows(
        tx,
        sql`select id from memory_edges where profile_id=${p} and a_key=${key} and b_key=${target} and relation='supersedes' and valid_until is null`,
      );
      if (same) return;
    }
    if (current.validUntil || other.validUntil)
      throw new GatewayError(409, 'Replacement requires two current memories');
    await tx.execute(
      sql`update memories set valid_until=now() where profile_id=${p} and key=${target}`,
    );
    await tx.execute(
      sql`update memory_revisions set valid_until=now() where profile_id=${p} and key=${target} and version=${other.version}`,
    );
  }
  if (relation === 'contradicts') await dispute(tx, other, current.content, source, key);
  await tx.execute(sql`insert into memory_edges(profile_id,a_key,b_key,relation,strength,origin,source_session_id)
 values(${p},${a},${b},${relation},${link.strength ?? 0.75},${origin},${source.sessionId ?? null})
 on conflict(profile_id,a_key,b_key,relation) where valid_until is null do update
 set strength=least(1.0,memory_edges.strength+0.05),source_session_id=excluded.source_session_id
 where excluded.origin<>'inferred' and excluded.source_session_id is not null and memory_edges.source_session_id<>excluded.source_session_id`);
}

async function revise(tx: Queryable, m: Memory, content: string, now: string, source: Source = {}) {
  const updated = {
    ...m,
    content,
    version: m.version + 1,
    updatedAt: now,
    validFrom: now,
    sourceSessionId: source.sessionId,
  };
  if (!(await writeMemory(tx, updated, m.version))) throw new GatewayError(409, 'Memory changed');
  await snapshot(tx, updated, source);
}
export async function erase(tx: Queryable, p: string, key: string) {
  // Follow only exclusively derived knowledge. Independently supported nodes survive.
  await tx.execute(sql`with recursive forgotten(key) as (
 select ${key}::text union
 select e.a_key from forgotten f join memory_edges e on e.profile_id=${p} and e.b_key=f.key
 where e.relation='derived_from' and e.valid_until is null and not exists(
 select 1 from memory_edges other where other.profile_id=e.profile_id and other.a_key=e.a_key
 and other.b_key<>e.b_key and other.relation='derived_from' and other.valid_until is null)
 and not exists(select 1 from memory_evidence v where v.profile_id=e.profile_id and v.key=e.a_key group by v.key having count(distinct v.session_id)>1))
 delete from memories where profile_id=${p} and key in(select key from forgotten)`);
}
export async function merge(tx: Queryable, p: string, input: MemoryMerge, now: string) {
  const { source, target } = input;
  if (source === target) throw new GatewayError(400, 'Choose two different memories');
  const a = assertFound(await findMemory(tx, p, source), 'Source');
  const b = assertFound(await findMemory(tx, p, target), 'Target');
  if (a.version !== input.sourceVersion || b.version !== input.targetVersion)
    throw new GatewayError(409, 'Check versions before merging');
  const aliases = [
    ...new Set([
      ...(b.aliases ?? []),
      ...(a.aliases ?? []),
      a.key,
      (a.title ?? a.key).slice(0, 120),
    ]),
  ];
  if (aliases.length > 24) throw new GatewayError(409, 'Too many aliases to merge');
  await revise(tx, { ...b, aliases }, input.content, now);
  await tx.execute(sql`insert into memory_evidence(profile_id,key,version,origin,session_id,run_id,message_id,created_at)
 select profile_id,${target},${b.version + 1},origin,session_id,run_id,message_id,created_at from memory_evidence where profile_id=${p} and key=${source} on conflict do nothing`);
  await tx.execute(sql`insert into memory_projects(profile_id,memory_key,project_id)
 select profile_id,${target},project_id from memory_projects where profile_id=${p} and memory_key=${source} on conflict do nothing`);
  await tx.execute(sql`insert into memory_edges(profile_id,a_key,b_key,relation,strength,origin,source_session_id)
 select profile_id,case when relation='related_to' then least(a,b) else a end,case when relation='related_to' then greatest(a,b) else b end,relation,strength,origin,source_session_id
 from (select *,case when a_key=${source} then ${target} else a_key end a,case when b_key=${source} then ${target} else b_key end b from memory_edges
 where profile_id=${p} and valid_until is null and (a_key=${source} or b_key=${source})) e where a<>b on conflict do nothing`);
  await deleteMemory(tx, p, source);
  await refreshDisputes(tx, p);
  return target;
}
export async function refreshDisputes(tx: Queryable, p: string) {
  await tx.execute(sql`update memories m set disputed=false where profile_id=${p} and disputed and not exists
 (select 1 from memory_conflicts c where c.profile_id=m.profile_id and (c.key=m.key or c.other=m.key) and reason='Contradiction')`);
}
export async function resolve(
  tx: Queryable,
  p: string,
  id: string,
  input: MemoryResolution,
  now: string,
) {
  const [entry] = await rows<{
    key: string;
    proposal: string;
    other?: string;
    sessionId?: string;
    runId?: string;
  }>(
    tx,
    sql`delete from memory_conflicts where profile_id=${p} and id=${id} returning key,proposal,other,session_id as "sessionId",run_id as "runId"`,
  );
  const c = assertFound(entry, 'Conflict');
  const m = assertFound(await findMemory(tx, p, c.key), 'Memory');
  if (m.version !== input.expectedVersion) throw new GatewayError(409, 'Memory changed');
  if (input.choice === 'both' && !input.context)
    throw new GatewayError(400, 'Explain when each applies');
  if (c.other && input.choice !== 'both') {
    const other = assertFound(await findMemory(tx, p, c.other), 'Other memory');
    if (other.content !== c.proposal)
      throw new GatewayError(409, 'The other memory changed. Review both entries.');
  }
  if (input.choice !== 'dismiss' && (!c.other || input.choice === 'both'))
    await revise(tx, m, input.context ?? c.proposal, now, input.choice === 'accept' ? c : {});
  if (c.other) {
    await tx.execute(
      sql`update memory_edges set valid_until=now() where profile_id=${p} and a_key=${c.other} and b_key=${c.key} and relation='contradicts' and valid_until is null`,
    );
    if (input.choice === 'accept')
      await connect(tx, p, c.other, { target: c.key, relation: 'supersedes' }, {});
    else if (input.choice === 'dismiss')
      await connect(tx, p, c.key, { target: c.other, relation: 'supersedes' }, {});
  }
  await refreshDisputes(tx, p);
  return c.other && input.choice === 'accept' ? c.other : c.key;
}
