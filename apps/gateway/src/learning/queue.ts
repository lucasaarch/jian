import type { Run } from '@jian/contracts';
import { type SQL, sql } from 'drizzle-orm';
import { rows } from '../memories/graph.js';
import type { Queryable } from '../storage/database.js';

export const PRIORITY_REVIEW = 3;
// Priorities 0–3 on existing installations describe unscreened turns.
export const REQUESTED_REVIEW = 4;

/** Only original turns of this conversation can be promoted. Never revive forgotten evidence. */
export async function requestReview(
  db: Queryable,
  profileId: string,
  sessionId: string,
  ids: string[],
) {
  if (!ids.length) return;
  await db.execute(sql`update learning_experiences e set priority=${REQUESTED_REVIEW},available_at=now()
    from runs r where r.id=e.id and r.session_id=${sessionId} and r.profile_id=${profileId}
      and e.profile_id=r.profile_id and e.outcome is null and e.review_id is null
      and r.subagent is null and r.call is null and r.status='completed'
      and r.id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`,`,
      )})
      and not exists(select 1 from memory_suppressions f where f.profile_id=e.profile_id and f.forgotten_at>=r.created_at)`);
}

export function requestedReviews(profile: SQL, now: string) {
  return sql`exists (
    select 1 from learning_experiences e left join runs r on r.id=e.review_id
    where e.profile_id=${profile} and e.outcome is null and e.available_at<=${now}
      and (e.priority>=${REQUESTED_REVIEW} or e.attempts>0)
      and (r.id is null or r.status in ('completed','failed','cancelled','interrupted'))
  )`;
}

export type Step = {
  name: string;
  error?: string;
  result?: string;
  skill?: string;
  version?: number;
};
export const priorityOf = (text: string, steps: Step[]) =>
  /\b(remember|learn|correction|instead|always|never|lembre|aprenda|corrigindo|sempre|nunca|esqueça|na verdade)\b/iu.test(
    text,
  )
    ? PRIORITY_REVIEW
    : steps.some((s) => s.error)
      ? 2
      : steps.length >= 10
        ? 1
        : 0;

export async function recordExperience(
  tx: Queryable,
  run: Run,
  steps: Step[],
  now: number,
  sanitized?: string,
) {
  const p = run.profileId;
  const priority = priorityOf(run.input, steps);
  const finishedAt = new Date(now).toISOString();
  // Only terminal work can enter this queue. A review is never evidence for another review.
  await tx.execute(sql`insert into learning_experiences(id,profile_id,sanitized_input,steps,priority,available_at,created_at)
 select ${run.id},${p},${sanitized === run.input ? null : (sanitized ?? null)},${JSON.stringify(steps)}::jsonb,${priority},${finishedAt}::timestamptz,${finishedAt}::timestamptz
 from sessions where id=${run.sessionId} and profile_id=${p} and channel<>'learning'
 on conflict do nothing`);
  if (run.requestKey.startsWith('learn:')) return;
  for (const step of steps)
    if (step.skill && !step.error)
      await tx.execute(sql`insert into skill_usage(run_id,profile_id,name,version)
 select ${run.id},profile_id,name,version from skill_revisions where profile_id=${p} and name=${step.skill} and (${step.version ?? null}::integer is null or version=${step.version ?? null}) order by version desc limit 1 on conflict do nothing`);
}

