import type { ActivityDay, Checkpoint, Profile, Run, RunProgress } from '@jian/contracts';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { type Kept, keptSchema } from '../context/survivors.js';
import { storedProfileRecordSchema } from '../profiles/repository.js';
import type { Queryable } from '../storage/database.js';
import { checkpoints, profileRevisions, runs } from '../storage/schema.js';
import type { RunAction } from './action.js';

type RunRow = typeof runs.$inferSelect;
type CheckpointRow = typeof checkpoints.$inferSelect;

/** Queued and running hold the session and count against the profile's cap; nothing else does. */
const activeStatuses: Run['status'][] = ['queued', 'running'];

/** What the agent lists as under way, including mid-run questions parked on the owner. */
const openStatuses: Run['status'][] = ['queued', 'running', 'waiting'];

/** Terminal subagents still waiting for an atomic handoff to their principal. */
export async function listUnreportedSubagents(db: Queryable, limit: number) {
  return db
    .select({ id: runs.id, profileId: runs.profileId })
    .from(runs)
    .where(
      and(
        isNotNull(runs.subagent),
        isNull(runs.subagentReportedAt),
        inArray(runs.status, ['completed', 'failed', 'interrupted', 'cancelled']),
      ),
    )
    .orderBy(asc(runs.updatedAt))
    .limit(limit);
}

/**
 * Whether a subagent started in this conversation has a report still to hand over, so its
 * handoff will start the conversation's next turn. A cancelled principal's workers are left
 * out: their reports are dropped, not delivered, and would never wake anything.
 */
export async function awaitsSubagentReport(db: Queryable, profileId: string, sessionId: string) {
  const principals = db
    .select({ id: sql<string>`${runs.id}::text`.as('principal_id') })
    .from(runs)
    .where(
      and(
        eq(runs.profileId, profileId),
        eq(runs.sessionId, sessionId),
        isNull(runs.subagent),
        ne(runs.status, 'cancelled'),
      ),
    );
  const [pending] = await db
    .select({ id: runs.id })
    .from(runs)
    .where(
      and(
        eq(runs.profileId, profileId),
        isNotNull(runs.subagent),
        isNull(runs.subagentReportedAt),
        inArray(sql`${runs.subagent}->>'parentRunId'`, principals),
      ),
    )
    .limit(1);
  return Boolean(pending);
}

/**
 * A run keeps the profile version it froze, and the document itself lives once in the revision
 * it came from. Reading puts the two back together, so `Run.profile` still carries the profile
 * exactly as the run saw it and no consumer learns that it is now a reference.
 */
