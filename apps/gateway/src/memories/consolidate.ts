import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { GatewayError } from '../core/errors.js';
import type { Queryable } from '../storage/database.js';
import { rows } from './graph.js';

const fingerprint = (value: string) =>
  createHash('sha256')
    .update(value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' '))
    .digest('hex');

export async function suppress(tx: Queryable, p: string, key: string, now: string) {
  const revisions = await rows<{ content: string }>(
    tx,
    sql`select content from memory_revisions where profile_id=${p} and key=${key}`,
  );
  for (const value of [key, ...revisions.map((r) => r.content)]) {
    await tx.execute(
      sql`insert into memory_suppressions(profile_id,fingerprint,forgotten_at) values(${p},${fingerprint(value)},${now}) on conflict(profile_id,fingerprint) do update set forgotten_at=excluded.forgotten_at`,
    );
  }
  // Old, even unlinked conversation excerpts cannot serve as new evidence after a forget.
  await tx.execute(
    sql`delete from learning_candidates where profile_id=${p} and (source_id in (select run_id from memory_evidence where profile_id=${p} and key=${key}) or position(lower(${key}) in lower(detail))>0)`,
  );
  await tx.execute(
    sql`delete from learning_review_items i using runs r where r.id=i.review_id and r.profile_id=${p} and (i.item=${`memory:${key}`} or i.outcome is null)`,
  );
  await tx.execute(
    sql`delete from learning_changes c using runs r where r.id=c.review_id and r.profile_id=${p} and c.kind='memory' and c.name=${key}`,
  );
  await tx.execute(
    sql`update learning_experiences set outcome='suppressed' where profile_id=${p} and outcome is null and id in (select run_id from memory_evidence where profile_id=${p} and key=${key})`,
  );
}

export async function authorizeEvidence(
  tx: Queryable,
  p: string,
  review: string | undefined,
  source: string | undefined,
  key: string,
  content: string,
  change?: string,
) {
  if (!review || !source)
    throw new GatewayError(400, 'Cite the original sourceRunId for each learned change');
  const [valid] = await rows<{ owner: boolean; old: boolean }>(
    tx,
    sql`select
 (s.channel='gateway' and r.call is null and r.subagent is null or exists(select 1 from contacts c where c.profile_id=${p} and c.session_id=s.id and c.is_owner)) as owner,
 exists(select 1 from memory_suppressions f where f.profile_id=${p} and f.forgotten_at>=r.created_at and f.fingerprint in (${fingerprint(key)},${fingerprint(content)})) as old
 from learning_review_items i join runs r on r.id=i.source_id join sessions s on s.id=r.session_id
 where i.review_id=${review} and i.read_at is not null and i.outcome is null and i.source_id=${source} and r.profile_id=${p} and s.channel<>'learning'
 and i.item='run:'||r.id and i.generation is null`,
  );
  if (!valid || valid.old)
    throw new GatewayError(409, 'Use only active, fully read original evidence for this review');
  if (!valid.owner && (change === 'correction' || change === 'confirm'))
    throw new GatewayError(403, 'Only an owner can confirm or correct a fact in Learning');
  return valid.owner;
}
