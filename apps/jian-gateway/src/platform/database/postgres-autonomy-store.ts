import { and, desc, eq, gt, isNotNull, isNull, sql } from 'drizzle-orm';
import {
  type ApprovalDecision,
  AutonomyConflictError,
  AutonomyNotFoundError,
  type AutonomyStore,
  type Control,
  type ControlAction,
  type ControlRequest,
  type ControlSteering,
  type ControlWorker,
  channelModelSchema,
  type Objective,
  type ObjectiveChange,
  type Scope,
  type TurnScope,
} from '#gateway/core/autonomy/store.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { providers, type RunAutonomy, runs, sessions } from '#gateway/platform/database/schema.js';

type Transaction = Parameters<Parameters<LegacyJianDatabase['transaction']>[0]>[0];
type ConversationControl = Pick<
  typeof sessions.$inferSelect,
  'objective' | 'protection' | 'origin' | 'model'
>;
type LiveRun = { id: string; attemptId: string; state: RunAutonomy };
const leaseMs = 180_000;
const maxContinuations = 25;
const databaseClockMs = sql<number>`floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint`;

function conversationScope(scope: Scope) {
  return and(
    eq(sessions.tenantId, scope.tenantId),
    eq(sessions.profileId, scope.agentId),
    eq(sessions.id, scope.conversationId),
    eq(sessions.channel, 'llm'),
  );
}

function runScope(scope: Scope) {
  return and(
    eq(runs.tenantId, scope.tenantId),
    eq(runs.profileId, scope.agentId),
    eq(runs.sessionId, scope.conversationId),
  );
}

function currentLease() {
  return and(
    eq(runs.status, 'running'),
    gt(runs.leaseUntil, databaseClockMs),
    isNotNull(runs.leaseOwner),
  );
}

async function lockConversation(tx: Transaction, scope: Scope): Promise<ConversationControl> {
  const [session] = await tx
    .select({
      protection: sessions.protection,
      objective: sessions.objective,
      origin: sessions.origin,
      model: sessions.model,
    })
    .from(sessions)
    .where(conversationScope(scope))
    .for('update');
  if (!session) throw new AutonomyNotFoundError();
  return session;
}

async function lockRun(tx: Transaction, scope: Scope, turn?: TurnScope): Promise<LiveRun | null> {
  const [run] = await tx
    .select({ id: runs.id, attemptId: runs.leaseOwner, state: runs.autonomy })
    .from(runs)
    .where(
      and(
        runScope(scope),
        currentLease(),
        turn ? eq(runs.id, turn.runId) : undefined,
        turn ? eq(runs.leaseOwner, turn.attemptId) : undefined,
      ),
    )
    .orderBy(desc(runs.createdAt))
    .limit(1)
    .for('update');
  if (!run?.attemptId) return null;

  // A query can wait for the lock past the lease deadline.
  const [deadline] = await tx
    .select({ live: sql<boolean>`${runs.leaseUntil} > ${databaseClockMs}` })
    .from(runs)
    .where(and(runScope(scope), eq(runs.id, run.id)));
  if (!deadline?.live) return null;
  return {
    id: run.id,
    attemptId: run.attemptId,
    state: run.state ?? { requests: [], workers: [], steering: [] },
  };
}

function pendingSteering(state: RunAutonomy): ControlSteering[] {
  return state.steering.filter(({ consumed }) => !consumed).map(({ id, text }) => ({ id, text }));
}

function saveDelivery(state: RunAutonomy, consumedIds: readonly string[]): boolean {
  const consumed = new Set(consumedIds);
  let changed = false;
  for (const entry of state.steering) {
    if (!entry.consumed && consumed.has(entry.id)) {
      entry.consumed = true;
      changed = true;
    }
  }
  return changed;
}

function activeWorker(state: RunAutonomy, workerId: string | undefined): boolean {
  return (
    workerId === undefined ||
    state.workers.some(({ id, status }) => id === workerId && status === 'running')
  );
}

function control(session: ConversationControl, run: LiveRun | null): Control {
  return {
    protection: session.protection,
    objective: session.objective,
    ...(session.origin === 'channel' &&
      session.model && { channelModel: channelModelSchema.safeParse(session.model).data }),
    runId: run?.id ?? null,
    requests:
      run?.state.requests
        .filter(({ answer, workerId }) => answer === undefined && activeWorker(run.state, workerId))
        .map(({ answer: _answer, ...request }) => request) ?? [],
    workers: run?.state.workers ?? [],
    steering: run ? pendingSteering(run.state) : [],
  };
}

async function ownerControl(
  tx: Transaction,
  scope: Scope,
  session: ConversationControl,
  run: LiveRun | null,
) {
  const state = control(session, run);
  if (run) return state;
  // Keep the last reports inspectable after completion, without reopening its requests.
  const [last] = await tx
    .select({
      workers: sql<ControlWorker[] | null>`${runs.autonomy}->'workers'`,
      status: runs.status,
    })
    .from(runs)
    .where(runScope(scope))
    .orderBy(desc(runs.createdAt), desc(runs.id))
    .limit(1);
  if (last?.status === 'completed' && last.workers)
    state.workers = last.workers.filter((w) => w.status !== 'running');
  return state;
}

