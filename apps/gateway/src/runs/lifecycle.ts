import { randomUUID } from 'node:crypto';
import type {
  Checkpoint,
  Message,
  Run,
  RunApproval,
  RunProgress,
  RunQuestion,
} from '@jian/contracts';
import { formatQuestionText } from '../agent/ask-user.js';
import { approvalText } from '../agent/guard.js';
import { type Clock, nowIso } from '../core/clock.js';
import { GatewayError } from '../core/errors.js';
import { recordEvent } from '../core/events.js';
import { recordExperience } from '../learning/queue.js';
import { insertMessage, markMessagesRead } from '../sessions/repository.js';
import type { Store } from '../storage/database.js';
import type { RunAction } from './action.js';
import type { RunReader } from './port.js';
import {
  appendCommentary,
  insertCheckpoint,
  listCheckpoints,
  listExpiredRuns,
  takeSteer,
  updateRun,
  writeProgress,
  writeRunAction,
} from './repository.js';

/** The lease is the right to apply external effects, so a stale owner must never write. */
function assertOwned(run: Run, owner: string, clock: Clock): void {
  if (run.status !== 'running' || run.leaseOwner !== owner || (run.leaseUntil ?? 0) <= clock()) {
    throw new GatewayError(409, 'Run lease is no longer valid');
  }
}

/** Told when a run stops where the owner may want to look: it answered, asks, or failed. */
type Notices = { runSettled(run: Run): Promise<void> };

export class RunLifecycle {
  private notices?: Notices;

  constructor(
    private readonly store: Store,
    private readonly runs: RunReader,
    private readonly clock: Clock = Date.now,
  ) {}

  useNotices(notices: Notices) {
    this.notices = notices;
  }

  /**
   * After the run's record is committed, never inside it: a push service that is slow or down
   * must not hold the profile's lock, nor turn a finished run into a failed one.
   */
  private told(run: Run) {
    void this.notices?.runSettled(run).catch((error: unknown) => {
      console.error(`jian: run ${run.id} could not notify — ${String(error)}`);
    });
    return run;
  }

  async claim(runId: string, profileId: string, owner: string) {
    return this.store.transaction(profileId, async (tx) => {
      const run = await this.runs.run(profileId, runId, tx);

      if (run.status !== 'queued') {
        return null;
      }

      const claimed: Run = {
        ...run,
        // A queued run's only progress is that it waited for a slot, which it no longer does.
        progress: undefined,
        status: 'running',
        leaseOwner: owner,
        leaseUntil: this.clock() + 60_000,
        updatedAt: nowIso(this.clock),
      };

      await updateRun(tx, claimed);
      // The turn is about to read the conversation, so what opened it, or was left unread by
      // the turn before it, is read from here on.
      await markMessagesRead(tx, run.sessionId, new Date(this.clock()));

      await recordEvent(
        tx,
        this.clock,
        profileId,
        'run.started',
        { sessionId: run.sessionId },
        run.id,
      );

      return claimed;
    });
  }

  async heartbeat(profileId: string, runId: string, owner: string) {
    await this.store.transaction(profileId, async (tx) => {
      const run = await this.runs.run(profileId, runId, tx);

      assertOwned(run, owner, this.clock);

      await updateRun(tx, {
        ...run,
        leaseUntil: this.clock() + 60_000,
        updatedAt: nowIso(this.clock),
      });
    });
  }

  /**
   * What the run is doing, for whoever is watching. It is not an event and not history: a
   * reader wants the latest state, and the answer itself is written once, when the run ends.
   */
  async progress(runId: string, owner: string, progress: RunProgress | null) {
    await writeProgress(this.store.db, runId, owner, progress);
  }

  /**
   * What the person said while this run was already going, taken once and left empty. Taking
   * it is the agent reading it, so the messages are stamped in the same transaction; under the
   * profile lock no send can land between the take and the stamp and be marked unread.
   */
  async steer(profileId: string, runId: string, owner: string): Promise<string | null> {
    return this.store.transaction(profileId, async (tx) => {
      const taken = await takeSteer(tx, runId, owner);
      if (!taken) return null;

      const run = await this.runs.run(profileId, runId, tx);
      if (await markMessagesRead(tx, run.sessionId, new Date(this.clock()), runId)) {
        await recordEvent(tx, this.clock, profileId, 'session.message', {
          sessionId: run.sessionId,
        });
      }

      return taken;
    });
  }

