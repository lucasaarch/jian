import type { CommunicationRunner } from '#gateway/core/communications/runner.js';
import { Schedules } from '#gateway/core/schedules/service.js';
import { scheduleTools } from '#gateway/core/schedules/tools.js';
import { ScheduleWorker } from '#gateway/core/schedules/worker.js';
import type { LegacyDatabase } from '#gateway/platform/database/legacy-database.js';
import { PostgresScheduleStore } from '#gateway/platform/database/postgres-schedule-store.js';
import { SchedulesController } from '#gateway/platform/http/controllers/schedules-controller.js';

export function registerSchedules(dependencies: {
  database: LegacyDatabase;
  runner: CommunicationRunner;
  clock?: () => number;
}) {
  const clock = dependencies.clock ?? Date.now;
  const store = new PostgresScheduleStore({ database: dependencies.database });
  const schedules = new Schedules(store, clock);
  const worker = new ScheduleWorker(schedules, store, dependencies.runner, clock);
  return {
    controller: new SchedulesController(schedules),
    worker,
    schedules,
    forAgent: (tenantId: string, agentId: string, signal?: AbortSignal) =>
      scheduleTools(schedules, tenantId, agentId, signal),
  };
}
