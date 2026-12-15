import { randomUUID } from 'node:crypto';
import type { CommunicationRunner } from '../communications/runner.js';
import type { Logger } from '../ports/index.js';
import {
  type ClaimedScheduleRun,
  scheduleLeaseHeartbeatMs,
  scheduleLeaseMs,
  schedulePollMs,
  scheduleRunConcurrency,
} from './schedule.js';
import type { Schedules } from './service.js';
import type { ScheduleStore } from './store.js';

function safeRunError(error: unknown) {
  if (!(error instanceof Error)) return 'The scheduled run failed.';
  return (
    error.message
      .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,})\b/g, '[redacted]')
      .replace(/(bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[redacted]')
      .replace(
        /((?:api[-_]?key|access[-_]?token|refresh[-_]?token|password|secret)\s*[:=]\s*)[^\s,;]+/gi,
        '$1[redacted]',
      )
      .slice(0, 1_000) || 'The scheduled run failed.'
  );
}

export class ScheduleWorker {
  private controller?: AbortController;
  private loop?: Promise<void>;
  private wakePending?: () => void;
  private readonly workerId = randomUUID();

  constructor(
    private readonly schedules: Schedules,
    private readonly store: ScheduleStore,
    private readonly runner: CommunicationRunner,
    private readonly logger: Pick<Logger, 'warn'>,
    private readonly clock: () => number = Date.now,
  ) {
    schedules.setWakeWorker(() => this.wake());
  }

  start() {
    if (this.loop) return;
    this.controller = new AbortController();
    this.loop = this.run(this.controller.signal).finally(() => {
      this.loop = undefined;
      this.controller = undefined;
    });
  }

  async stop() {
    this.controller?.abort();
    this.wake();
    await this.loop;
  }

  wake() {
    const resolve = this.wakePending;
    this.wakePending = undefined;
    resolve?.();
  }

  private async run(signal: AbortSignal) {
    while (!signal.aborted) {
      try {
        await this.schedules.enqueueDue();
        const now = new Date(this.clock());
        const jobs = await this.store.claimRuns(
          this.workerId,
          now,
          new Date(now.getTime() + scheduleLeaseMs),
          scheduleRunConcurrency,
        );
        await Promise.all(jobs.map((job) => this.execute(job, signal)));
      } catch {
        if (!signal.aborted) this.logger.warn('Schedule worker pass failed');
      }
      if (!signal.aborted) await this.wait(signal);
    }
  }

  private async execute(job: ClaimedScheduleRun, shutdown: AbortSignal) {
    const controller = new AbortController();
    const signal = AbortSignal.any([shutdown, controller.signal]);
    const heartbeat = setInterval(() => {
      void this.store
        .renewLease(job.id, this.workerId, new Date(this.clock() + scheduleLeaseMs))
        .then((renewed) => {
          if (!renewed) controller.abort();
        })
        .catch(() => controller.abort());
    }, scheduleLeaseHeartbeatMs);
    heartbeat.unref?.();

    try {
      const input = job.input;
      const result = await this.runner({
        tenantId: job.tenantId,
        agentId: job.agentId,
        ...(input.conversationId ? { conversationId: input.conversationId } : {}),
        requestId: job.id,
        text: `[Scheduled: ${input.name}] ${input.instruction}`,
        signal,
        source: 'schedule',
        ...(input.model ? { model: input.model } : {}),
      });
      if (signal.aborted) return;
      await this.store.completeRun(
        job.id,
        this.workerId,
        { runId: result.runId, conversationId: result.conversationId },
        new Date(this.clock()),
      );
    } catch (error) {
      if (signal.aborted) return;
      const message = safeRunError(error);
      await this.store.completeRun(
        job.id,
        this.workerId,
        { error: message.slice(0, 1_000) },
        new Date(this.clock()),
      );
    } finally {
      clearInterval(heartbeat);
    }
  }

  private wait(signal: AbortSignal) {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => finish(), schedulePollMs);
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        this.wakePending = undefined;
        resolve();
      };
      this.wakePending = finish;
      signal.addEventListener('abort', finish, { once: true });
    });
  }
}