async function saveRun(tx: Transaction, scope: Scope, run: LiveRun): Promise<void> {
  const [saved] = await tx
    .update(runs)
    .set({ autonomy: run.state })
    .where(
      and(runScope(scope), eq(runs.id, run.id), eq(runs.leaseOwner, run.attemptId), currentLease()),
    )
    .returning({ id: runs.id });
  if (!saved) throw new AutonomyConflictError();
}

function setObjective(previous: Objective | null, action: ObjectiveChange): Objective {
  const text = action.status === 'active' ? action.text : previous?.text;
  if (!text) throw new AutonomyConflictError('Set an objective before changing its status.');
  const changed =
    previous?.text !== text || (action.status === 'active' && previous?.status !== 'active');
  return {
    text,
    status: action.status,
    ...(action.status === 'active' ? {} : { note: action.note }),
    continuations: changed ? 0 : (previous?.continuations ?? 0),
  };
}

function resolveRequest(
  state: RunAutonomy,
  action: Extract<ControlAction, { action: 'answer' | 'approve' }>,
): boolean {
  const kind = action.action === 'answer' ? 'question' : 'approval';
  const request = state.requests.find(({ id }) => id === action.id);
  if (!request || request.kind !== kind || !activeWorker(state, request.workerId))
    throw new AutonomyConflictError();
  const answer =
    action.action === 'answer' ? action.answer : action.approved ? 'approved' : 'denied';
  if (request.answer === answer) return false;
  if (request.answer !== undefined)
    throw new AutonomyConflictError('The request was already answered.');
  request.answer = answer;
  return true;
}

function updateRun(
  run: LiveRun,
  action: Exclude<ControlAction, { action: 'protection' | 'channel-model' }>,
): boolean {
  if (action.action === 'answer' || action.action === 'approve')
    return resolveRequest(run.state, action);
  if (action.action === 'cancel-worker') {
    const worker = run.state.workers.find(({ id }) => id === action.id);
    if (worker?.status === 'cancelled') return false;
    if (worker?.status !== 'running') throw new AutonomyConflictError();
    worker.status = 'cancelled';
    return true;
  }

  if (action.runId !== run.id) throw new AutonomyConflictError();
  const existing = run.state.steering.find(({ id }) => id === action.id);
  if (existing?.text === action.text) return false;
  if (existing || run.state.sealedAttempt === run.attemptId || run.state.steering.length >= 64)
    throw new AutonomyConflictError('This run cannot accept this steering message.');
  run.state.steering.push({ id: action.id, text: action.text });
  return true;
}

export class PostgresAutonomyStore implements AutonomyStore {
  private readonly db: LegacyJianDatabase;

  constructor({ database }: { database: { db: LegacyJianDatabase } }) {
    this.db = database.db;
  }

  async read(scope: Scope): Promise<Control> {
    return this.db.transaction(async (tx) => {
      const session = await lockConversation(tx, scope);
      return ownerControl(tx, scope, session, await lockRun(tx, scope));
    });
  }

  async readTurn(scope: TurnScope): Promise<Control> {
    return this.db.transaction(async (tx) => {
      const session = await lockConversation(tx, scope);
      const run = await lockRun(tx, scope, scope);
      if (!run) throw new AutonomyConflictError();
      return control(session, run);
    });
  }

  async update(scope: Scope, action: ControlAction): Promise<Control> {
    return this.db.transaction(async (tx) => {
      const session = await lockConversation(tx, scope);
      const run = await lockRun(tx, scope);
      if (action.action === 'channel-model') {
        if (session.origin !== 'channel' || run)
          throw new AutonomyConflictError('Choose a model on an idle channel conversation.');
        const { model } = action;
        if (model) {
          const [account] = await tx
            .select({ id: providers.id })
            .from(providers)
            .where(
              and(
                eq(providers.tenantId, scope.tenantId),
                eq(providers.id, model.accountId),
                eq(providers.kind, model.provider),
                eq(providers.active, true),
                isNull(providers.revokedAt),
              ),
            );
          if (!account) throw new AutonomyConflictError('Select an active model account.');
        }
        await tx.update(sessions).set({ model }).where(conversationScope(scope));
        return ownerControl(tx, scope, { ...session, model }, run);
      }
      if (action.action === 'protection') {
        const changes = { protection: action.mode };
        await tx.update(sessions).set(changes).where(conversationScope(scope));
        return ownerControl(tx, scope, { ...session, ...changes }, run);
      }
      if (!run) throw new AutonomyConflictError();
      if (updateRun(run, action)) await saveRun(tx, scope, run);
      return control(session, run);
    });
  }

