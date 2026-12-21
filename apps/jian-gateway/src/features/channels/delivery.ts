/**
 * A channel reply has two separate states: the recoverable agent turn and the
 * irreversible network send. Claim the send before touching a provider. If
 * the process dies after that point, mark the delivery uncertain rather than
 * risking a second copy of the reply.
 */
import { and, asc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { credentials } from '#gateway/credentials.js';
import { db } from '#gateway/database/default.js';
import {
  advanceJob,
  type ClaimedJob,
  finishJob,
  isJobOwned,
  type JobMessage,
  type JobOutcome,
} from '#gateway/features/background/jobs.js';
import { conversationContentPart } from '#gateway/features/conversations/turn-protocol.js';
import { readFile } from '#gateway/features/media/storage.js';
import { gatewayTenantScope } from '#gateway/features/tenants.js';
import { secretScope } from '#gateway/features/transports/connections.js';
import { attachmentPart } from '#gateway/features/transports/media.js';
import {
  telegramMedia,
  telegramText,
  telegramTyping,
} from '#gateway/features/transports/telegram.js';
import { voiceNote } from '#gateway/features/transports/voice-note.js';
import {
  requireWhatsApp,
  sendWhatsApp,
  whatsappOnline,
} from '#gateway/features/transports/whatsapp.js';
import { warn } from '#gateway/logger.js';
import {
  communicationConnections as channels,
  channelContacts as contacts,
  conversationMessages,
  conversationToolCalls,
  channelInbox as inbox,
  backgroundJobs as jobs,
} from '#gateway/schema.js';

function activeChannel() {
  return and(
    gatewayTenantScope(channels.tenantId),
    eq(channels.enabled, true),
    eq(channels.desired, true),
    eq(channels.personal, false),
  );
}

function approvedContact() {
  return and(eq(contacts.status, 'approved'), eq(contacts.aiReplies, true));
}

function deliverableContact() {
  return and(
    eq(contacts.status, 'approved'),
    or(eq(contacts.aiReplies, true), sql`${inbox.externalId} LIKE 'jian:outbound:%'`),
  );
}

export async function runChannelJob(job: ClaimedJob, signal: AbortSignal): Promise<JobOutcome> {
  const [row] = await db
    .select({ message: inbox, channel: channels })
    .from(inbox)
    .innerJoin(contacts, eq(contacts.id, inbox.contactId))
    .innerJoin(channels, eq(channels.id, inbox.channelId))
    .where(
      and(
        eq(inbox.jobId, job.id),
        eq(contacts.id, job.subjectId),
        eq(contacts.tenantId, job.tenantId),
        eq(contacts.agentId, job.agentId),
        activeChannel(),
        approvedContact(),
      ),
    );
  if (!row)
    return { status: 'failed', error: 'The channel or contact no longer accepts AI replies.' };

  return advanceJob(job, async (): Promise<JobMessage> => {
    const { message, channel } = row;
    if (!message.attachment) return job.prompt;
    const scope = secretScope(channel, `prepared:${message.externalId}`);
    if (message.preparedContent) {
      const parsed = conversationContentPart
        .array()
        .parse(JSON.parse(await credentials.open(scope, message.preparedContent)));
      return parsed;
    }

    const part = await attachmentPart(
      channel,
      message.externalId,
      message.attachment,
      signal,
    ).catch(() => {
      signal.throwIfAborted();
      return { type: 'text', text: '[The attached media could not be read.]' } as const;
    });
    const parts = [{ type: 'text' as const, text: job.prompt }, part];
    if (await isJobOwned(job)) {
      const sealed = await credentials.seal(scope, JSON.stringify(parts));
      await db
        .update(inbox)
        .set({ preparedContent: sealed })
        .where(
          and(eq(inbox.id, message.id), eq(inbox.jobId, job.id), isNull(inbox.preparedContent)),
        );
    }
    return parts;
  });
}

export async function finishChannelJob(job: ClaimedJob, outcome: JobOutcome) {
  await db.transaction(async (tx) => {
    if (!(await finishJob(tx, job, outcome))) return;
    if (outcome.status === 'succeeded')
      await tx.update(inbox).set({ deliveryState: 'ready' }).where(eq(inbox.jobId, job.id));
  });
}

function connectedLocally(whatsappIds: string[]) {
  return or(
    eq(channels.type, 'telegram'),
    whatsappIds.length ? inArray(channels.id, whatsappIds) : undefined,
  );
}

async function readyReplies(whatsappIds: string[]) {
  return db
    .select({
      messageId: inbox.id,
      channel: channels,
      job: jobs,
      address: contacts.chatId,
    })
    .from(inbox)
    .innerJoin(channels, eq(channels.id, inbox.channelId))
    .innerJoin(contacts, eq(contacts.id, inbox.contactId))
    .innerJoin(jobs, eq(jobs.id, inbox.jobId))
    .where(
      and(
        eq(inbox.deliveryState, 'ready'),
        eq(channels.connection, 'connected'),
        activeChannel(),
        deliverableContact(),
        connectedLocally(whatsappIds),
      ),
    )
    .orderBy(asc(inbox.createdAt))
    .limit(8);
}

async function outboundFileIds(row: Awaited<ReturnType<typeof readyReplies>>[number]) {
  const { job } = row;
  if (!job.conversationRunId || !job.conversationId) return [];
  const rows = await db
    .select({ output: conversationToolCalls.output })
    .from(conversationToolCalls)
    .innerJoin(conversationMessages, eq(conversationMessages.id, conversationToolCalls.draftId))
    .where(
      and(
        eq(conversationMessages.tenantId, job.tenantId),
        eq(conversationMessages.runId, job.conversationRunId),
        eq(conversationMessages.conversationId, job.conversationId),
        eq(conversationToolCalls.isError, false),
        inArray(conversationToolCalls.name, [
          'generate_image',
          'generate_speech',
          'send_conversation_file',
        ]),
      ),
    )
    .orderBy(
      asc(conversationMessages.sequence),
      asc(conversationToolCalls.step),
      asc(conversationToolCalls.position),
    );
  const ids = new Set<string>();
  for (const { output } of rows) {
    if (!output || typeof output !== 'object') continue;
    if ('fileId' in output && typeof output.fileId === 'string') ids.add(output.fileId);
    if ('imageId' in output && typeof output.imageId === 'string') ids.add(output.imageId);
    if ('audioId' in output && typeof output.audioId === 'string') ids.add(output.audioId);
  }
  return [...ids];
}

async function sendReply(
  row: Awaited<ReturnType<typeof readyReplies>>[number],
  signal: AbortSignal,
) {
  const { messageId, job, address } = row;
  if (!job.conversationId) return;
  const scope = {
    tenantId: job.tenantId,
    agentId: job.agentId,
    conversationId: job.conversationId,
  };

  const channel = await db.transaction(async (tx) => {
    const [current] = await tx
      .select({ channel: channels })
      .from(inbox)
      .innerJoin(channels, eq(channels.id, inbox.channelId))
      .innerJoin(contacts, eq(contacts.id, inbox.contactId))
      .where(
        and(
          eq(inbox.id, messageId),
          eq(inbox.deliveryState, 'ready'),
          eq(channels.tenantId, job.tenantId),
          eq(channels.connection, 'connected'),
          activeChannel(),
          deliverableContact(),
        ),
      )
      .for('update');
    if (!current || (current.channel.type === 'whatsapp' && !whatsappOnline(current.channel.id)))
      return;
    await tx
      .update(inbox)
      .set({ deliveryState: 'sending', deliveryStartedAt: new Date() })
      .where(eq(inbox.id, messageId));
    return current.channel;
  });
  if (!channel) return;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);

  async function verifyDelivery() {
    deadline.throwIfAborted();
    const [allowed] = await db
      .select({ id: inbox.id })
      .from(inbox)
      .innerJoin(contacts, eq(contacts.id, inbox.contactId))
      .innerJoin(channels, eq(channels.id, inbox.channelId))
      .where(
        and(
          eq(inbox.id, messageId),
          eq(inbox.deliveryState, 'sending'),
          eq(channels.generation, channel?.generation ?? row.channel.generation),
          activeChannel(),
          deliverableContact(),
        ),
      );
    if (!allowed) throw new Error('Channel delivery authorization was revoked.');
  }

  try {
    for (const fileId of await outboundFileIds(row)) {
      const file = await readFile(scope, fileId);
      if (!file) continue;
      if (channel.type === 'telegram') {
        const audio = file.mimeType.startsWith('audio/');
        const media = audio ? await voiceNote(file.content, file.mimeType, deadline) : undefined;
        await verifyDelivery();
        await telegramMedia(
          channel,
          address,
          media ? { name: 'Voice reply.ogg', content: media.audio, mimeType: 'audio/ogg' } : file,
          deadline,
        );
      } else if (file.mimeType.startsWith('audio/')) {
        const note = await voiceNote(file.content, file.mimeType, deadline);
        await verifyDelivery();
        await sendWhatsApp(channel, address, note, deadline);
      } else if (file.mimeType.startsWith('image/')) {
        await verifyDelivery();
        await sendWhatsApp(
          channel,
          address,
          { image: file.content, mimetype: file.mimeType },
          deadline,
        );
      } else {
        await verifyDelivery();
        await sendWhatsApp(
          channel,
          address,
          { document: file.content, mimetype: file.mimeType, fileName: file.name },
          deadline,
        );
      }
    }
    const text = job.resultText?.trim();
    if (text) {
      await verifyDelivery();
      if (channel.type === 'telegram') await telegramText(channel, address, text, deadline);
      else await sendWhatsApp(channel, address, { text }, deadline);
    }
    await db.update(inbox).set({ deliveryState: 'sent' }).where(eq(inbox.id, messageId));
  } catch {
    await db.update(inbox).set({ deliveryState: 'uncertain' }).where(eq(inbox.id, messageId));
    warn('Channel reply delivery could not be confirmed', { channelId: channel.id, jobId: job.id });
  }
}

