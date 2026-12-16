import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import {
  GroupError,
  type GroupInput,
  type Groups,
  groupPrompt,
  responders,
  type SendGroupInput,
} from '#gateway/core/communications/groups.js';
import type { CommunicationRunner } from '#gateway/core/communications/runner.js';
import type {
  LegacyDatabase,
  LegacyJianDatabase,
} from '#gateway/platform/database/legacy-database.js';
import {
  agents,
  agentGroups as groups,
  groupMessages as messages,
} from '#gateway/platform/database/schema.js';

const match = (tenantId: string, id: string) =>
  and(eq(groups.tenantId, tenantId), eq(groups.id, id));
const history = (tenantId: string, id: string) =>
  and(eq(messages.tenantId, tenantId), eq(messages.groupId, id));
const missing = () => new GroupError(404, 'Group not found.');
function view({ id, name, agentIds, updatedAt }: typeof groups.$inferSelect) {
  return { id, name, agentIds, updatedAt: updatedAt.toISOString() };
}
type Tx = Parameters<Parameters<LegacyJianDatabase['transaction']>[0]>[0];
async function recent(db: Tx | LegacyJianDatabase, tenantId: string, id: string, limit: number) {
  const rows = await db
    .select()
    .from(messages)
    .where(history(tenantId, id))
    .orderBy(desc(messages.seq))
    .limit(limit);
  return rows.reverse().map(({ id, agentId, status, text, createdAt }) => ({
    id,
    agentId,
    status,
    text,
    createdAt: createdAt.toISOString(),
  }));
}
function active(tx: Tx, tenantId: string, ids: string[]) {
  return tx
    .select({ id: agents.id, name: agents.name })
    .from(agents)
    .where(
      and(
        eq(agents.tenantId, tenantId),
        inArray(agents.id, ids),
        sql`${agents.archivedAt} IS NULL`,
      ),
    )
    .for('share');
}

export class PostgresGroups implements Groups {
  private db: LegacyJianDatabase;
  private run: CommunicationRunner;
  constructor({
    database,
    runCommunication,
  }: { database: LegacyDatabase; runCommunication: CommunicationRunner }) {
    this.db = database.db;
    this.run = runCommunication;
  }
  async list(tenantId: string) {
    return (
      await this.db
        .select()
        .from(groups)
        .where(eq(groups.tenantId, tenantId))
        .orderBy(desc(groups.updatedAt))
    ).map(view);
  }
  async save(tenantId: string, input: GroupInput, id?: string) {
    return this.db.transaction(async (tx) => {
      if ((await active(tx, tenantId, input.agentIds)).length !== input.agentIds.length)
        throw new GroupError(400, 'Choose active agents from this gateway.');
      const [row] = id
        ? await tx
            .update(groups)
            .set({ ...input, updatedAt: new Date() })
            .where(match(tenantId, id))
            .returning()
        : await tx
            .insert(groups)
            .values({ ...input, tenantId })
            .returning();
      if (!row) throw missing();
      return view(row);
    });
  }
  async remove(tenantId: string, id: string) {
    const [deleted] = await this.db
      .delete(groups)
      .where(match(tenantId, id))
      .returning({ id: groups.id });
    if (!deleted) throw missing();
  }
  async read(tenantId: string, id: string) {
    const [group] = await this.db.select().from(groups).where(match(tenantId, id));
    if (!group) throw missing();
    // A lost replica cannot leave the room permanently busy.
    await this.expire(this.db, tenantId, id);
    return { group: view(group), messages: await recent(this.db, tenantId, id, 500) };
  }
  private expire(db: Tx | LegacyJianDatabase, tenantId: string, id: string) {
    return db
      .update(messages)
      .set({ status: 'failed' })
      .where(
        and(
          history(tenantId, id),
          eq(messages.status, 'pending'),
          lt(messages.createdAt, sql`now() - interval '6 minutes'`),
        ),
      );
  }
  async send(tenantId: string, id: string, input: SendGroupInput) {
    const accepted = await this.db.transaction(async (tx) => {
      const [group] = await tx.select().from(groups).where(match(tenantId, id)).for('update');
      if (!group) throw missing();
      const previous = await tx
        .select()
        .from(messages)
        .where(and(history(tenantId, id), eq(messages.requestId, input.requestId)));
      if (previous.length) {
        if (
          previous.find((m) => !m.agentId)?.text !== input.text ||
          (input.agentIds &&
            (previous.length !== input.agentIds.length + 1 ||
              input.agentIds.some((agentId) => !previous.some((m) => m.agentId === agentId))))
        )
          throw new GroupError(409, 'This request was already used.');
        return;
      }
      await this.expire(tx, tenantId, id);
      const [busy] = await tx
        .select({ id: messages.id })
        .from(messages)
        .where(and(history(tenantId, id), eq(messages.status, 'pending')))
        .limit(1);
      if (busy) throw new GroupError(409, 'Wait for the current group replies.');
      const members = await active(tx, tenantId, group.agentIds);
      if (!members.length) throw new GroupError(400, 'Add an active agent to this group.');
      const targets = responders(members, input);
      const prompt = groupPrompt(
        group.name,
        members,
        await recent(tx, tenantId, id, 48),
        input.text,
      );
      const base = { tenantId, groupId: id, requestId: input.requestId };
      await tx.insert(messages).values({ ...base, status: 'complete', text: input.text });
      const replies = await tx
        .insert(messages)
        .values(
          targets.map((agentId) => ({ ...base, agentId, status: 'pending' as const, text: '' })),
        )
        .returning();
      await tx.update(groups).set({ updatedAt: new Date() }).where(match(tenantId, id));
      return { replies, prompt };
    });
    if (accepted) {
      const queue = [...accepted.replies];
      const consume = async () => {
        for (let row = queue.shift(); row; row = queue.shift()) {
          if (!row.agentId) continue;
          let text = '';
          try {
            const result = await this.run({
              tenantId,
              agentId: row.agentId,
              requestId: row.id,
              source: 'group',
              text: accepted.prompt,
              signal: deadline,
            });
            text = result.text.trim();
          } catch {
            /* A failed member must not discard the other replies. */
          }
          await this.db
            .update(messages)
            .set({ text, status: text ? 'complete' : 'failed' })
            .where(
              and(history(tenantId, id), eq(messages.id, row.id), eq(messages.status, 'pending')),
            );
        }
      };
      const deadline = AbortSignal.timeout(300000);
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, consume));
    }
    return this.read(tenantId, id);
  }
}