  async setRunObjective(
    scope: TurnScope,
    action: ObjectiveChange,
    expected: Objective | null,
  ): Promise<Objective> {
    return this.db.transaction(async (tx) => {
      const { objective } = await lockConversation(tx, scope);
      if (!(await lockRun(tx, scope, scope))) throw new AutonomyConflictError();
      if (
        objective?.text !== expected?.text ||
        objective?.status !== expected?.status ||
        objective?.note !== expected?.note ||
        objective?.continuations !== expected?.continuations
      ) {
        throw new AutonomyConflictError('The objective has changed. Read it before updating it.');
      }
      const next = setObjective(objective, action);
      await tx.update(sessions).set({ objective: next }).where(conversationScope(scope));
      return next;
    });
  }

  async continueObjective(scope: TurnScope): Promise<string | null> {
    return this.db.transaction(async (tx) => {
      const { objective } = await lockConversation(tx, scope);
      if (!(await lockRun(tx, scope, scope))) throw new AutonomyConflictError();
      if (objective?.status !== 'active') return null;
      const next: Objective =
        objective.continuations >= maxContinuations
          ? {
              ...objective,
              status: 'blocked',
              note: 'The objective reached its continuation limit.',
            }
          : { ...objective, continuations: objective.continuations + 1 };
      await tx.update(sessions).set({ objective: next }).where(conversationScope(scope));
      return next.status === 'active' ? next.text : null;
    });
  }

  async steer(scope: TurnScope, consumedIds: readonly string[]): Promise<ControlSteering[]> {
    return this.withRun(scope, async (tx, run) => {
      if (saveDelivery(run.state, consumedIds)) await saveRun(tx, scope, run);
      return pendingSteering(run.state);
    });
  }

  async seal(scope: TurnScope, consumedIds: readonly string[]): Promise<boolean> {
    return this.withRun(scope, async (tx, run) => {
      let changed = saveDelivery(run.state, consumedIds);
      const ready = pendingSteering(run.state).length === 0;
      if (ready && run.state.sealedAttempt !== scope.attemptId) {
        run.state.sealedAttempt = scope.attemptId;
        changed = true;
      }
      if (changed) await saveRun(tx, scope, run);
      return ready;
    });
  }

  async approvalDecision(scope: TurnScope, id: string): Promise<ApprovalDecision | null> {
    return this.withRun(scope, async (_tx, run) => {
      const request = run.state.requests.find(
        (entry) => entry.id === id && entry.kind === 'approval',
      );
      if (!request) return null;
      if (!activeWorker(run.state, request.workerId)) throw new AutonomyConflictError();
      if (request.answer === undefined) return 'pending';
      return request.answer === 'approved' ? 'approved' : 'denied';
    });
  }

  async request(scope: TurnScope, request: ControlRequest): Promise<string | null> {
    return this.withRun(scope, async (tx, run) => {
      if (!activeWorker(run.state, request.workerId)) throw new AutonomyConflictError();
      const known = run.state.requests.find(({ id }) => id === request.id);
      if (known) {
        if (
          known.kind !== request.kind ||
          known.prompt !== request.prompt ||
          known.workerId !== request.workerId ||
          JSON.stringify(known.options) !== JSON.stringify(request.options)
        ) {
          throw new AutonomyConflictError();
        }
        if (known.answer !== undefined) return known.answer;
      }
      if (!known) {
        if (run.state.requests.length >= 128)
          throw new AutonomyConflictError('This run cannot add another request.');
        run.state.requests.push(request);
        await saveRun(tx, scope, run);
      }
      return null;
    });
  }

  async worker(scope: TurnScope, worker: ControlWorker): Promise<ControlWorker> {
    return this.withRun(scope, async (tx, run) => {
      const index = run.state.workers.findIndex(({ id }) => id === worker.id);
      const known = run.state.workers[index];
      if (known) {
        if (known.brief !== worker.brief) throw new AutonomyConflictError();
        if (known.status !== 'running' || worker.status === 'running') return known;
        run.state.workers[index] = worker;
      } else {
        if (run.state.workers.length >= 32)
          throw new AutonomyConflictError('This run cannot add another worker.');
        run.state.workers.push(worker);
      }
      await saveRun(tx, scope, run);
      return worker;
    });
  }

  async heartbeat(scope: TurnScope): Promise<boolean> {
    const [renewed] = await this.db
      .update(runs)
      .set({ leaseUntil: sql`${databaseClockMs} + ${leaseMs}` })
      .where(
        and(
          runScope(scope),
          eq(runs.id, scope.runId),
          eq(runs.leaseOwner, scope.attemptId),
          currentLease(),
        ),
      )
      .returning({ id: runs.id });
    return Boolean(renewed);
  }

  private async withRun<T>(
    scope: TurnScope,
    operation: (tx: Transaction, run: LiveRun) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(async (tx) => {
      const run = await lockRun(tx, scope, scope);
      if (!run) throw new AutonomyConflictError();
      return operation(tx, run);
    });
  }
}