  async checkpoint(profileId: string, runId: string, owner: string, data: unknown) {
    await this.store.transaction(profileId, async (tx) => {
      const run = await this.runs.run(profileId, runId, tx);

      assertOwned(run, owner, this.clock);

      const checkpoint: Checkpoint = {
        id: randomUUID(),
        profileId,
        runId,
        data,
        createdAt: nowIso(this.clock),
      };

      await insertCheckpoint(tx, checkpoint);

      await recordEvent(tx, this.clock, profileId, 'run.step', data, runId);
    });
  }

  /**
   * One thing the agent said before reaching for a tool. Kept on the run rather than written
   * to history: history is what the conversation holds, and a channel decides for itself
   * whether a person sees the working or only the answer.
   */
  async say(profileId: string, runId: string, owner: string, text: string): Promise<void> {
    await this.store.transaction(profileId, async (tx) => {
      await appendCommentary(tx, runId, owner, text);

      const run = await this.runs.run(profileId, runId, tx);

      // Also a turn of the conversation: what the chat received and what the panel shows are
      // the same sequence, and the next turn sees what this one already said.
      await insertMessage(tx, {
        id: randomUUID(),
        profileId,
        sessionId: run.sessionId,
        runId,
        role: 'assistant',
        content: text,
        createdAt: nowIso(this.clock),
      });
      // Durable, as every new message is: a client that shows the conversation reads it now,
      // not when the turn ends, and one that was away hears of it when it resumes.
      await recordEvent(
        tx,
        this.clock,
        profileId,
        'session.message',
        { sessionId: run.sessionId },
        runId,
      );
    });
  }

  async checkpoints(profileId: string, runId: string) {
    await this.runs.run(profileId, runId);

    return listCheckpoints(this.store.db, profileId, runId, 100);
  }

  async recordUsage(
    profileId: string,
    runId: string,
    owner: string,
    usage: {
      inputTokens: number;
      outputTokens: number;
      cachedInputTokens?: number;
      cacheWriteTokens?: number;
      estimated?: boolean;
      steps: number;
    },
  ) {
    await this.store.transaction(profileId, async (tx) => {
      const run = await this.runs.run(profileId, runId, tx);

      assertOwned(run, owner, this.clock);

      const previous = run.usage ?? {
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        estimated: false,
        steps: 0,
      };

      await updateRun(tx, {
        ...run,
        usage: {
          inputTokens: previous.inputTokens + usage.inputTokens,
          outputTokens: previous.outputTokens + usage.outputTokens,
          cachedInputTokens: previous.cachedInputTokens + (usage.cachedInputTokens ?? 0),
          cacheWriteTokens: (previous.cacheWriteTokens ?? 0) + (usage.cacheWriteTokens ?? 0),
          // One counted step makes the whole run's number a count, not a report.
          estimated: previous.estimated || Boolean(usage.estimated),
          steps: previous.steps + usage.steps,
        },
      });
    });
  }

  /**
   * Parks the run on an owner question. The lease is released so recover() cannot interrupt
   * parked work. The question is written once to commentary and history for the panel and
   * channels; delivery treats `waiting` as the moment to send it and close that delivery.
   */
  async wait(profileId: string, runId: string, owner: string, question: RunQuestion) {
    const settled = await this.store.transaction(profileId, async (tx) => {
      const run = await this.runs.run(profileId, runId, tx);

      assertOwned(run, owner, this.clock);

      const text = formatQuestionText(question);
      const waiting: Run = {
        ...run,
        status: 'waiting',
        question,
        output: text,
        updatedAt: nowIso(this.clock),
        leaseOwner: undefined,
        leaseUntil: undefined,
        progress: undefined,
      };

      await updateRun(tx, waiting);

      await insertMessage(tx, {
        id: randomUUID(),
        profileId,
        sessionId: run.sessionId,
        runId,
        role: 'assistant',
        content: text,
        createdAt: nowIso(this.clock),
      });

      await recordEvent(tx, this.clock, profileId, 'run.waiting', { question }, runId);

      return waiting;
    });

    return this.told(settled);
  }