export async function sendChannelReplies(whatsappIds: string[], signal: AbortSignal) {
  await db
    .update(inbox)
    .set({ deliveryState: 'uncertain' })
    .where(
      and(
        eq(inbox.deliveryState, 'sending'),
        lt(inbox.deliveryStartedAt, sql`clock_timestamp() - interval '2 minutes'`),
      ),
    );
  await Promise.all((await readyReplies(whatsappIds)).map((row) => sendReply(row, signal)));
}

export async function announceChannelTyping(whatsappIds: string[], signal: AbortSignal) {
  const rows = await db
    .select({ channel: channels, address: contacts.chatId })
    .from(inbox)
    .innerJoin(channels, eq(channels.id, inbox.channelId))
    .innerJoin(contacts, eq(contacts.id, inbox.contactId))
    .innerJoin(jobs, eq(jobs.id, inbox.jobId))
    .where(
      and(
        eq(jobs.state, 'running'),
        eq(channels.connection, 'connected'),
        activeChannel(),
        approvedContact(),
        connectedLocally(whatsappIds),
      ),
    )
    .limit(16);
  await Promise.allSettled(
    rows.map(async ({ channel, address }) => {
      if (channel.type === 'telegram') await telegramTyping(channel, address, signal);
      else
        await (await requireWhatsApp(channel, signal)).socket.sendPresenceUpdate(
          'composing',
          address,
        );
    }),
  );
}
