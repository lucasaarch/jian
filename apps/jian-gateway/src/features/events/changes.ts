/**
 * Records durable catalog changes in the caller's mutation transaction.
 * The cursor lock keeps commit order aligned with replay order; the database
 * notification is delivered only after that transaction commits.
 */
import { and, eq, lte, sql } from 'drizzle-orm';
import type { JianTransaction } from '#gateway/database/default.js';
import { notifyGatewayReaders } from '#gateway/database/notifications.js';
import { gatewayChangeEvents, gatewayEventCursors } from '#gateway/schema.js';

const retainedChanges = 1024n;

export type GatewayChange = Pick<
  typeof gatewayChangeEvents.$inferInsert,
  | 'resource'
  | 'action'
  | 'id'
  | 'agentId'
  | 'conversationId'
  | 'artifactId'
  | 'focusArtifact'
  | 'notice'
>;

// Recording committed changes

/**
 * Use the caller's mutation transaction. The cursor row stays locked through commit.
 * If a second writer could publish cursor 12 before cursor 11 committed, a reader
 * that advanced to 12 would never receive 11. PostgreSQL also defers the wake-up
 * notification until the transaction commits.
 */
export async function recordGatewayChange(
  tx: JianTransaction,
  tenantId: string,
  change: GatewayChange,
) {
  const [next] = await tx
    .insert(gatewayEventCursors)
    .values({ tenantId, cursor: 1n })
    .onConflictDoUpdate({
      target: gatewayEventCursors.tenantId,
      set: { cursor: sql`${gatewayEventCursors.cursor} + 1` },
    })
    .returning({ cursor: gatewayEventCursors.cursor });
  if (!next) throw new Error('The Gateway event cursor was not returned.');

  await tx.insert(gatewayChangeEvents).values({ ...change, tenantId, cursor: next.cursor });
  if (next.cursor > retainedChanges) {
    await tx
      .delete(gatewayChangeEvents)
      .where(
        and(
          eq(gatewayChangeEvents.tenantId, tenantId),
          lte(gatewayChangeEvents.cursor, next.cursor - retainedChanges),
        ),
      );
  }
  await notifyGatewayReaders(tx, tenantId);
}