  /**
   * Parks the run on an action that needs approval. The call itself is kept apart from the
   * record, complete, for the continuation an approval queues; the record carries only how it
   * reads. As with a question, the lease is released and delivery sends it to the chat.
   */
  async waitForApproval(
    profileId: string,
    runId: string,
    owner: string,
    approval: RunApproval,
    action: RunAction,
  ) {
    const settled = await this.store.transaction(profileId, async (tx) => {
      const run = await this.runs.run(profileId, runId, tx);

      assertOwned(run, owner, this.clock);

      const text = approvalText(approval);
      const waiting: Run = {
        ...run,
        status: 'waiting',
        approval,
        output: text,
        updatedAt: nowIso(this.clock),
        leaseOwner: undefined,
        leaseUntil: undefined,
        progress: undefined,
      };

      await updateRun(tx, waiting);
      await writeRunAction(tx, runId, action);

      await insertMessage(tx, {
        id: randomUUID(),
        profileId,
        sessionId: run.sessionId,
        runId,
        role: 'assistant',
        content: text,
        createdAt: nowIso(this.clock),
      });

      await recordEvent(tx, this.clock, profileId, 'run.waiting', { approval }, runId);

      return waiting;
    });

    return this.told(settled);
  }

  async finish(
    profileId: string,
    runId: string,
    owner: string,
    status: 'completed' | 'failed' | 'interrupted',
    content: string,
    steps?: import('../learning/queue.js').Step[],
    sanitized?: string,
  ) {
    const settled = await this.store.transaction(profileId, async (tx) => {
      const run = await this.runs.run(profileId, runId, tx);

      assertOwned(run, owner, this.clock);

      const final: Run = {
        ...run,
        status,
        updatedAt: nowIso(this.clock),
        leaseOwner: undefined,
        leaseUntil: undefined,
        // The answer is the message now; a half-written preview must not outlive the run.
        progress: undefined,
        question: undefined,
        ...(status === 'completed' ? { output: content } : { error: content }),
      };

      await updateRun(tx, final);
      await recordExperience(tx, final, steps ?? [], this.clock(), sanitized);

      if (status === 'completed') {
        // Commentary already wrote this paragraph into history when a trailing blank line
        // released it early; inserting again would show the same line twice in the panel.
        const alreadySaid = run.commentary?.at(-1) === content;
        if (!alreadySaid) {
          const message: Message = {
            id: randomUUID(),
            profileId,
            sessionId: run.sessionId,
            runId,
            role: 'assistant',
            content,
            createdAt: nowIso(this.clock),
          };

          await insertMessage(tx, message);
        }
      }

      await recordEvent(
        tx,
        this.clock,
        profileId,
        `run.${status}`,
        status === 'completed' ? { text: content } : { error: content },
        runId,
      );

      return final;
    });

    return this.told(settled);
  }

  /**
   * Expired ownership interrupts a run: replaying it could repeat completed external effects. A
   * lease can lapse while its owner still works — the process stalled a minute under memory
   * pressure, its renewals waiting behind the same stall — so a run whose owner is one of
   * `alive`, this process's own turns still running, is renewed instead: nobody else has it.
   */
  async recover(alive: ReadonlySet<string> = new Set()) {
    const expired = await listExpiredRuns(this.store.db, this.clock(), 1000);

    for (const run of expired) {
      await this.store.transaction(run.profileId, async (tx) => {
        const current = await this.runs.run(run.profileId, run.id, tx);

        if (current.status !== 'running' || (current.leaseUntil ?? 0) > this.clock()) {
          return;
        }

        if (current.leaseOwner && alive.has(current.leaseOwner)) {
          await updateRun(tx, {
            ...current,
            leaseUntil: this.clock() + 60_000,
            updatedAt: nowIso(this.clock),
          });
          return;
        }

        const error =
          'The agent stopped answering while it worked: the gateway restarted or ran out of memory. What it finished is kept; look at it before asking again.';

        await updateRun(tx, {
          ...current,
          status: 'interrupted',
          error,
          leaseOwner: undefined,
          leaseUntil: undefined,
          updatedAt: nowIso(this.clock),
        });

        await recordEvent(tx, this.clock, run.profileId, 'run.interrupted', { error }, run.id);
      });
    }
  }
}
