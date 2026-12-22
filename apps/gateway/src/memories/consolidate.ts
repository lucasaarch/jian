import { sql } from 'drizzle-orm';
import type { Store } from '../storage/database.js';
import { rows } from './graph.js';

type Pending = {
  key: string;
  generation: string;
  version: number;

  runId: string | null;
};
// A completed review acknowledges just the versions it saw. Failed or interrupted reviews
// leave the items retryable. No provider call holds the desktop's single connection.
export async function pendingReview(store: Store, p: string) {
  return store.transaction(p, async (tx) => {
    await tx.execute(
      sql`delete from memory_jobs j using runs u where j.profile_id=${p} and u.profile_id=j.profile_id and u.id=j.review_id and u.status='completed'`,
    );
    return rows<Pending>(
      tx,
      sql`select j.key,j.version,m.generation,
 (select run_id from memory_evidence where profile_id=j.profile_id and key=j.key and version=j.version order by created_at desc limit 1) as "runId"
 from memory_jobs j join memories m using(profile_id,key,version) left join runs u on u.id=j.review_id
 where j.profile_id=${p} and j.available_at<=now() and (u.id is null or u.status in ('failed','cancelled','interrupted'))
 and m.valid_until is null and not m.disputed order by j.available_at,j.key limit 4`,
    );
  });
}
export async function markReview(store: Store, p: string, id: string, batch: Pending[]) {
  if (!batch.length) return;
  await store.transaction(p, async (tx) => {
    await tx.execute(sql`update memory_jobs j set review_id=${id},available_at=now()+interval '10 minutes'
 from jsonb_to_recordset(${JSON.stringify(batch.map(({ key, version, generation }) => ({ key, version, generation })))}::jsonb) b(key text,version integer,generation uuid) join memories m on m.generation=b.generation and m.key=b.key
 where m.profile_id=j.profile_id and j.profile_id=${p} and j.key=b.key and j.version=b.version`);
  });
}