export type Item = {
  item: string;
  source: string | null;
  generation?: string;
  version?: number;
  priority: number;
  steps?: Step[];
  channel?: string;
  status?: string;
  attempts: number;
  size: number;
  window: number;
  resume: number;
  note?: string | null;
};
export async function pending(
  tx: Queryable,
  p: string,
  now: string,
  force?: string,
  requestedOnly = false,
) {
  // The run lease is the reservation. A crashed worker is recovered by the normal run queue.
  return rows<Item>(
    tx,
    sql`with pending as (
 select 'run:'||e.id as item,e.id as source,null::uuid generation,null::integer version,e.priority,e.steps,s.channel,u.status::text,e.attempts,e.available_at,octet_length(coalesce(e.sanitized_input,u.input))+octet_length(coalesce(u.output,u.error,'')) as size,coalesce((u.context_policy->>'inputTokens')::int,32000) as "window",case when last_item.partial_note is not null then last_item.progress else 0 end as resume,last_item.partial_note as note
 from learning_experiences e join runs u on u.id=e.id join sessions s on s.id=u.session_id
 left join runs review on review.id=e.review_id left join learning_review_items last_item on last_item.review_id=e.review_id and last_item.item='run:'||e.id
 where e.profile_id=${p} and e.outcome is null
 and (${force ? sql`true` : sql`e.priority >= ${REQUESTED_REVIEW} or e.attempts>0`})
 and (e.available_at<=${now} or (e.id=${force ?? null} and e.review_id is null))
 and (review.id is null or review.status in ('completed','failed','cancelled','interrupted'))
 union all
 select 'skill:'||k.name,null,null,k.version,1,null,null,null,j.attempts,j.available_at,
 octet_length(k.instructions)+octet_length(k.description),32000,
 case when last_item.partial_note is not null then last_item.progress else 0 end,last_item.partial_note
 from learning_skill_jobs j join skills k using(profile_id,name,version) left join runs review on review.id=j.review_id
 left join learning_review_items last_item on last_item.review_id=j.review_id and last_item.item='skill:'||k.name and last_item.version=k.version
 where j.profile_id=${p} and (${!requestedOnly} or j.attempts>0) and j.available_at<=now() and not k.archived
 and (review.id is null or review.status in ('completed','failed','cancelled','interrupted'))
 union all
 select 'memory:'||m.key,(select ev.run_id from memory_evidence ev join runs r on r.id=ev.run_id join sessions s on s.id=r.session_id where ev.profile_id=m.profile_id and ev.key=m.key and ev.version=m.version and s.channel<>'learning' order by ev.created_at desc limit 1),
 m.generation,m.version,1,null,null,null,j.attempts,j.available_at,octet_length(m.content),32000,case when last_item.partial_note is not null then last_item.progress else 0 end,last_item.partial_note
 from memory_jobs j join memories m using(profile_id,key,version) left join runs review on review.id=j.review_id
 left join learning_review_items last_item on last_item.review_id=j.review_id and last_item.item='memory:'||m.key and last_item.generation=m.generation and last_item.version=m.version
 where j.profile_id=${p} and (${!requestedOnly} or j.attempts>0) and j.available_at<=now() and m.valid_until is null and not m.disputed
 and (review.id is null or review.status in ('completed','failed','cancelled','interrupted')))
 select * from pending order by
 (item=('run:'||coalesce(${force ?? null}::text,''))) desc,
 (priority>=${PRIORITY_REVIEW}) desc,(available_at<now()-interval '15 minutes') desc,
 priority desc,available_at,item limit 128`,
  );
}

export async function bind(tx: Queryable, p: string, id: string, items: Item[], now: number) {
  for (const i of items) {
    const delay = Math.min(3600, 120 * 2 ** Math.min(i.attempts, 5));
    const [held] = await rows(
      tx,
      i.item.startsWith('skill:')
        ? sql`update learning_skill_jobs j set review_id=${id},attempts=attempts+1,available_at=now()+${delay}*interval '1 second'
 from skills k where j.profile_id=${p} and j.name=${i.item.slice(6)} and j.version=${i.version} and j.attempts=${i.attempts}
 and k.profile_id=j.profile_id and k.name=j.name and k.version=j.version and not k.archived and j.available_at<=now() returning j.name`
        : i.generation
          ? sql`update memory_jobs j set review_id=${id},attempts=attempts+1,available_at=now()+${delay}*interval '1 second'
  from memories m where j.profile_id=${p} and j.key=${i.item.slice(7)} and j.version=${i.version} and m.profile_id=j.profile_id and m.key=j.key and m.generation=${i.generation} and j.attempts=${i.attempts} and j.available_at<=now() returning j.key`
          : sql`update learning_experiences set review_id=${id},attempts=attempts+1,available_at=${new Date(now + delay * 1000).toISOString()} where profile_id=${p} and id=${i.source} and attempts=${i.attempts} and outcome is null returning id`,
    );
    if (!held) throw new Error('Review item changed during scheduling');
    await tx.execute(
      sql`insert into learning_review_items(review_id,item,source_id,generation,version,progress,partial_note) values(${id},${i.item},${i.source},${i.generation ?? null},${i.version ?? null},${i.resume},${i.note ?? null})`,
    );
  }
}
