import type { ClaimedScheduleRun, Schedule, ScheduleRun } from './schedule.js';

export interface ScheduleStore {
  agentExists(tenantId: string, agentId: string): Promise<boolean>;
  conversationExists(tenantId: string, agentId: string, conversationId: string): Promise<boolean>;
  list(tenantId: string, agentId: string): Promise<Schedule[]>;
  find(tenantId: string, agentId: string, scheduleId: string): Promise<Schedule | undefined>;
  create(tenantId: string, schedule: Schedule): Promise<boolean>;
  update(
    tenantId: string,
    schedule: Schedule,
    expectedUpdatedAt: string,
  ): Promise<Schedule | undefined>;
  delete(tenantId: string, agentId: string, scheduleId: string): Promise<boolean>;
  history(
    tenantId: string,
    agentId: string,
    scheduleId: string,
    limit: number,
  ): Promise<ScheduleRun[]>;
  enqueueManual(
    tenantId: string,
    agentId: string,
    scheduleId: string,
    runId: string,
    now: Date,
  ): Promise<ScheduleRun | undefined>;
  enqueueDue(
    now: Date,
    nextRun: (schedule: Schedule, after: Date) => Date | undefined,
  ): Promise<number>;
  claimRuns(
    workerId: string,
    now: Date,
    leaseUntil: Date,
    limit: number,
  ): Promise<ClaimedScheduleRun[]>;
  renewLease(runId: string, workerId: string, leaseUntil: Date): Promise<boolean>;
  completeRun(
    runId: string,
    workerId: string,
    result: { runId?: string; conversationId?: string; error?: string },
    completedAt: Date,
  ): Promise<boolean>;
  prune(historyBefore: Date, completedOneTimeBefore: Date): Promise<void>;
}
