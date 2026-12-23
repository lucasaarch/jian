import type { Memory } from '@jian/contracts';
import { sql } from 'drizzle-orm';
import type { Queryable } from '../storage/database.js';
import { rows, values } from './graph.js';

export type Signal = { evidence: number; useful: number; freshness: number; confidence: number };
export async function memorySignals(db: Queryable, p: string, nodes: Memory[], now: number) {
  const result = new Map<string, Signal>();
  if (!nodes.length) return result;
  const stats = await rows<{ key: string; evidence: number; useful: number; direct: boolean }>(
    db,
    sql`
 select m.key,
 (select count(distinct e.session_id)::int from memory_evidence e join sessions s on s.id=e.session_id
 where e.profile_id=m.profile_id and e.key=m.key and e.version=m.version and s.channel not in ('learning','agent','task')) evidence,
 exists(select 1 from memory_evidence e where e.profile_id=m.profile_id and e.key=m.key and e.version=m.version and e.origin='owner') direct,
 (select count(distinct r.session_id)::int from memory_recalls c join runs r on r.id=c.run_id join sessions s on s.id=r.session_id
 where c.profile_id=m.profile_id and c.key=m.key and c.version=m.version and c.useful and s.channel<>'learning') useful
 from memories m where m.profile_id=${p} and m.key=any(${values(nodes.map((n) => n.key))})`,
  );
  const byKey = new Map(stats.map((s) => [s.key, s]));
  for (const node of nodes) {
    const s = byKey.get(node.key);
    if (!s) continue;
    const days = Math.max(0, now - Date.parse(node.validFrom ?? node.updatedAt)) / 86400000;
    // Historical events stay true. Commitments and preferences may need a fresh check.
    const horizon =
      node.kind === 'commitment'
        ? 30
        : node.kind === 'preference' || node.kind === 'project'
          ? 180
          : Infinity;
    const freshness = 1 / (1 + days / horizon);
    const confidence = s.direct ? 1 : Math.min(1, 0.55 + 0.15 * s.evidence);
    result.set(node.key, { evidence: s.evidence, useful: s.useful, freshness, confidence });
  }
  return result;
}

// Bounded tie breakers preserve lexical relevance. A recall without feedback has no utility.
export function signalWeight(signal?: Signal) {
  return signal
    ? 1 +
        0.15 * (signal.confidence - 0.7) +
        0.025 * Math.min(4, signal.useful) -
        0.15 * (1 - signal.freshness)
    : 1;
}
