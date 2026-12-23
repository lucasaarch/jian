import {
  learningHistoryInput,
  learningSettingsSchema,
  skillNameSchema,
  skillRestoreSchema,
  skillSearchSchema,
} from '@jian/contracts';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { assertFound } from '../core/errors.js';
import { rows } from '../memories/graph.js';
import type { Services } from '../services.js';
import type { Store } from '../storage/database.js';
import { PRIORITY_REVIEW } from './queue.js';

export function registerLearningRoutes(
  app: FastifyInstance,
  services: Services & { store: Store },
) {
  const db = services.store.db;
  const base = '/v1/profiles/:profileId';
  type Agent = { Params: { profileId: string } };
  type Skill = { Params: { profileId: string; name: string } };
  const options = {
    preHandler: async (req: { params: { profileId: string } }) => {
      await services.profiles.profile(req.params.profileId);
    },
  };
  app.get<Agent>(`${base}/learning/settings`, options, async ({ params: { profileId: p } }) => {
    const [setting] = await rows(
      db,
      sql`select model,daily_tokens::int as "dailyTokens" from learning_settings where profile_id=${p}`,
    );
    return setting ?? { model: null, dailyTokens: null };
  });
  app.put<Agent>(
    `${base}/learning/settings`,
    options,
    async ({ params: { profileId: p }, body }) => {
      const value = learningSettingsSchema.parse(body);
      await db.execute(sql`insert into learning_settings(profile_id,model,daily_tokens) values(${p},${value.model ? JSON.stringify(value.model) : null}::jsonb,${value.dailyTokens})
 on conflict(profile_id) do update set model=excluded.model,daily_tokens=excluded.daily_tokens,next_review=now()`);
      return value;
    },
  );
  app.post<Agent>(
    `${base}/learning/history`,
    options,
    async ({ params: { profileId: p }, body }) => {
      const { sessionId } = learningHistoryInput.parse(body);
      await services.sessions.session(p, sessionId);
      const added = await rows(
        db,
        sql`insert into learning_experiences(id,profile_id,available_at,priority)
 select r.id,r.profile_id,now(),${PRIORITY_REVIEW} from runs r join sessions s on s.id=r.session_id
 where s.id=${sessionId} and r.profile_id=${p} and s.channel<>'learning' and r.status in ('completed','failed','interrupted')
 and not exists(select 1 from memory_suppressions f where f.profile_id=r.profile_id and f.forgotten_at>=r.created_at)
 on conflict(id) do update set priority=excluded.priority,available_at=excluded.available_at
 where learning_experiences.outcome is null and learning_experiences.review_id is null
 and learning_experiences.priority<excluded.priority returning id`,
      );
      return { queued: added.length };
    },
  );
  app.get<Agent>(
    `${base}/learning/reviews`,
    options,
    async ({ params: { profileId: p }, query }) => {
      const { before } = z.strictObject({ before: z.uuid().optional() }).parse(query);
      // A review records its own attempt. A retry can finish the same job without
      // rewriting that history, so only the live queue can tell us what remains.
      const followUps = sql`select jsonb_build_object(
 'item',i.item,'kind',case when i.item like 'run:%' then 'turn' when i.item like 'skill:%' then 'skill' else 'memory' end,
 'name',coalesce(src.title,k.name,m.title,m.key),
 'progress',case when i.read_at is not null then 'read' when i.progress>0 then 'partial' else 'unread' end,
 'state',case
 when e.outcome is not null and e.outcome<>'suppressed' then 'completed'
 when current_job.status in ('queued','running','waiting') then 'active'
 when (e.id is not null and e.outcome is null) or (mj.key is not null and not m.disputed and m.valid_until is null)
 or (sj.name is not null and not k.archived) then 'retry'
 else 'closed' end) as detail
 from learning_review_items i
 left join learning_experiences e on i.item='run:'||i.source_id and e.id=i.source_id and e.profile_id=r.profile_id
 left join runs u on u.id=e.id left join sessions src on src.id=u.session_id
 left join memories m on i.item like 'memory:%' and m.profile_id=r.profile_id and m.key=substring(i.item from 8) and m.generation=i.generation and m.version=i.version
 left join memory_jobs mj on mj.profile_id=m.profile_id and mj.key=m.key and mj.version=m.version
 left join skills k on i.item like 'skill:%' and k.profile_id=r.profile_id and k.name=substring(i.item from 7) and k.version=i.version
 left join learning_skill_jobs sj on sj.profile_id=k.profile_id and sj.name=k.name and sj.version=k.version
 left join runs current_job on current_job.id=coalesce(e.review_id,mj.review_id,sj.review_id)
 where i.review_id=r.id and i.outcome is null order by i.item`;
      return rows(
        db,
        sql`select coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'reason',a.reason,'version',a.version)) from learning_proposals a join skills k using(profile_id,name,version) where a.review_id=r.id and a.decision is null and not k.archived),'[]') proposals,r.id,r.status,r.created_at as "createdAt",r.model->>'modelId' as model,
 coalesce((r.usage->>'inputTokens')::int,0) as "inputTokens",coalesce((r.usage->>'outputTokens')::int,0) as "outputTokens",
 coalesce((r.usage->>'cachedInputTokens')::int,0) as "cachedTokens",greatest(0,extract(epoch from r.updated_at-r.created_at)*1000)::float as "durationMs",
 f.pending,f.details as "followUps",
 (select count(*)::int from memory_conflicts c where c.profile_id=r.profile_id and
 (exists(select 1 from learning_review_items i where i.review_id=r.id and i.source_id=c.run_id and i.item like 'run:%')
 or exists(select 1 from learning_changes l where l.review_id=r.id and l.kind='memory' and l.name=c.key and l.version=c.version))) as "memoryConflicts",
 (select jsonb_build_object('memories',count(*) filter(where item like 'memory:%'),'skills',count(*) filter(where item like 'skill:%'),'turns',count(*) filter(where item like 'run:%')) from learning_review_items where review_id=r.id) items,
 coalesce((select jsonb_agg(distinct jsonb_build_object('sessionId',u.session_id,'runId',u.id,'title',src.title,'startedAt',src.created_at)) from learning_review_items i join runs u on u.id=i.source_id and u.profile_id=r.profile_id join sessions src on src.id=u.session_id and src.profile_id=r.profile_id where i.review_id=r.id),'[]') sources,
 coalesce((select jsonb_agg(jsonb_build_object('kind',c.kind,'name',c.name,'version',c.version,'reason',case when c.reason='Pending owner review in Memories' then 'Proposed a memory change' else c.reason end) order by c.created_at) from learning_changes c where c.review_id=r.id),'[]') changes
 from (select r.* from runs r join sessions s on s.id=r.session_id where r.profile_id=${p} and s.channel='learning'
 and (${before ?? null}::uuid is null or (r.created_at,r.id)<(select created_at,id from runs where id=${before ?? null} and profile_id=${p}))
 order by r.created_at desc,r.id desc limit 50) r
 cross join lateral (select count(*) filter(where detail->>'state' in ('active','retry'))::int pending,
 coalesce(jsonb_agg(detail),'[]') details from (${followUps}) jobs) f
 order by r.created_at desc,r.id desc`,
      );
    },
  );
  app.get<Agent>(
    `${base}/skills/search`,
    options,
    async ({ params, query }) =>
      (
        await services
          .skillLibrary(params.profileId)
          .read(undefined, skillSearchSchema.parse(query))
      ).skills,
  );
  app.put<Skill>(`${base}/skills/:name/archive`, options, async ({ params, body }) =>
    services.skillLibrary(params.profileId).archive(skillNameSchema.parse(params.name), body),
  );
  app.get<Skill>(
    `${base}/skills/:name/versions`,
    options,
    async ({ params: { profileId: p, name } }) =>
      rows(
        db,
        sql`select v.version,v.description,v.instructions,v.created_at as "createdAt",
 count(u.run_id)::int as loaded,count(*) filter(where u.applied)::int as applied,count(*) filter(where u.validated)::int as validated
 from skill_revisions v left join skill_usage u using(profile_id,name,version) where v.profile_id=${p} and v.name=${skillNameSchema.parse(name)}
 group by v.profile_id,v.name,v.version order by v.version desc`,
      ),
  );
  app.post<Skill>(
    `${base}/skills/:name/restore`,
    options,
    async ({ params: { profileId: p, name }, body }) => {
      const { expectedVersion, version } = skillRestoreSchema.parse(body);
      const [revision] = await rows<{ instructions: string; description: string }>(
        db,
        sql`select instructions,description from skill_revisions where profile_id=${p} and name=${skillNameSchema.parse(name)} and version=${version}`,
      );
      return services
        .skillLibrary(p)
        .update(name, { ...assertFound(revision, 'Revision'), expectedVersion });
    },
  );
}
