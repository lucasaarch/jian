import type { CommunicationRunner } from '../../core/communications/runner.js';
import type { Logger } from '../../core/ports/index.js';
import { Schedules } from '../../core/schedules/service.js';
import { scheduleTools } from '../../core/schedules/tools.js';
import { ScheduleWorker } from '../../core/schedules/worker.js';
import type { PostgresDatabase } from '../database/postgres-database.js';
import { PostgresScheduleStore } from '../database/postgres-schedule-store.js';
import { SchedulesController } from '../http/controllers/schedules-controller.js';

export function registerSchedules(dependencies: {
  database: PostgresDatabase;
  runner: CommunicationRunner;
  logger: Pick<Logger, 'warn'>;
  clock?: () => number;
}) {
  const clock = dependencies.clock ?? Date.now;
  const store = new PostgresScheduleStore({ database: dependencies.database });
  const schedules = new Schedules(store, clock);
  const worker = new ScheduleWorker(
    schedules,
    store,
    dependencies.runner,
    dependencies.logger,
    clock,
  );
  return {
    controller: new SchedulesController(schedules),
    worker,
    schedules,
    forAgent: (tenantId: string, agentId: string, signal?: AbortSignal) =>
      scheduleTools(schedules, tenantId, agentId, signal),
  };
}
