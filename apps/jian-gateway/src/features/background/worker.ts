/**
 * Run queue polling, socket renewals and external delivery separately so a slow
 * provider never blocks the linked-device heartbeat. The app starts these
 * loops after migration and stops them before closing PostgreSQL.
 */
import { setTimeout as delay } from 'node:timers/promises';
import { db } from '#gateway/database/default.js';
import { refreshAvatars } from '#gateway/features/channels/avatars.js';
import { queueChannelMessages } from '#gateway/features/channels/contacts.js';
import {
  announceChannelTyping,
  finishChannelJob,
  runChannelJob,
  sendChannelReplies,
} from '#gateway/features/channels/delivery.js';
import { pruneScheduleHistory, queueDueSchedules } from '#gateway/features/schedules/schedules.js';
import {
  type AdmitChannel,
  availableWhatsAppChannels,
  maintainWhatsApp,
  stopWhatsApp,
} from '#gateway/features/transports/whatsapp.js';
import { warn } from '#gateway/logger.js';
import { advanceJob, type ClaimedJob, claimJob, dueJobs, finishJob, renewJob } from './jobs.js';

let lifecycle: { controller: AbortController; tasks: Promise<void>[] } | undefined;

async function advance(job: ClaimedJob, stop: AbortSignal) {
  const lifetime = new AbortController();
  const signal = AbortSignal.any([lifetime.signal, stop]);
  // Media preparation can outlive a short lease; keep renewing while this
  // Gateway is processing, and abandon the result immediately on lease loss.
  const heartbeat = setInterval(() => {
    void renewJob(job).then(
      (owned) => {
        if (!owned) lifetime.abort();
      },
      () => lifetime.abort(),
    );
  }, 4000);
  heartbeat.unref();

  try {
    const outcome = await (job.kind === 'channel'
      ? runChannelJob(job, signal)
      : advanceJob(job)
    ).catch(() => {
      signal.throwIfAborted();
      warn('Gateway background job could not be checked', { jobId: job.id });
      return { status: 'waiting' as const, delay: 5000 };
    });
    if (job.kind === 'channel') await finishChannelJob(job, outcome);
    else await db.transaction((tx) => finishJob(tx, job, outcome));
  } finally {
    clearInterval(heartbeat);
  }
}

async function repeat(
  name: string,
  interval: number,
  signal: AbortSignal,
  action: () => Promise<unknown>,
) {
  while (!signal.aborted) {
    try {
      await action();
    } catch {
      if (!signal.aborted) warn('Gateway background loop failed', { loop: name });
    }
    await delay(interval, undefined, { signal, ref: false }).catch(() => {});
  }
}

export function startBackgroundWorkers(admitChannel?: AdmitChannel) {
  if (lifecycle) return;
  const controller = new AbortController();
  const { signal } = controller;
  let pruneAt = 0;
  lifecycle = {
    controller,
    tasks: [
      repeat('job-discovery', 1000, signal, async () => {
        await queueDueSchedules();
        await queueChannelMessages();
        if (Date.now() >= pruneAt) {
          await pruneScheduleHistory();
          pruneAt = Date.now() + 60 * 60_000;
        }
      }),
      repeat('job-execution', 800, signal, async () => {
        const candidates = await dueJobs(24);
        await Promise.allSettled(
          candidates.map(async ({ id, tenantId }) => {
            const admission = await admitChannel?.(tenantId);
            if (admitChannel && !admission) return;
            try {
              const job = await claimJob(id);
              if (job)
                await advance(
                  job,
                  admission ? AbortSignal.any([signal, admission.signal]) : signal,
                );
            } finally {
              admission?.release();
            }
          }),
        );
      }),
      repeat('whatsapp-connections', 2000, signal, () => maintainWhatsApp(signal, admitChannel)),
      repeat('channel-delivery', 950, signal, () =>
        sendChannelReplies(availableWhatsAppChannels(), signal),
      ),
      repeat('channel-presence', 4000, signal, () =>
        announceChannelTyping(availableWhatsAppChannels(), signal),
      ),
      repeat('channel-avatars', 8000, signal, () =>
        refreshAvatars(availableWhatsAppChannels(), signal),
      ),
    ],
  };
}

export async function stopBackgroundWorkers() {
  const current = lifecycle;
  if (!current) return;
  current.controller.abort();
  await Promise.allSettled(current.tasks);
  await stopWhatsApp();
  lifecycle = undefined;
}
