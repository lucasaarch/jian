import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultAgent } from '../../../src/core/agents/agent.js';
import { Schedules } from '../../../src/core/schedules/service.js';
import { ScheduleWorker } from '../../../src/core/schedules/worker.js';
import type { JianGatewayConfig } from '../../../src/platform/config/config.js';
import { PostgresAgentRepository } from '../../../src/platform/database/postgres-agent-repository.js';
import { PostgresDatabase } from '../../../src/platform/database/postgres-database.js';
import { PostgresScheduleStore } from '../../../src/platform/database/postgres-schedule-store.js';
import { PostgresTenantRepository } from '../../../src/platform/database/postgres-tenant-repository.js';
import {
  scheduleRuns,
  schedules as scheduleTable,
  sessions,
} from '../../../src/platform/database/schema.js';
import { JianLogger } from '../../../src/platform/logging/jian-logger.js';
import { embeddedDatabaseTimeout } from '../http/helpers.js';

async function reservePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address.');
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return address.port;
}

describe('PostgreSQL schedules', () => {
  let database: PostgresDatabase | undefined;
  let databaseDir: string | undefined;

  afterEach(async () => {
    await database?.close();
    if (databaseDir) await rm(databaseDir, { recursive: true, force: true });
    database = undefined;
    databaseDir = undefined;
  });

  it(
    'isolates CRUD and sessions, recovers claims across workers, and runs queued work',
    async () => {
      databaseDir = await mkdtemp(join(tmpdir(), 'jian-schedules-'));
      const config: JianGatewayConfig = {
        HOST: '127.0.0.1',
        PORT: 0,
        TENANCY_MODE: 'local',
        CLOUD_PROVISIONING_TOKEN: undefined,
        JIAN_MASTER_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
        DATABASE_URL: undefined,
        DATABASE_DIR: databaseDir,
        DATABASE_PORT: await reservePort(),
        LOG_LEVEL: 'silent',
      };
      database = new PostgresDatabase({ config, logger: new JianLogger({ config }) });
      await database.migrate();

      const tenants = new PostgresTenantRepository({ database });
      const agents = new PostgresAgentRepository({ database });
      await tenants.ensureLocalTenant(defaultAgent);
      await tenants.provision('tenantb', 'a'.repeat(64), defaultAgent);
      const agent = await agents.create('local', {
        ...defaultAgent,
        name: 'Schedule Agent',
      });
      const otherAgent = await agents.create('tenantb', {
        ...defaultAgent,
        name: 'Other Agent',
      });
      const conversationId = randomUUID();
      await database.db.insert(sessions).values({
        tenantId: 'local',
        id: conversationId,
        profileId: agent.id,
        channel: 'llm',
        origin: null,
      });

      const store = new PostgresScheduleStore({ database });
      // Cross a cron boundary during lease recovery so multiple runs are due together.
      let now = Date.parse('2030-01-02T10:04:00Z');
      const schedules = new Schedules(store, () => now);
      const futureAt = new Date(now + 30 * 60_000).toISOString();
      const oneTime = await schedules.create(
        'local',
        agent.id,
        {
          name: 'Morning review',
          instruction: 'Review the open items.',
          conversationId,
          at: futureAt,
          timeZone: 'UTC',
        },
        'owner',
      );
      expect(oneTime.conversationId).toBe(conversationId);
      expect(oneTime.nextRunAt).toBe(futureAt);
      await expect(schedules.get('tenantb', agent.id, oneTime.id)).rejects.toThrow(
        'Schedule not found.',
      );
      expect(await store.conversationExists('tenantb', agent.id, conversationId)).toBe(false);
      expect(await schedules.list('tenantb', otherAgent.id)).toEqual([]);

      const renamed = await schedules.update('local', agent.id, oneTime.id, {
        name: 'Morning scan',
      });
      expect(renamed.name).toBe('Morning scan');
      expect((await schedules.pause('local', agent.id, oneTime.id)).nextRunAt).toBeUndefined();
      expect((await schedules.resume('local', agent.id, oneTime.id)).enabled).toBe(true);

      const repeated = await schedules.create(
        'local',
        agent.id,
        {
          name: 'Five minute check',
          instruction: 'Check the status.',
          conversationId: null,
          cron: '*/5 * * * *',
          timeZone: 'UTC',
          model: { provider: 'openai', modelId: 'synthetic-model' },
        },
        'owner',
      );
      await database.db
        .update(scheduleTable)
        .set({ nextRunAt: new Date(now - 60_000) })
        .where(eq(scheduleTable.id, repeated.id));
      const dueCounts = await Promise.all([schedules.enqueueDue(), schedules.enqueueDue()]);
      expect(dueCounts.reduce((total, count) => total + count, 0)).toBe(1);
      const [firstClaim, competingClaim] = await Promise.all([
        store.claimRuns('worker-a', new Date(now), new Date(now + 120_000), 1),
        store.claimRuns('worker-b', new Date(now), new Date(now + 120_000), 1),
      ]);
      const first = firstClaim[0] ?? competingClaim[0];
      expect(first).toBeDefined();
      if (!first) throw new Error('Expected one worker to claim the run.');
      expect(Number(Boolean(firstClaim[0])) + Number(Boolean(competingClaim[0]))).toBe(1);
      now += 120_001;
      const recovered = await store.claimRuns(
        'worker-recovered',
        new Date(now),
        new Date(now + 120_000),
        1,
      );
      expect(recovered).toHaveLength(1);
      const recoveredRun = recovered[0];
      if (!recoveredRun) throw new Error('Expected the expired run lease to be recovered.');
      const [recoveredRow] = await database.db
        .select({ attempts: scheduleRuns.attempts })
        .from(scheduleRuns)
        .where(eq(scheduleRuns.id, recoveredRun.id));
      expect(recoveredRow?.attempts).toBe(2);
      expect(
        await store.completeRun(first.id, first.leaseOwner, { runId: randomUUID() }, new Date(now)),
      ).toBe(false);
      expect(
        await store.completeRun(
          recoveredRun.id,
          'worker-recovered',
          { runId: randomUUID(), conversationId: randomUUID() },
          new Date(now),
        ),
      ).toBe(true);

      const calls: Parameters<
        import('../../../src/core/communications/runner.js').CommunicationRunner
      >[0][] = [];
      const runner: import('../../../src/core/communications/runner.js').CommunicationRunner =
        async (input) => {
          calls.push(input);
          if (input.text.includes('[Scheduled: Failure check]')) {
            throw new Error(
              'provider error API_KEY=syntheticScheduleSecret Bearer sk-syntheticabcdefghijklmnop',
            );
          }
          return {
            text: 'Done.',
            conversationId: input.conversationId ?? randomUUID(),
            runId: randomUUID(),
          };
        };
      const worker = new ScheduleWorker(schedules, store, runner, { warn: vi.fn() }, () => now);
      const manual = await schedules.runNow('local', agent.id, oneTime.id);
      expect(manual.status).toBe('queued');
      worker.start();
      try {
        const deadline = Date.now() + 8_000;
        let history = await schedules.history('local', agent.id, oneTime.id);
        while (history[0]?.status !== 'succeeded' && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          history = await schedules.history('local', agent.id, oneTime.id);
        }
        expect(history[0]?.status).toBe('succeeded');
        expect(history[0]?.conversationId).toBe(conversationId);
        expect(calls.find((call) => call.requestId === manual.id)).toMatchObject({
          tenantId: 'local',
          agentId: agent.id,
          conversationId,
          source: 'schedule',
          text: '[Scheduled: Morning scan] Review the open items.',
        });

        const modelSchedule = await schedules.create(
          'local',
          agent.id,
          {
            name: 'Failure check',
            instruction: 'Check error redaction.',
            conversationId: null,
            model: { provider: 'openai', modelId: 'synthetic-model' },
            at: new Date(now + 60 * 60_000).toISOString(),
            timeZone: 'UTC',
          },
          'owner',
        );
        const modelRun = await schedules.runNow('local', agent.id, modelSchedule.id);
        expect(modelRun.status).toBe('queued');
        let modelHistory = await schedules.history('local', agent.id, modelSchedule.id);
        const modelDeadline = Date.now() + 8_000;
        while (modelHistory[0]?.status !== 'failed' && Date.now() < modelDeadline) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          modelHistory = await schedules.history('local', agent.id, modelSchedule.id);
        }
        expect(modelHistory[0]?.status).toBe('failed');
        expect(modelHistory[0]?.error).not.toContain('syntheticScheduleSecret');
        expect(modelHistory[0]?.error).not.toContain('sk-synthetic');
        expect(calls.find((call) => call.requestId === modelRun.id)).toMatchObject({
          tenantId: 'local',
          agentId: agent.id,
          source: 'schedule',
          model: { provider: 'openai', modelId: 'synthetic-model' },
        });
      } finally {
        await worker.stop();
      }

      await schedules.remove('local', agent.id, repeated.id);
      expect(await schedules.history('local', agent.id, oneTime.id)).toHaveLength(1);
    },
    embeddedDatabaseTimeout,
  );
});