function toRun(row: RunRow, document: Profile): Run {
  return {
    id: row.id,
    profileId: row.profileId,
    sessionId: row.sessionId,
    ...(row.subagent ? { subagent: row.subagent } : {}),
    requestKey: row.requestKey,
    input: row.input,
    status: row.status,
    profile: storedProfileRecordSchema.parse(document),
    ...(row.output === null ? {} : { output: row.output }),
    ...(row.error === null ? {} : { error: row.error }),
    ...(row.usage ? { usage: row.usage } : {}),
    ...(row.continuationOf ? { continuationOf: row.continuationOf } : {}),
    ...(row.model ? { model: row.model } : {}),
    ...(row.modelSelection ? { modelSelection: row.modelSelection } : {}),
    ...(row.contextPolicy ? { contextPolicy: row.contextPolicy } : {}),
    ...(row.call ? { call: row.call } : {}),
    ...(row.group ? { group: row.group } : {}),
    ...(row.progress ? { progress: row.progress } : {}),
    ...(row.commentary?.length ? { commentary: row.commentary } : {}),
    ...(row.relayTo ? { relayTo: row.relayTo } : {}),
    ...(row.question ? { question: row.question } : {}),
    ...(row.approval ? { approval: row.approval } : {}),
    ...(row.leaseOwner === null ? {} : { leaseOwner: row.leaseOwner }),
    ...(row.leaseUntil === null ? {} : { leaseUntil: row.leaseUntil }),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Writing stores the version and never the document: the revision already holds it. */
function toRow(run: Run): typeof runs.$inferInsert {
  return {
    id: run.id,
    profileId: run.profileId,
    sessionId: run.sessionId,
    subagent: run.subagent ?? null,
    profileVersion: run.profile.version,
    requestKey: run.requestKey,
    input: run.input,
    status: run.status,
    output: run.output ?? null,
    error: run.error ?? null,
    usage: run.usage ?? null,
    continuationOf: run.continuationOf ?? null,
    model: run.model ?? null,
    modelSelection: run.modelSelection ?? null,
    contextPolicy: run.contextPolicy ?? null,
    call: run.call ?? null,
    group: run.group ?? null,
    progress: run.progress ?? null,
    commentary: run.commentary ?? null,
    relayTo: run.relayTo ?? null,
    question: run.question ?? null,
    approval: run.approval ?? null,
    leaseOwner: run.leaseOwner ?? null,
    leaseUntil: run.leaseUntil ?? null,
    createdAt: new Date(run.createdAt),
    updatedAt: new Date(run.updatedAt),
  };
}

/** The join that hydrates `profile`. Every read that returns a `Run` starts here. */
function hydrated(db: Queryable) {
  return db
    .select({ run: runs, document: profileRevisions.document })
    .from(runs)
    .innerJoin(
      profileRevisions,
      and(
        eq(profileRevisions.profileId, runs.profileId),
        eq(profileRevisions.version, runs.profileVersion),
      ),
    );
}

export async function findRun(
  db: Queryable,
  profileId: string,
  runId: string,
): Promise<Run | null> {
  const [row] = await hydrated(db)
    .where(and(eq(runs.id, runId), eq(runs.profileId, profileId)))
    .limit(1);

  return row ? toRun(row.run, row.document) : null;
}

/** The first run stored under a request key, which the unique index guarantees is the only one. */
export async function findRunByRequestKey(
  db: Queryable,
  profileId: string,
  sessionId: string,
  requestKey: string,
): Promise<Run | null> {
  const [row] = await hydrated(db)
    .where(
      and(
        eq(runs.profileId, profileId),
        eq(runs.sessionId, sessionId),
        eq(runs.requestKey, requestKey),
      ),
    )
    .limit(1);

  return row ? toRun(row.run, row.document) : null;
}

/**
 * Stores the run unless its request key is already taken, in which case the run that took it
 * comes back. The read before this one is the happy path; this is the same answer under a race
 * the profile lock did not cover, and it leaves the caller's transaction usable.
 */
export async function insertRun(db: Queryable, run: Run): Promise<Run | null> {
  const inserted = await db
    .insert(runs)
    .values(toRow(run))
    .onConflictDoNothing({ target: [runs.profileId, runs.sessionId, runs.requestKey] })
    .returning({ id: runs.id });

  if (inserted.length > 0) {
    return null;
  }

  return findRunByRequestKey(db, run.profileId, run.sessionId, run.requestKey);
}

export async function updateRun(db: Queryable, run: Run): Promise<void> {
  await db.update(runs).set(toRow(run)).where(eq(runs.id, run.id));
}

/** The action a run holds, complete. Kept out of `Run` so no read of a run can serve it. */
export async function readRunAction(db: Queryable, runId: string): Promise<RunAction | null> {
  const [row] = await db.select({ action: runs.action }).from(runs).where(eq(runs.id, runId));

  return row?.action ?? null;
}

export async function writeRunAction(
  db: Queryable,
  runId: string,
  action: RunAction | null,
): Promise<void> {
  await db.update(runs).set({ action }).where(eq(runs.id, runId));
}

/**
 * Appends what the person said while the run was already going. Read and write both happen
 * under the profile lock the caller holds, so two messages arriving together keep both.
 */
export async function appendSteer(
  db: Queryable,
  runId: string,
  text: string,
): Promise<string | null> {
  const [current] = await db
    .select({ steer: runs.steer })
    .from(runs)
    .where(and(eq(runs.id, runId), inArray(runs.status, activeStatuses)))
    .limit(1);

  if (!current) {
    return null;
  }

  const steer = current.steer ? `${current.steer}\n\n${text}` : text;

  await db.update(runs).set({ steer }).where(eq(runs.id, runId));

  return steer;
}

/**
 * What was steered into a run that has ended, taken and cleared. Only a finished run: while one
 * is going, `takeSteer` is how its steps read it.
 */
export async function takeLeftoverSteer(db: Queryable, runId: string): Promise<string | null> {
  const [current] = await db
    .select({ steer: runs.steer })
    .from(runs)
    .where(and(eq(runs.id, runId), notInArray(runs.status, activeStatuses), isNotNull(runs.steer)))
    .limit(1);

  if (!current?.steer) return null;

  await db.update(runs).set({ steer: null }).where(eq(runs.id, runId));

  return current.steer;
}

/** Takes what is waiting and leaves the slot empty, so a step reads each message once. */
export async function takeSteer(
  db: Queryable,
  runId: string,
  owner: string,
): Promise<string | null> {
  const [current] = await db
    .select({ steer: runs.steer })
    .from(runs)
    .where(and(eq(runs.id, runId), eq(runs.leaseOwner, owner), isNotNull(runs.steer)))
    .limit(1);

  if (!current?.steer) {
    return null;
  }

  // Cleared only if it still holds exactly what was read. A message that landed in between
  // fails this and stays for the next step, which is the side to err on.
  await db
    .update(runs)
    .set({ steer: null })
    .where(and(eq(runs.id, runId), eq(runs.steer, current.steer)));

  return current.steer;
}

/**
 * Appends one thing the agent said on its way to a tool. Read and write under the caller's
 * profile lock, with the lease as the ownership check, so a worker that lost the run cannot
 * put words in the mouth of the one that took it over.
 */
export async function appendCommentary(
  db: Queryable,
  runId: string,
  owner: string,
  text: string,
): Promise<void> {
  const [current] = await db
    .select({ commentary: runs.commentary })
    .from(runs)
    .where(and(eq(runs.id, runId), eq(runs.leaseOwner, owner), eq(runs.status, 'running')))
    .limit(1);

  if (!current) {
    return;
  }

  await db
    .update(runs)
    .set({ commentary: [...(current.commentary ?? []), text].slice(-20) })
    .where(eq(runs.id, runId));
}

/**
 * One column, no read and no lock: progress is overwritten several times a second and owns
 * nothing else on the row. The lease predicate is the ownership check — a worker that lost the
 * run updates zero rows instead of overwriting the state of the one that took it over.
 */
export async function writeProgress(
  db: Queryable,
  runId: string,
  owner: string,
  progress: RunProgress | null,
): Promise<void> {
  await db.execute(sql`
    with changed as (
      update ${runs}
      set ${sql.raw('progress')} = ${progress ? sql`${JSON.stringify(progress)}::jsonb` : sql`null`}
      where ${runs.id} = ${runId}
        and ${runs.leaseOwner} = ${owner}
        and ${runs.status} = 'running'
      returning ${runs.profileId}
    )
    select pg_notify('jian_events', ${sql.raw('profile_id')}::text) from changed
  `);
}

/**
 * Tells queued runs that every slot of the worker is held, as their progress, so a panel says
 * why nothing has started. Only rows still queued: a run that took a slot meanwhile is left as
 * its claim wrote it. A row already saying the same is not written again, so a full queue read
 * every two seconds wakes no stream until the count changes.
 */
export async function writeQueued(
  db: Queryable,
  runIds: string[],
  queued: NonNullable<RunProgress['queued']>,
  now: string,
): Promise<void> {
  if (!runIds.length) return;
  const progress: RunProgress = { phase: 'thinking', text: '', steps: 0, queued, updatedAt: now };

  await db.execute(sql`
    with changed as (
      update ${runs}
      set ${sql.raw('progress')} = ${JSON.stringify(progress)}::jsonb
      where ${inArray(runs.id, runIds)}
        and ${runs.status} = 'queued'
        and (${runs.progress} -> 'queued') is distinct from ${JSON.stringify(queued)}::jsonb
      returning ${runs.profileId}
    )
    select pg_notify('jian_events', ${sql.raw('profile_id')}::text) from changed
  `);
}

/** A session admits one run at a time, and `runs_activity` answers without reading the rest. */
export async function findActiveSessionRun(
  db: Queryable,
  profileId: string,
  sessionId: string,
): Promise<Run | null> {
  const [row] = await hydrated(db)
    .where(
      and(
        eq(runs.profileId, profileId),
        eq(runs.sessionId, sessionId),
        inArray(runs.status, activeStatuses),
      ),
    )
    .orderBy(desc(runs.createdAt))
    .limit(1);

  return row ? toRun(row.run, row.document) : null;
}

/** A parked mid-run question holds the session until the owner answers. */
export async function findWaitingSessionRun(
  db: Queryable,
  profileId: string,
  sessionId: string,
): Promise<Run | null> {
  const [row] = await hydrated(db)
    .where(
      and(eq(runs.profileId, profileId), eq(runs.sessionId, sessionId), eq(runs.status, 'waiting')),
    )
    .orderBy(desc(runs.createdAt))
    .limit(1);

  return row ? toRun(row.run, row.document) : null;
}

/** What the profile owes work on right now; the cap is a count, not a page of rows. */
export async function countActiveRuns(db: Queryable, profileId: string): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(runs)
    .where(and(eq(runs.profileId, profileId), inArray(runs.status, activeStatuses)));

  return row?.total ?? 0;
}

export async function listActiveRuns(
  db: Queryable,
  profileId: string,
  limit: number,
): Promise<Run[]> {
  const rows = await hydrated(db)
    .where(and(eq(runs.profileId, profileId), inArray(runs.status, openStatuses)))
    .orderBy(asc(runs.createdAt))
    .limit(limit);

  return rows.map((row) => toRun(row.run, row.document));
}

/**
 * The last runs of a profile, whatever became of them. `listActiveRuns` answers what is in
 * flight; this answers what has been done, which is what a reader of the panel is looking at.
 */
export async function listRecentRuns(
  db: Queryable,
  profileId: string,
  limit: number,
): Promise<Run[]> {
  const rows = await hydrated(db)
    .where(eq(runs.profileId, profileId))
    .orderBy(desc(runs.createdAt))
    .limit(limit);

  return rows.map((row) => toRun(row.run, row.document));
}

/**
 * One row per day this profile ran anything, for the last `days` days. Counted in SQL because
 * a year of runs is far more than any page the panel would otherwise have to read.
 */
export async function countRunsByDay(
  db: Queryable,
  profileId: string,
  days: number,
  zone = 'UTC',
): Promise<ActivityDay[]> {
  const rows = await db
    .select({
      day: sql<string>`to_char(${runs.createdAt} at time zone ${zone}, 'YYYY-MM-DD')`.as('day'),
      total: count(),
      // A run that never reached the model carries no usage at all, so the sum is coalesced
      // rather than left null, and comes back as text from the driver.
      tokens: sql<string>`coalesce(sum(
        coalesce((${runs.usage} ->> 'inputTokens')::bigint, 0)
        + coalesce((${runs.usage} ->> 'outputTokens')::bigint, 0)
      ), 0)`.as('tokens'),
    })
    .from(runs)
    .where(
      and(
        eq(runs.profileId, profileId),
        gte(runs.createdAt, sql`now() - make_interval(days => ${days})`),
      ),
    )
    .groupBy(sql`1`)
    .orderBy(sql`1`);

  return rows.map((row) => ({ day: row.day, runs: row.total, tokens: Number(row.tokens) }));
}

/** Addresses a late answer to the conversation that asked, or clears that address. */
export async function setRelayTo(
  db: Queryable,
  runId: string,
  sessionId: string | null,
): Promise<void> {
  await db.update(runs).set({ relayTo: sessionId }).where(eq(runs.id, runId));
}

/** Dispatch and recovery need the address of a run, not the run: no revision is joined. */
export type RunAddress = { id: string; profileId: string };

export async function listQueuedRuns(db: Queryable, limit: number): Promise<RunAddress[]> {
  return db
    .select({ id: runs.id, profileId: runs.profileId })
    .from(runs)
    .where(eq(runs.status, 'queued'))
    .orderBy(sql`${runs.requestKey} like 'learn:%'`, asc(runs.createdAt))
    .limit(limit);
}

/**
 * Running rows whose lease has already run out, across every profile — the partial index
 * `runs_running` is why this stays a lookup rather than a sweep of the table. A running row
 * without a lease at all is owned by nobody, so it is expired too.
 */
export async function listExpiredRuns(
  db: Queryable,
  now: number,
  limit: number,
): Promise<RunAddress[]> {
  return db
    .select({ id: runs.id, profileId: runs.profileId })
    .from(runs)
    .where(and(eq(runs.status, 'running'), or(isNull(runs.leaseUntil), lte(runs.leaseUntil, now))))
    .orderBy(asc(runs.createdAt))
    .limit(limit);
}

function toCheckpoint(row: CheckpointRow): Checkpoint {
  return {
    id: row.id,
    profileId: row.profileId,
    runId: row.runId,
    data: row.data,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function insertCheckpoint(db: Queryable, checkpoint: Checkpoint): Promise<void> {
  await db.insert(checkpoints).values({
    id: checkpoint.id,
    profileId: checkpoint.profileId,
    runId: checkpoint.runId,
    data: checkpoint.data,
    createdAt: new Date(checkpoint.createdAt),
  });
}

export async function listCheckpoints(
  db: Queryable,
  profileId: string,
  runId: string,
  limit: number,
): Promise<Checkpoint[]> {
  const rows = await db
    .select()
    .from(checkpoints)
    .where(and(eq(checkpoints.profileId, profileId), eq(checkpoints.runId, runId)))
    .orderBy(desc(checkpoints.createdAt))
    .limit(limit);

  return rows.map(toCheckpoint);
}

/**
 * Tool evidence for turns still present in a session's uncompact history. Everything of a step
 * the history never tells stays in the database: the prompt's breakdown, its usage and what a
 * compaction kept.
 */
export async function listContextToolCheckpoints(
  db: Queryable,
  profileId: string,
  runIds: string[],
): Promise<Array<{ runId: string; createdAt: Date; data: unknown }>> {
  if (!runIds.length) return [];
  return db
    .select({
      runId: checkpoints.runId,
      createdAt: checkpoints.createdAt,
      data: sql<unknown>`${checkpoints.data} - array['prompt', 'usage', 'kept', 'finishReason']`,
    })
    .from(checkpoints)
    .where(
      and(
        eq(checkpoints.profileId, profileId),
        inArray(checkpoints.runId, runIds),
        inArray(sql<string>`${checkpoints.data}->>'phase'`, [
          'tool-started',
          'step-completed',
          'tool-failed',
          'tool-refused',
          'tool-uncertain',
          'context-compacted',
        ]),
      ),
    )
    .orderBy(asc(checkpoints.createdAt), asc(checkpoints.id));
}

/**
 * What each run's checkpoints take on disk, in bytes, compressed as stored. Read from the column
 * header, so sizing a long conversation does not decompress the results it is sizing.
 */
export async function checkpointSizes(
  db: Queryable,
  profileId: string,
  runIds: string[],
): Promise<Map<string, number>> {
  if (!runIds.length) return new Map();
  const rows = await db
    .select({
      runId: checkpoints.runId,
      bytes: sql<string>`sum(pg_column_size(${checkpoints.data}))`,
    })
    .from(checkpoints)
    .where(and(eq(checkpoints.profileId, profileId), inArray(checkpoints.runId, runIds)))
    .groupBy(checkpoints.runId);

  return new Map(rows.map((row) => [row.runId, Number(row.bytes)]));
}

/**
 * What a tool call of this conversation returned, whole, as its run recorded it; undefined for a
 * call of another conversation or profile, which is not found rather than read.
 */
export async function recordedToolResult(
  db: Queryable,
  profileId: string,
  sessionId: string,
  toolCallId: string,
): Promise<unknown> {
  const result = await db.execute(sql`
    select coalesce(
      (
        select item->'result' from jsonb_array_elements(
          case when jsonb_typeof(${checkpoints.data}->'tools') = 'array'
          then ${checkpoints.data}->'tools' else '[]'::jsonb end
        ) as item
        where item->>'toolCallId' = ${toolCallId}
        limit 1
      ),
      case when ${checkpoints.data}->>'toolCallId' = ${toolCallId}
        then ${checkpoints.data}->'result' end
    ) as result
    from ${checkpoints}
    join ${runs} on ${runs.id} = ${checkpoints.runId}
    where ${checkpoints.profileId} = ${profileId}
      and ${runs.sessionId} = ${sessionId}
      and ${checkpoints.data}->>'phase' in (
        'step-completed', 'tool-completed', 'tool-failed', 'tool-uncertain', 'tool-refused'
      )
    order by ${checkpoints.createdAt} desc
  `);
  // Both drivers, node-postgres and PGlite, answer a raw query with its rows under `rows`.
  const { rows } = result as unknown as { rows: { result: unknown }[] };
  return rows.find((row) => row.result !== null && row.result !== undefined)?.result;
}

/**
 * What the compaction that wrote this session's summary kept beside it, as it stored it on its
 * checkpoint: the only place it is read back from, never the summary's text, which the model or
 * a kept file could have written to look like it. Undefined when nothing was kept, or when the
 * summary is not one a compaction of this session wrote.
 */
export async function keptBeside(
  db: Queryable,
  profileId: string,
  sessionId: string,
  summary: string,
): Promise<Kept | undefined> {
  const [row] = await db
    .select({ kept: sql<unknown>`${checkpoints.data}->'kept'` })
    .from(checkpoints)
    .innerJoin(runs, eq(runs.id, checkpoints.runId))
    .where(
      and(
        eq(checkpoints.profileId, profileId),
        eq(runs.profileId, profileId),
        eq(runs.sessionId, sessionId),
        sql`${checkpoints.data}->>'phase' = 'context-compacted'`,
        sql`${checkpoints.data}->>'summary' = ${summary}`,
      ),
    )
    .orderBy(desc(checkpoints.createdAt))
    .limit(1);
  const parsed = keptSchema.safeParse(row?.kept);
  return parsed.success ? parsed.data : undefined;
}
